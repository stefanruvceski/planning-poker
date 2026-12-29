# Supabase setup

The room state lives in Postgres, the single source of truth every client
reconciles against. Realtime streams the changes; a sync every few seconds
repairs whatever the stream missed.

## Migrations

Run each file in `migrations/` **once, in order**: Supabase Dashboard → SQL
Editor → paste the whole file → Run (or `supabase db push`).

Check that the last line made it into the editor before running: pasted scripts
have been cut off at 20,000 characters. A longer file can be run in pieces, split
between statements, each wrapped in its own `begin;` … `commit;`.

| File | What it does |
|------|--------------|
| `0001` | rooms, participants, votes |
| `0002` | brands, login, per-brand isolation |
| `0003` | presence on the server clock |
| `0004` | guests with a team code |
| `0005` | seats that survive a lost connection, safe tenants, quiet realtime |
| `0006` | a harmless query for the keep-alive, so the free project isn't paused |

Only `0005` and `0006` may be run again. The older ones refuse once something newer is in
place: re-running `0001` used to hand every table to people who aren't signed in.
Don't re-run the `seeds/` on a live project either - they overwrite the brand's
teams and logo and move the listed emails to that brand.

`0005` can be applied while people are playing. Tabs on the previous version of
the app keep working against it, and the current app works without it (see
`src/lib/legacyRoomApi.ts`), so deploying and migrating need no coordination.

### Before and after 0005

Until `0005` is in, anyone who can sign in - guests included - can assign
themselves to any brand. After applying it, check who is in without an invite:

```sql
select p.user_id, p.brand_id, p.display_name, p.created_at
from profiles p join auth.users u on u.id = p.user_id
where p.brand_id is not null order by p.created_at;
```

If anybody there is unknown, clear their `brand_id` and change that brand's code;
everyone else keeps their access. A team code is stored as a hash, so it can be
replaced but not looked up:

```sql
select set_join_code('acme', 'the-code-you-share');   -- null turns guest access off
```

A database that ran the first version of `0004` still has the codes in plain text
in `brands.join_code`. Nothing reads that column any more; once you have the codes
written down somewhere safe, it can go:
`alter table public.brands drop column join_code;`

## Tables

| Table | Realtime | Who can read | Purpose |
|-------|----------|--------------|---------|
| `rooms` | on | the brand | round state. `results` holds the cards, and is null until the reveal |
| `participants` | on | the brand | who's at the table, `has_voted`, chips, `away` - **no vote value** |
| `votes` | **off** | **nobody** | the estimates |
| `seat_beats` | **off** | nobody | last sign of life per seat |
| `seat_memory` | off | nobody | what a vacated seat was worth, for 12 hours |
| `join_attempts` | off | nobody | wrong team codes in the last hour |
| `brands` | off | own brand, without the code | name, logo, teams |
| `brand_members` | off | nobody | the invite list |
| `profiles` | off | own row; `brand_id` is not writable | display name, avatar |

Clients write through functions (`sync_room`, `cast_vote`, `reveal_room`, ...),
which check the brand, the round and the seat. The database copies the votes into
`rooms.results` in the same statement that reveals the round, so the reveal and
its values are one change.

## Life of a seat

- Every `sync_room` is a sign of life: every 15s while live, from a worker so
  that background tabs aren't slowed down.
- 45s of silence: `away`. Still seated, vote still counts, nobody waits for it.
- 5 minutes: the seat is freed. Coming back within 12 hours restores the chips,
  within 10 minutes the seating order too.
- Closing the tab: freed after 20s, which is what makes a refresh invisible.
- Walking back to the lobby: freed at once.

No cron does the sweeping; whoever is at the table does. Two things never
clean themselves up: rows of rooms nobody visits, and anonymous users.

## Checks

`tests/reliable_seats.sql` exercises the rules above, including every way around
them we know of, and rolls back. Run it against a **local** database:

```bash
supabase start      # with the migrations applied
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  -v ON_ERROR_STOP=1 -f supabase/tests/reliable_seats.sql
```
