-- Reliable seats, safe tenants, and a much quieter wire.
--
-- Run once, AFTER 0004. One transaction, safe to run again. Tabs that are still
-- running the previous version of the app keep working against it, so the order
-- is: run this first, then deploy the new app.
--
-- (Functions assign with := on purpose: the dashboard's SQL editor takes a
-- "select into" inside a function for a new table and edits the script.)
--
-- What it fixes (each was reproduced before it was changed):
--   * A player whose tab slept for 40s was deleted from the table and nothing
--     ever seated them again. Seats now go "away" first, are kept for five
--     minutes, and are restored with their chips, order and vote on return.
--   * Anyone signed in could write profiles.brand_id and walk into any brand
--     without its code. That column is no longer client-writable.
--   * bootstrap_profile() ignored the guest binding, so a guest who typed the
--     right team code was sent back to the code screen. (The final 0004 fixes it
--     too; a database that ran its first version gets the fix here.)
--   * A vote could be changed after the reveal, cast into another brand's room,
--     or land in the wrong round.
--   * Every heartbeat was streamed to every client (10 players = 500 messages a
--     minute that said nothing). Heartbeats now live outside the publication.

begin;

-- ------------------------------------------------------------------ schema ---

-- Orders changes across the stream and the snapshots, so a slow response can
-- never overwrite something newer.
create sequence if not exists public.room_change_seq;

alter table public.rooms
  -- The revealed votes, {player_id: value}. Written only by the trigger below at
  -- the moment of the reveal and wiped when the round closes, so the reveal and
  -- its values reach every client as ONE change.
  add column if not exists results jsonb,
  add column if not exists seq bigint not null default 0;

alter table public.participants
  -- Silent for a while (closed lid, tunnel, frozen tab). Still seated, just not
  -- waited for.
  add column if not exists away boolean not null default false,
  -- Last round this seat was paid for, so no pot is ever paid twice.
  add column if not exists paid_rev integer not null default -1,
  add column if not exists seq bigint not null default 0;

-- Liveness, deliberately NOT in the realtime publication.
create table if not exists public.seat_beats (
  room_id    text        not null,
  player_id  text        not null,
  last_seen  timestamptz not null default now(),
  -- Set when a tab closes; a refresh clears it again before anyone notices.
  leaving_at timestamptz,
  primary key (room_id, player_id)
) with (fillfactor = 70);

-- What a seat was worth when it was vacated, so coming back restores it.
create table if not exists public.seat_memory (
  room_id   text        not null,
  player_id text        not null,
  brand_id  text,
  name        text      not null,
  avatar_seed text      not null,
  role        text      not null,
  chips     integer     not null,
  paid_rev  integer     not null,
  joined_at timestamptz not null,
  left_at   timestamptz not null default now(),
  primary key (room_id, player_id)
);

-- Failed team-code attempts, to stop guessing.
create table if not exists public.join_attempts (
  user_id  uuid        not null,
  brand_id text        not null,
  at       timestamptz not null default now()
);
create index if not exists join_attempts_at on public.join_attempts (at);

-- Team codes are kept as bcrypt hashes. The first version of 0004 stored them in
-- plain text; hash those once, so every code already handed out keeps working.
-- The old column is left alone, unread and unreadable - see the README for
-- removing it.
create extension if not exists pgcrypto with schema extensions;
alter table public.profiles add column if not exists brand_id text references public.brands(id);
do $$
declare
  v_columns text[] := array(select column_name::text from information_schema.columns
                             where table_schema = 'public' and table_name = 'brands');
begin
  if not 'join_code_hash' = any (v_columns) then
    alter table public.brands add column join_code_hash text;
    if 'join_code' = any (v_columns) then
      execute $sql$
        update public.brands
           set join_code_hash = extensions.crypt(trim(join_code), extensions.gen_salt('bf', 10))
         where trim(join_code) <> ''
      $sql$;
    end if;
  end if;
end $$;

alter table public.seat_beats    enable row level security;
alter table public.seat_memory   enable row level security;
alter table public.join_attempts enable row level security;

-- Same columns as the front of the primary key - pure write overhead.
drop index if exists public.participants_room_idx;

-- Size limits. "not valid" leaves existing rows alone.
alter table public.rooms drop constraint if exists rooms_sane;
alter table public.rooms add constraint rooms_sane
  check (length(id) <= 200 and length(story) <= 500 and length(deck_id) <= 40) not valid;
alter table public.participants drop constraint if exists participants_sane;
alter table public.participants add constraint participants_sane
  check (length(name) <= 100 and length(avatar_seed) <= 200 and role in ('player', 'spectator')) not valid;
alter table public.votes drop constraint if exists votes_sane;
alter table public.votes add constraint votes_sane check (length(value) <= 16) not valid;

-- ---------------------------------------------------------------- triggers ---

-- The round only ever moves forward, one step at a time, and closing a reveal
-- always opens a NEW round. So nobody can reveal, read the votes and quietly
-- un-reveal the same round, and a stale tab can't drag the table back.
-- security definer: it reads votes, which no client may.
create or replace function public.guard_room() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if new.deck_id is distinct from old.deck_id
       or (old.revealed and not new.revealed)
       or new.rev > old.rev then
      new.rev := old.rev + 1;
      new.revealed := false;
      new.deadline := null;
    else
      new.rev := old.rev;
    end if;

    if not new.revealed then
      new.results := null;
    elsif old.revealed then
      new.results := old.results;
    else
      -- cast_vote holds a share lock on this row while it writes, so every vote
      -- is either already visible here or will be refused. Only people seated
      -- right now count (away ones included), so the numbers always match the
      -- cards on the table - and don't shift if somebody leaves afterwards.
      new.results := (
        select coalesce(jsonb_object_agg(v.player_id, v.value), '{}'::jsonb)
          from public.votes v
          join public.participants p using (room_id, player_id)
         where v.room_id = new.id and v.round_rev = new.rev and p.role = 'player');
      new.deadline := null;
    end if;
    new.updated_at := now();
  else
    new.revealed := false;
    new.results := null;
  end if;
  new.seq := nextval('public.room_change_seq');
  return new;
end $$;
drop trigger if exists guard_room on public.rooms;
create trigger guard_room before insert or update on public.rooms
  for each row execute function public.guard_room();

create or replace function public.seat_changed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m public.seat_memory;
begin
  if tg_op = 'INSERT' then
    -- Coming back the same day restores the tally; within ten minutes also the
    -- place in the seating order (the star, and with it the controls).
    m := (select s from public.seat_memory s
           where s.room_id = new.room_id and s.player_id = new.player_id
             and s.brand_id = new.brand_id and s.left_at > now() - interval '12 hours');
    if m.room_id is not null then
      new.chips := m.chips;
      new.paid_rev := m.paid_rev;
      if m.left_at > now() - interval '10 minutes' then
        new.joined_at := m.joined_at;
      end if;
    end if;
    -- A vote already in for the current round still counts, so say so.
    new.voted_rev := coalesce((
      select v.round_rev
        from public.votes v
        join public.rooms r on r.id = v.room_id and r.rev = v.round_rev
       where v.room_id = new.room_id and v.player_id = new.player_id and new.role = 'player'
         and (not r.revealed or r.results ? new.player_id)), -1);
    new.has_voted := new.voted_rev >= 0;
    insert into public.seat_beats (room_id, player_id) values (new.room_id, new.player_id)
      on conflict (room_id, player_id) do update set last_seen = now(), leaving_at = null;
  elsif new.role = 'spectator' and old.role <> 'spectator' then
    -- Spectators never count, including a vote cast before switching.
    delete from public.votes v using public.rooms r
     where v.room_id = new.room_id and v.player_id = new.player_id
       and r.id = v.room_id and not r.revealed;
    new.has_voted := false;
  end if;
  new.seq := nextval('public.room_change_seq');
  return new;
end $$;
drop trigger if exists seat_changed on public.participants;
create trigger seat_changed before insert or update on public.participants
  for each row execute function public.seat_changed();

create or replace function public.seat_vacated() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.seat_memory
    (room_id, player_id, brand_id, name, avatar_seed, role, chips, paid_rev, joined_at, left_at)
  values (old.room_id, old.player_id, old.brand_id, old.name, old.avatar_seed, old.role,
          old.chips, old.paid_rev, old.joined_at, now())
  on conflict (room_id, player_id) do update set
    brand_id = excluded.brand_id, name = excluded.name, avatar_seed = excluded.avatar_seed,
    role = excluded.role, chips = excluded.chips, paid_rev = excluded.paid_rev,
    joined_at = excluded.joined_at, left_at = excluded.left_at;
  delete from public.seat_beats where room_id = old.room_id and player_id = old.player_id;
  return null;
end $$;
drop trigger if exists seat_vacated on public.participants;
create trigger seat_vacated after delete on public.participants
  for each row execute function public.seat_vacated();

-- ------------------------------------------------------- internal helpers ---

/* A room id names its brand: `<brand>__<slug>`. */
create or replace function public.room_belongs(p_room_id text, p_brand text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select position('__' in p_room_id) = 0 or split_part(p_room_id, '__', 1) = p_brand
$$;

/* Marks quiet seats away and frees the abandoned ones. The app beats every 15s,
   from a worker that background tabs don't throttle, so 45s is three misses in
   a row. skip locked: never wait for, or remove, a seat that is beating now. */
create or replace function public.sweep_room(p_room_id text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  with quiet as (
    select b.player_id
      from public.seat_beats b
      join public.participants p using (room_id, player_id)
     where b.room_id = p_room_id and not p.away and b.last_seen < now() - interval '45 seconds'
     order by b.player_id
       for update of b skip locked
  )
  update public.participants p set away = true
    from quiet q
   where p.room_id = p_room_id and p.player_id = q.player_id;

  with gone as (
    select b.player_id
      from public.seat_beats b
     where b.room_id = p_room_id
       and (b.last_seen < now() - interval '5 minutes' or b.leaving_at < now() - interval '20 seconds')
     order by b.player_id
       for update skip locked
  )
  delete from public.participants p using gone g
   where p.room_id = p_room_id and p.player_id = g.player_id;

  delete from public.seat_memory
   where room_id = p_room_id and left_at < now() - interval '12 hours';
end $$;

/* What a client may know about a room: the round and the seats. Vote values
   appear only as rooms.results, which is null until the reveal. */
create or replace function public.room_json(r public.rooms) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when r.id is not null then jsonb_build_object(
    'id', r.id, 'deck_id', r.deck_id, 'story', r.story, 'revealed', r.revealed,
    'rev', r.rev, 'deadline', r.deadline, 'results', r.results, 'seq', r.seq) end
$$;

-- -------------------------------------------------------------- client RPCs ---

-- One round trip that does everything a seated client needs: opens the room if
-- it is new, takes / keeps / restores my seat, marks me alive, sweeps the quiet
-- seats and returns the whole truth. Replaces a heartbeat and two selects, and
-- makes a lost seat impossible to stay lost.
--   p_claim: true when I just sat down (my name / role win); false on later
--   calls, so two tabs of one account don't overwrite each other.
create or replace function public.sync_room(
  p_room_id text, p_name text, p_avatar_seed text, p_role text,
  p_deck_id text default 'days', p_claim boolean default false
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me    text := auth.uid()::text;
  v_brand text := public.current_brand();
  v_room  public.rooms;
  v_seats jsonb;
begin
  if v_me is null or v_brand is null
     or position('__' in p_room_id) = 0 or not public.room_belongs(p_room_id, v_brand) then
    raise exception 'This table belongs to another team' using errcode = '42501';
  end if;

  if not exists (select 1 from public.rooms where id = p_room_id and brand_id = v_brand) then
    insert into public.rooms (id, deck_id, brand_id) values (p_room_id, p_deck_id, v_brand)
      on conflict (id) do nothing;
  end if;

  update public.seat_beats set last_seen = now(), leaving_at = null
   where room_id = p_room_id and player_id = v_me;

  if p_claim then
    insert into public.participants as p (room_id, player_id, brand_id, name, avatar_seed, role)
    values (p_room_id, v_me, v_brand, p_name, p_avatar_seed, p_role)
    on conflict (room_id, player_id) do update
      set name = excluded.name, avatar_seed = excluded.avatar_seed, role = excluded.role, away = false
      where (p.name, p.avatar_seed, p.role, p.away)
            is distinct from (excluded.name, excluded.avatar_seed, excluded.role, false);
  else
    update public.participants set away = false
     where room_id = p_room_id and player_id = v_me and away;
    if not exists (select 1 from public.participants where room_id = p_room_id and player_id = v_me) then
      insert into public.participants (room_id, player_id, brand_id, name, avatar_seed, role)
      values (p_room_id, v_me, v_brand, p_name, p_avatar_seed, p_role)
      on conflict (room_id, player_id) do nothing;
    end if;
  end if;

  perform public.sweep_room(p_room_id);

  v_room := (select r from public.rooms r where r.id = p_room_id and r.brand_id = v_brand);
  if v_room.id is null then
    raise exception 'This table belongs to another team' using errcode = '42501';
  end if;
  v_seats := (
    select coalesce(jsonb_agg(jsonb_build_object(
             'room_id', room_id, 'player_id', player_id, 'name', name, 'avatar_seed', avatar_seed,
             'role', role, 'has_voted', has_voted, 'voted_rev', voted_rev, 'chips', chips,
             'joined_at', joined_at, 'away', away, 'seq', seq)), '[]'::jsonb)
      from public.participants where room_id = p_room_id and brand_id = v_brand);

  return jsonb_build_object(
    'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
    'room', public.room_json(v_room),
    'seats', v_seats);
end $$;

-- p_now: walked back to the lobby. Otherwise the page is merely going away,
-- which a refresh does too, so the seat gets 20 seconds of grace.
create or replace function public.leave_room(p_room_id text, p_now boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_now then
    -- Same order of locks as the sweep: the beat first, then the seat.
    perform 1 from public.seat_beats
      where room_id = p_room_id and player_id = auth.uid()::text for update;
    delete from public.participants where room_id = p_room_id and player_id = auth.uid()::text;
  else
    update public.seat_beats set leaving_at = now()
     where room_id = p_room_id and player_id = auth.uid()::text;
  end if;
end $$;

-- The vote and its has_voted flag land together, only in the open round, only
-- from a seated player. FOR SHARE makes a concurrent reveal wait for the vote
-- (it counts) or the vote see the reveal (it is refused) - never in between.
drop function if exists public.cast_vote(text, text, integer);
create function public.cast_vote(p_room_id text, p_value text, p_round_rev integer) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_brand text := public.current_brand();
begin
  perform 1 from public.rooms
   where id = p_room_id and brand_id = v_brand and not revealed and rev = p_round_rev
     for share;
  if not found then return false; end if;

  update public.participants set has_voted = true, voted_rev = p_round_rev
   where room_id = p_room_id and player_id = auth.uid()::text and role = 'player'
     and not (has_voted and voted_rev = p_round_rev);
  if not found and not exists (
    select 1 from public.participants
     where room_id = p_room_id and player_id = auth.uid()::text and role = 'player'
  ) then
    return false;
  end if;

  insert into public.votes (room_id, player_id, value, round_rev, brand_id, updated_at)
  values (p_room_id, auth.uid()::text, p_value, p_round_rev, v_brand, now())
  on conflict (room_id, player_id) do update
    set value = excluded.value, round_rev = excluded.round_rev,
        brand_id = excluded.brand_id, updated_at = now();
  return true;
end $$;

-- The second argument is optional so the previous app's call still resolves.
drop function if exists public.clear_vote(text);
drop function if exists public.clear_vote(text, integer);
create function public.clear_vote(p_room_id text, p_round_rev integer default null) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rev integer;
begin
  v_rev := (select r.rev from public.rooms r
             where r.id = p_room_id and r.brand_id = public.current_brand() and not r.revealed
               and (p_round_rev is null or r.rev = p_round_rev)
               for share);
  if v_rev is null then return false; end if;
  delete from public.votes where room_id = p_room_id and player_id = auth.uid()::text;
  update public.participants set has_voted = false, voted_rev = v_rev
   where room_id = p_room_id and player_id = auth.uid()::text and has_voted;
  return true;
end $$;

-- Round controls. Each names the round it was meant for, so a double click or a
-- stale tab is a no-op, and each returns the room so the caller needn't wait
-- for the echo.
create or replace function public.reveal_room(p_room_id text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room public.rooms;
begin
  update public.rooms set revealed = true
   where id = p_room_id and brand_id = public.current_brand() and rev = p_rev and not revealed
  returning * into v_room;
  if not found then
    v_room := (select r from public.rooms r where r.id = p_room_id and r.brand_id = public.current_brand());
  end if;
  return public.room_json(v_room);
end $$;

create or replace function public.new_round(p_room_id text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room public.rooms;
begin
  update public.rooms set revealed = false, rev = rev + 1
   where id = p_room_id and brand_id = public.current_brand() and rev = p_rev
  returning * into v_room;
  if not found then
    v_room := (select r from public.rooms r where r.id = p_room_id and r.brand_id = public.current_brand());
  end if;
  return public.room_json(v_room);
end $$;

-- The deadline is set on the server clock; clients only ever show the distance
-- to it. Null seconds stops the timer.
create or replace function public.set_timer(p_room_id text, p_rev integer, p_seconds integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room public.rooms;
begin
  update public.rooms
     set deadline = case when p_seconds is null then null
                         else now() + make_interval(secs => least(greatest(p_seconds, 1), 3600)) end
   where id = p_room_id and brand_id = public.current_brand() and rev = p_rev and not revealed
  returning * into v_room;
  if not found then
    v_room := (select r from public.rooms r where r.id = p_room_id and r.brand_id = public.current_brand());
  end if;
  return public.room_json(v_room);
end $$;

-- Any client may ring the bell, but only once the server agrees it is time - so
-- the round no longer hangs when the facilitator's tab is asleep. With no votes
-- in there is nothing to show, so the timer just ends.
create or replace function public.expire_timer(p_room_id text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room public.rooms;
begin
  update public.rooms r
     set deadline = null,
         revealed = exists (select 1 from public.participants p
                             where p.room_id = r.id and p.role = 'player' and p.has_voted and p.voted_rev = r.rev)
   where r.id = p_room_id and r.brand_id = public.current_brand()
     and r.rev = p_rev and not r.revealed and r.deadline <= now()
  returning * into v_room;
  if not found then
    v_room := (select r from public.rooms r where r.id = p_room_id and r.brand_id = public.current_brand());
  end if;
  return public.room_json(v_room);
end $$;

-- One payout per seat per revealed round, never more than the pot.
create or replace function public.award_chips(p_room_id text, p_delta integer) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.participants p
     set chips = p.chips + least(p_delta, (select count(*)::int from jsonb_object_keys(r.results))),
         paid_rev = r.rev
    from public.rooms r
   where r.id = p_room_id and r.brand_id = public.current_brand() and r.revealed
     and p.room_id = r.id and p.player_id = auth.uid()::text and p.role = 'player'
     and p.paid_rev < r.rev and p_delta > 0
     and r.results ? p.player_id
$$;

-- For tabs on the previous version, and for a round that was already revealed
-- when this migration ran (rooms.results starts empty there).
create or replace function public.revealed_votes(p_room_id text)
returns table (player_id text, value text)
language sql stable security definer set search_path = public, pg_temp as $$
  select v.player_id, v.value
    from public.rooms r
    join public.votes v on v.room_id = r.id and v.round_rev = r.rev
   where r.id = p_room_id and r.revealed and r.brand_id = public.current_brand()
$$;

-- From here on seats are swept by their beats, so everybody seated gets a fresh one.
insert into public.seat_beats (room_id, player_id)
  select room_id, player_id from public.participants
  on conflict (room_id, player_id) do update set last_seen = now();

-- Kept for tabs still on the previous version: a seat they lost comes back with
-- their next beat. The 5s stops a beat already in flight when the tab closed.
drop function if exists public.heartbeat(text);
create function public.heartbeat(p_room_id text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me text := auth.uid()::text;
begin
  update public.seat_beats set last_seen = now(), leaving_at = null
   where room_id = p_room_id and player_id = v_me;
  update public.participants set away = false
   where room_id = p_room_id and player_id = v_me and away;
  insert into public.participants (room_id, player_id, brand_id, name, avatar_seed, role)
    select m.room_id, m.player_id, m.brand_id, m.name, m.avatar_seed, m.role
      from public.seat_memory m
     where m.room_id = p_room_id and m.player_id = v_me and m.brand_id = public.current_brand()
       and m.left_at between now() - interval '12 hours' and now() - interval '5 seconds'
       and not exists (select 1 from public.participants p
                        where p.room_id = m.room_id and p.player_id = m.player_id)
  on conflict (room_id, player_id) do nothing;
  if exists (select 1 from public.rooms where id = p_room_id and brand_id = public.current_brand()) then
    perform public.sweep_room(p_room_id);
  end if;
  return exists (select 1 from public.participants where room_id = p_room_id and player_id = v_me);
end $$;

create or replace function public.room_head_counts()
returns table (room_id text, n integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.room_id, count(*)::int
    from public.participants p
    join public.seat_beats b using (room_id, player_id)
   where p.brand_id = public.current_brand()
     and b.last_seen > now() - interval '45 seconds' and b.leaving_at is null
   group by p.room_id
$$;

-- --------------------------------------------------------- login and guests ---

-- 0004 taught current_brand() about guests but not this one.
create or replace function public.bootstrap_profile(p_display_name text, p_avatar_seed text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.profiles as p (user_id, display_name, avatar_seed)
  values (auth.uid(), nullif(left(p_display_name, 100), ''), nullif(left(p_avatar_seed, 200), ''))
  on conflict (user_id) do update
    set display_name = coalesce(p.display_name, excluded.display_name),
        avatar_seed  = coalesce(p.avatar_seed, excluded.avatar_seed)
    where p.display_name is null or p.avatar_seed is null;
  return public.current_brand();
end $$;

-- Set a brand's team code; null turns guest access off. Not callable by clients,
-- run it in the SQL editor:
--   select public.set_join_code('acme', 'the-code-you-share');
create or replace function public.set_join_code(p_brand_id text, p_plain text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.brands
     set join_code_hash = case
       when coalesce(trim(p_plain), '') = '' then null
       else extensions.crypt(trim(p_plain), extensions.gen_salt('bf', 10))
     end
   where id = lower(trim(p_brand_id));
$$;

create or replace function public.join_with_code(p_brand_id text, p_code text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me    uuid := auth.uid();
  v_brand text := left(lower(trim(p_brand_id)), 100);
  v_match text;
begin
  if v_me is null then return null; end if;
  -- One attempt at a time per brand, or parallel calls would all pass the count.
  perform pg_advisory_xact_lock(hashtext('join:' || v_brand));
  delete from public.join_attempts where at < now() - interval '1 hour';
  if (select count(*) from public.join_attempts where user_id = v_me) >= 10
     or (select count(*) from public.join_attempts where brand_id = v_brand) >= 100 then
    raise exception 'Too many attempts. Please try again in an hour.';
  end if;

  v_match := (select b.id from public.brands b
               where b.id = v_brand and b.join_code_hash is not null
                 and b.join_code_hash = extensions.crypt(trim(p_code), b.join_code_hash));
  if v_match is null then
    insert into public.join_attempts (user_id, brand_id) values (v_me, v_brand);
    return null;
  end if;

  insert into public.profiles (user_id, brand_id) values (v_me, v_match)
  on conflict (user_id) do update set brand_id = excluded.brand_id;
  return v_match;
end $$;

-- ---------------------------------------------------- privileges and policies ---

-- Supabase grants ALL on public tables to anon and authenticated by default, so
-- start from zero and hand back only what the app uses.
revoke all on public.rooms, public.participants, public.votes, public.profiles, public.brands,
              public.brand_members, public.seat_beats, public.seat_memory, public.join_attempts
  from anon, authenticated;
revoke all on sequence public.room_change_seq from anon, authenticated;

grant select on public.rooms, public.participants, public.profiles to authenticated;
grant select (id, name, logo_url, teams, created_at) on public.brands to authenticated;
-- profiles.brand_id decides which tenant a guest belongs to: never client-writable.
grant insert (user_id, display_name, avatar_seed) on public.profiles to authenticated;
grant update (display_name, avatar_seed)          on public.profiles to authenticated;
grant insert (id, deck_id, brand_id)              on public.rooms to authenticated;
grant update (deck_id, story, revealed, rev, deadline, updated_at) on public.rooms to authenticated;
-- The writes below are only for tabs on the previous version; the app itself now
-- goes through sync_room / cast_vote. Safe to revoke once nobody runs it.
grant insert (room_id, player_id, brand_id, name, avatar_seed, role) on public.participants to authenticated;
grant update (room_id, player_id, brand_id, name, avatar_seed, role, has_voted, voted_rev)
  on public.participants to authenticated;
grant delete on public.participants to authenticated;

-- (select current_brand()) is evaluated once per query instead of once per row.
drop policy if exists rooms_brand  on public.rooms;
drop policy if exists rooms_read   on public.rooms;
drop policy if exists rooms_create on public.rooms;
drop policy if exists rooms_update on public.rooms;
create policy rooms_read on public.rooms for select to authenticated
  using (brand_id = (select public.current_brand()));
create policy rooms_create on public.rooms for insert to authenticated
  with check (brand_id = (select public.current_brand()) and public.room_belongs(id, brand_id));
create policy rooms_update on public.rooms for update to authenticated
  using (brand_id = (select public.current_brand()))
  with check (brand_id = (select public.current_brand()));

-- Everyone in the brand sees every seat; you only ever touch your own.
drop policy if exists participants_brand on public.participants;
drop policy if exists participants_read  on public.participants;
drop policy if exists participants_seat  on public.participants;
drop policy if exists participants_edit  on public.participants;
drop policy if exists participants_leave on public.participants;
create policy participants_read on public.participants for select to authenticated
  using (brand_id = (select public.current_brand()));
create policy participants_seat on public.participants for insert to authenticated
  with check (brand_id = (select public.current_brand())
              and player_id = (select auth.uid())::text
              and public.room_belongs(room_id, brand_id));
create policy participants_edit on public.participants for update to authenticated
  using (brand_id = (select public.current_brand()) and player_id = (select auth.uid())::text)
  with check (brand_id = (select public.current_brand()) and player_id = (select auth.uid())::text
              and public.room_belongs(room_id, brand_id));
create policy participants_leave on public.participants for delete to authenticated
  using (brand_id = (select public.current_brand()) and player_id = (select auth.uid())::text);

-- Functions are executable by PUBLIC unless told otherwise.
revoke execute on function
  public.current_brand(), public.room_belongs(text, text), public.room_json(public.rooms),
  public.guard_room(), public.seat_changed(), public.seat_vacated(), public.sweep_room(text),
  public.sync_room(text, text, text, text, text, boolean), public.leave_room(text, boolean),
  public.cast_vote(text, text, integer), public.clear_vote(text, integer),
  public.reveal_room(text, integer), public.new_round(text, integer),
  public.set_timer(text, integer, integer), public.expire_timer(text, integer),
  public.award_chips(text, integer), public.revealed_votes(text), public.heartbeat(text),
  public.room_head_counts(), public.bootstrap_profile(text, text), public.join_with_code(text, text),
  public.set_join_code(text, text)
  from public, anon, authenticated;
grant execute on function
  public.current_brand(), public.room_belongs(text, text),
  public.sync_room(text, text, text, text, text, boolean), public.leave_room(text, boolean),
  public.cast_vote(text, text, integer), public.clear_vote(text, integer),
  public.reveal_room(text, integer), public.new_round(text, integer),
  public.set_timer(text, integer, integer), public.expire_timer(text, integer),
  public.award_chips(text, integer), public.revealed_votes(text), public.heartbeat(text),
  public.room_head_counts(), public.bootstrap_profile(text, text), public.join_with_code(text, text)
  to authenticated;

commit;

notify pgrst, 'reload schema';
