-- Security and round-integrity checks for migration 0005, for a LOCAL database:
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/reliable_seats.sql
-- Runs in one transaction and rolls everything back. Prints "all checks passed",
-- or stops at the first check that fails.
begin;

create function pg_temp.act_as(p_user text) returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'email', coalesce(
      (select email from auth.users where id = p_user::uuid), ''))::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create function pg_temp.check_that(p_what text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAILED: %', p_what; end if;
  raise notice 'ok: %', p_what;
end $$;
-- Runs a statement and reports whether it was refused.
create function pg_temp.refused(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when insufficient_privilege or check_violation or raise_exception then
  return true;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

insert into public.brands (id, name) values ('t-red', 'Red'), ('t-blue', 'Blue');
select set_join_code('t-red', 'red-code');
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'ana@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'bob@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'eve@test.local', 'authenticated', 'authenticated');
insert into auth.users (id, aud, role, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000d', 'authenticated', 'authenticated', true);
insert into public.brand_members (email, brand_id) values
  ('ana@test.local', 't-red'), ('bob@test.local', 't-red'), ('eve@test.local', 't-blue');

\set ana '\'00000000-0000-0000-0000-00000000000a\''
\set bob '\'00000000-0000-0000-0000-00000000000b\''
\set eve '\'00000000-0000-0000-0000-00000000000c\''
\set guest '\'00000000-0000-0000-0000-00000000000d\''

-- Two players sit down.
select pg_temp.act_as(:ana); select sync_room('t-red__x', 'Ana', 's', 'player', 'days', true) is not null as ana;
select pg_temp.act_as(:bob); select sync_room('t-red__x', 'Bob', 's', 'player', 'days', true) is not null as bob;

-- Tenants.
select pg_temp.act_as(:eve);
select pg_temp.check_that('another brand cannot sync into the room', pg_temp.refused($$select sync_room('t-red__x','Eve','s','player')$$));
select pg_temp.check_that('another brand sees no seats', (select count(*) = 0 from participants where room_id = 't-red__x'));
select pg_temp.check_that('another brand cannot vote in the room', not cast_vote('t-red__x', '5d', 0));
select pg_temp.check_that('a brand cannot squat a room id of another', pg_temp.refused($$insert into rooms(id,deck_id,brand_id) values('t-red__squat','days','t-blue')$$));

select pg_temp.act_as(:guest);
select bootstrap_profile('', 'seed');
select pg_temp.check_that('a guest cannot assign themselves a brand', pg_temp.refused($$update profiles set brand_id='t-red' where user_id=auth.uid()$$));
select pg_temp.check_that('...not even by inserting the profile', pg_temp.refused($$insert into profiles(user_id,brand_id) values(auth.uid(),'t-red')$$));
select pg_temp.check_that('a wrong code binds nothing', join_with_code('t-red', 'nope') is null and current_brand() is null);
select pg_temp.check_that('the right code binds the guest', join_with_code(' T-Red ', 'red-code') = 't-red');
select pg_temp.check_that('and login recognises the guest', bootstrap_profile('', '') = 't-red');
select pg_temp.check_that('the team code is not readable', pg_temp.refused($$select join_code_hash from brands$$));
select pg_temp.check_that('...or changeable', pg_temp.refused($$select set_join_code('t-red', 'mine')$$));

-- Votes.
select pg_temp.act_as(:ana);
select pg_temp.check_that('vote accepted in the open round', cast_vote('t-red__x', '3d', 0));
select pg_temp.check_that('vote and flag land together', (select has_voted and voted_rev = 0 from participants where room_id = 't-red__x' and player_id = :ana));
select pg_temp.check_that('votes table is unreadable', pg_temp.refused('select * from votes'));
select pg_temp.check_that('no values before the reveal', (select count(*) = 0 from revealed_votes('t-red__x')) and (select results is null from rooms where id = 't-red__x'));
select pg_temp.check_that('a vote for another round is refused', not cast_vote('t-red__x', '9d', 7));
select pg_temp.act_as(:bob); select cast_vote('t-red__x', '5d', 0);
update participants set name = 'hacked' where player_id = :ana;
delete from participants where player_id = :ana;
select pg_temp.check_that('cannot touch a colleague''s seat', (select name = 'Ana' from participants where room_id = 't-red__x' and player_id = :ana));
select pg_temp.check_that('cannot write chips', pg_temp.refused($$update participants set chips = 99$$));
select pg_temp.check_that('cannot write results', pg_temp.refused($$update rooms set results = '{}'$$));

-- Reveal and pot.
select reveal_room('t-red__x', 0);
select pg_temp.check_that('reveal carries every value at once', (select results = jsonb_build_object(:ana, '3d', :bob, '5d') from rooms where id = 't-red__x'));
select pg_temp.check_that('a vote after the reveal is refused', not cast_vote('t-red__x', '10d', 0) and not clear_vote('t-red__x'));
select award_chips('t-red__x', 1000); select award_chips('t-red__x', 1);
select pg_temp.check_that('a pot is capped and paid once', (select chips = 2 from participants where room_id = 't-red__x' and player_id = :bob));
update rooms set revealed = false where id = 't-red__x';
select pg_temp.check_that('un-revealing always opens a new round', (select rev = 1 and results is null from rooms where id = 't-red__x'));
select new_round('t-red__x', 0);
select pg_temp.check_that('a double "new round" is one round', (select rev = 1 from rooms where id = 't-red__x'));
update rooms set rev = 0 where id = 't-red__x';
select pg_temp.check_that('rev never goes backwards', (select rev = 1 from rooms where id = 't-red__x'));

-- Timer.
select pg_temp.check_that('timer runs on the server clock', (set_timer('t-red__x', 1, 60) ->> 'deadline')::timestamptz = now() + interval '60 seconds');
select pg_temp.check_that('nobody can ring it early', not (expire_timer('t-red__x', 1) ->> 'revealed')::boolean and (select deadline is not null from rooms where id = 't-red__x'));

-- Seats: quiet -> away -> gone -> back with everything.
select cast_vote('t-red__x', '8d', 1);
reset role; update seat_beats set last_seen = now() - interval '60 seconds' where player_id = :bob;
select pg_temp.act_as(:ana); select sync_room('t-red__x', 'Ana', 's', 'player') is not null as s;
select pg_temp.check_that('quiet for a minute: away, still seated', (select away from participants where room_id = 't-red__x' and player_id = :bob));
reset role; update seat_beats set last_seen = now() - interval '6 minutes' where player_id = :bob;
select pg_temp.act_as(:ana); select sync_room('t-red__x', 'Ana', 's', 'player') is not null as s;
select pg_temp.check_that('quiet for six minutes: seat freed', (select count(*) = 0 from participants where room_id = 't-red__x' and player_id = :bob));
select pg_temp.act_as(:bob); select sync_room('t-red__x', 'Bob', 's', 'player') is not null as s;
select pg_temp.check_that('back with chips and the vote still in', (select chips = 2 and has_voted and voted_rev = 1 and not away from participants where room_id = 't-red__x' and player_id = :bob));

-- A vote counts while its owner is seated at the reveal - the cards on the table
-- and the numbers in the middle are always the same set.
select leave_room('t-red__x', true);
select pg_temp.act_as(:ana); select cast_vote('t-red__x', '2d', 1); select reveal_room('t-red__x', 1);
select pg_temp.check_that('someone who left is not counted', (select results = jsonb_build_object(:ana, '2d') from rooms where id = 't-red__x'));
select pg_temp.act_as(:bob); select sync_room('t-red__x', 'Bob', 's', 'player') is not null as s;
select pg_temp.check_that('...and is not shown as voted when back', (select not has_voted from participants where room_id = 't-red__x' and player_id = :bob));
select new_round('t-red__x', 1); select cast_vote('t-red__x', '2d', 2);
select sync_room('t-red__x', 'Bob', 's', 'spectator', 'days', true) is not null as s;
select pg_temp.check_that('switching to spectator withdraws the vote', (select not has_voted from participants where room_id = 't-red__x' and player_id = :bob) and not cast_vote('t-red__x', '2d', 2));

-- Closing the tab vs refreshing it.
select leave_room('t-red__x');
select sync_room('t-red__x', 'Bob', 's', 'player') is not null as s;
reset role; select pg_temp.check_that('a refresh cancels the goodbye', (select leaving_at is null from seat_beats where player_id = :bob));

select pg_temp.check_that('nothing is callable without signing in',
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname in ('sync_room','cast_vote','reveal_room','join_with_code','heartbeat','sweep_room','room_json')
               and has_function_privilege('anon', p.oid, 'execute')));
select 'all checks passed' as result;
rollback;
