# Planning Poker — project notes

Planning poker for a cross-country team, styled after the old Zynga Poker table on Facebook. Feature reference is planningpokeronline.com.

UI language is English (the team spans several countries). Code comments in English too.

## Running it

```bash
npm install
npm run dev        # http://localhost:3210
npm test           # rules, geometry and the room session, no browser needed
npm run typecheck
```

`.env.local` holds `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. The key is a publishable one, meant to sit in the browser. If the file is missing the app throws on boot with a clear message from `src/lib/supabase.ts`.

## Stack and why

- **Next.js 15 (App Router) + TypeScript + Tailwind v4** — deploys free on Vercel.
- **Supabase Postgres + Realtime + Auth** — Vercel is serverless and cannot hold a WebSocket, so the server side is the database. Room state lives in Postgres (see `supabase/migrations`), the single source of truth every client reconciles against; Realtime just streams row changes so the table stays live. Login is required (magic link, 6-digit code, or a guest with a team code), and RLS keeps every brand to itself.
- **DiceBear (bottts)** — avatars generated locally as SVG, no API calls. Imported from `@dicebear/bottts`, never from `@dicebear/collection`, which adds 60–90 kB for thirty unused styles. The `funEmoji` style was rejected: it draws sick faces and surgical masks.
- **No animation library.** Card flip, chips and the 3-2-1 are CSS transforms in `globals.css`; framer-motion was removed for its weight.

## Architecture

```
src/config/decks.ts        card decks — edit values here, no UI needed. Default is
                           "days" (<1d, 2d…10d). A label like "3d" is not a number,
                           so `values` says what each card is worth in the average
                           and `suffix` puts the unit back on it.
src/config/avatars.ts      avatar style (seed.ts: the seed, kept apart so login
                           doesn't load the generator)
src/config/room.ts         room ids: slugs, the one canonical address of a table
src/lib/tenant.tsx         login gate and brand; components/LoginScreens.tsx
src/lib/roomSession.ts     ALL room behaviour, no React: seat, sync, votes, pot, recap
src/lib/useRoom.ts         React's window onto a session
src/lib/roomState.ts       pure merging of snapshots and streamed changes
src/lib/roomApi.ts         every database call, and the realtime channel
src/lib/legacyRoomApi.ts   the same for a database without migration 0005 —
                           delete once every environment has it
src/lib/latest.ts          delivers the newest value, in order, until it lands
src/lib/ticker.ts          timers that background tabs don't slow down
src/lib/tableLayout.ts     where seats and cards go (sizes pair with globals.css)
src/lib/stats.ts           average / consensus / counter; scoring.ts: the pot
src/components/            PokerTable, Seat, PlayingCard, ChipStack, HandDeck, …
src/app/room/[roomId]/     the table
src/app/api/keep-alive/    the scheduled query that keeps Supabase from pausing
supabase/                  migrations, seeds, SQL checks — see supabase/README.md
```

A room is `/room/<brand>__<slug>`; anything else that is typed redirects there.

## Rules that must not regress

**A player at the table stays at the table.** A quiet seat goes `away` first and is freed only after five minutes; every `sync_room` takes the seat back if it is gone, with its chips and vote. Nothing the network does may unmount the room: `tenant.tsx` retries failures and only an actual "no" from the database leads back to the login screen. auth-js hands out a new session object on every return to the tab, so never key an effect on `session` — key it on the user id.

**A vote value is never readable before the reveal.** It is written through `cast_vote()`; the `votes` table has no select grant and no select policy. The database copies the votes into `rooms.results` in the very statement that reveals the round, and wipes them when it closes. `participants` carries `has_voted` but never the value. Do not "simplify" by exposing votes over Realtime or reading the table directly — that defeats the hidden vote.

**Chip colour must not encode the vote before the reveal.** Every stack on the felt uses `chip-hidden` while the round is open; `chipTone()` only picks a denomination colour once the cards have turned.

**The winner is not given away early.** The database pays the pot the instant the round is revealed, about four seconds before the chips are pushed across. `PokerTable` shows the old tally and crown until then.

**The pot is settled once, from the whole round.** `settlePot` runs over `results`, the complete set of cards, never over the player list, which keeps moving. `award_chips` pays a seat once per round (`paid_rev`), however often it is asked.

**Spectators never count.** Not in the average, not in the "x / y voted" counter. That is the whole point of the role (typically the PM).

**The spectator is the facilitator.** Only they can edit the story, reveal, and start a new round; the people estimating only estimate. Fallback: if no spectator is there (or the only one is away), the longest-seated player takes over the controls, otherwise the table would be stuck. This is a rule of the UI, not of the database: anyone in the brand could call `reveal_room`.

**The reveal is atomic.** `revealed` locks voting; `results` carries every card at once. They arrive as one row change, and the table turns in one go. Who counts is decided by the database at that moment, so every screen shows the same average, and it doesn't shift when somebody leaves afterwards.

**A round only moves forward.** A new round, another deck, or un-revealing bumps `rev` by one, in a trigger; a vote from another `rev` is refused. Every control names the round it was clicked in, so a double click or a stale tab does nothing. Editing the story or the timer must NOT bump `rev` — that would wrongly clear votes.

**The database is the single source of truth.** Clients never negotiate state with each other. Rows carry a `seq`, and an older one never overwrites a newer one. Realtime reports itself subscribed a moment before changes really flow, so `live` waits for the `system` confirmation and then syncs. Do not reintroduce peer-to-peer round state (presence/broadcast gossip) — that is exactly the desync this replaced.

**No browser clock is compared to another.** Presence and the timer run on the server's `now()`; clients only show the distance to it.

**An idle table is silent.** `seat_beats` must stay out of the realtime publication: when heartbeats were rows of `participants`, ten idle players streamed 500 messages a minute. Unchanged players keep their object identity, so a sync that brings nothing new renders nothing.

**Never remove a DOM node React rendered.** Swapping the favicon used to take Next's `<link>` out of the head; React then failed on the next navigation, and the address changed while the old page stayed on screen. Edit attributes instead.

**Custom CSS classes stay in `@layer components`.** Outside a layer they beat every Tailwind utility, which is how the ring around the chosen card went missing.

## The chip game

Every reveal settles a pot: one chip per real estimate, taken by whoever landed
closest to the average, split evenly on a tie. `?` and `☕` are not estimates, so
they neither ante nor play. The running total sits on each name plate where the
old table kept the chip count, and the leader wears a crown.

Nobody arbitrates. Every client runs `settlePot` over the same cards and reaches
the same answer, then claims **only its own** chips. Closeness is measured against
the exact mean; only the displayed average is rounded.

Note that with exactly two estimators every round is a tie, because the mean of
two numbers is equidistant from both. The game only gets interesting from three
people up. T-shirt sizes have no mean, so that deck plays without a pot.

The tally belongs to the seat and is kept for 12 hours after leaving it, so it
survives a refresh, a closed tab and lunch, and starts fresh the next day.

## State of play

Done: lobby with team tables and custom rooms, login and per-brand isolation, guests with a team code, deck selection, hidden voting, reveal with flip animation, average + distribution, timer, session recap, phone layout.

Not done yet:

1. Estimation history beyond the current tab — the recap lives in sessionStorage
2. Facilitator rights enforced by the database
3. An admin screen for brands, teams and invites (SQL only today)

## Deployment

Vercel, framework auto-detected. On the Supabase side, run any new file in `supabase/migrations` — the browser talks to Supabase directly; besides the static JS, Vercel only runs the keep-alive.

**Keep-alive.** Supabase pauses a free project after a week with too few database queries, and asks for a few *every day*, not a few a week. `vercel.json` therefore calls `/api/keep-alive` every six hours (UTC, production only), which runs the read-only `keep_alive()` from migration 0006. It answers 502 when the query didn't run, so a broken one shows as failed under the project's Schedules in Vercel. It prevents a pause but can't undo one: a paused project has to be resumed in the Supabase dashboard.

- Repo: `stefanruvceski/planning-poker` (private)
- Vercel project: `stefans-projects-1fea5cda/planning-poker`
- Production: https://planning-poker-hazel-chi.vercel.app

Both `NEXT_PUBLIC_*` variables are already set in the Vercel project for production, preview and development — `.env.local` is gitignored, so they have to live there separately. `.env.example` lists the names.

Vercel refuses to build a Next.js version with a known advisory, which is why the pin is on the latest maintained 15.x rather than the 15.1 line. Keep that in mind before downgrading.

Git integration is connected: a push to a branch builds a preview, a merge to `main` goes straight to production. Previews talk to the same database as production.
