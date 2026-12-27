import assert from "node:assert/strict";
import test from "node:test";
import { DECKS } from "@/config/decks";
import { canonicalRoomId, slugifyRoom } from "@/config/room";
import { toMarkdown } from "@/components/RecapModal";
import { settlePot } from "@/lib/scoring";
import { computeStats, countVotes, estimateLabel } from "@/lib/stats";
import { layoutTable, SIZES } from "@/lib/tableLayout";
import type { Player, Votes } from "@/lib/types";

const { days, fibonacci, tshirt, powers } = DECKS;
const cast = (...cards: string[]): Votes => Object.fromEntries(cards.map((c, i) => [`p${i}`, c]));
const player = (over: Partial<Player>): Player => ({
  id: "x", name: "X", avatarSeed: "s", role: "player", hasVoted: false, vote: null, chips: 0, away: false, ...over,
});

test("two estimators always tie, whatever they pick", () => {
  // <1d + 2d averages 1.25; measured against a rounded 1.3 it wrongly went to 2d.
  for (const deck of [days, fibonacci, powers])
    for (const a of deck.cards) for (const b of deck.cards) {
      const { winners, pot } = settlePot(cast(a, b), deck);
      if (pot === 2) assert.deepEqual(winners, ["p0", "p1"], `${deck.id}: ${a} vs ${b}`);
    }
});

test("the pot is one chip per real estimate; ? and coffee neither pay nor play", () => {
  assert.deepEqual(settlePot(cast("3d", "5d", "4d", "?", "☕"), days), { pot: 3, winners: ["p2"], each: 3 });
  assert.equal(settlePot(cast("5d", "?"), days).pot, 0);
  assert.equal(settlePot(cast("M", "L"), tshirt).pot, 0);
});

test("the average rounds for display only", () => {
  const stats = computeStats(cast("<1d", "2d"), days);
  assert.equal(stats.average, 1.3);
  assert.equal(estimateLabel(stats, days), "1.3d");
});

test("consensus needs an estimate to agree on", () => {
  assert.equal(computeStats(cast("5d", "5d"), days).consensus, true);
  assert.equal(computeStats(cast("M", "M", "M"), tshirt).consensus, true);
  assert.equal(computeStats(cast("?", "?"), days).consensus, false);
  assert.equal(computeStats(cast("☕", "☕"), days).consensus, false);
  assert.equal(computeStats(cast("5d"), days).consensus, false);
});

test("sizes without numbers still produce an estimate", () => {
  const label = (...c: string[]) => estimateLabel(computeStats(cast(...c), tshirt), tshirt);
  assert.equal(label("M", "M", "L"), "M");
  assert.equal(label("L", "M"), "M / L");
  assert.equal(label("XS", "S", "M"), "—");
  assert.equal(label("?", "☕"), "—");
});

test("neighbouring cards are not a wide spread", () => {
  assert.equal(computeStats(cast("4", "8"), powers).wideSpread, false);
  assert.equal(computeStats(cast("4", "16"), powers).wideSpread, true);
  assert.equal(computeStats(cast("2d", "8d"), days).wideSpread, true);
});

test("nobody waits for spectators or for players who dropped off", () => {
  const players = [
    player({ hasVoted: true }),
    player({ away: true, hasVoted: true }),
    player({ away: true }),
    player({ role: "spectator" }),
  ];
  assert.deepEqual(countVotes(players), { voted: 2, total: 2 });
});

test("one table has one address", () => {
  for (const raw of ["ruvceski__sandbox", "Ruvceski__Sandbox", "ruvceski__sandbox%20", "sandbox", "RUVCESKI__SANDBOX"])
    assert.equal(canonicalRoomId(raw, "ruvceski"), "ruvceski__sandbox", raw);
  assert.equal(canonicalRoomId("other__x", "ruvceski"), "other__x");
  assert.equal(canonicalRoomId("%", "ruvceski"), "ruvceski__default");
});

test("team names keep their identity in any script", () => {
  assert.equal(slugifyRoom("Identity Payments"), "identity-payments");
  assert.equal(slugifyRoom("Plaćanja"), "placanja");
  assert.equal(slugifyRoom("Плаћања"), "placanja");
  assert.notEqual(slugifyRoom("支払い"), slugifyRoom("設計"));
  assert.equal(slugifyRoom("  !!  "), "");
});

test("a pipe in a story stays inside its recap cell", () => {
  const md = toMarkdown("Room", [
    { rev: 1, story: "API | UI\nsplit <b>", estimate: "5d", consensus: false, distribution: [["5d", 2]], at: 0 },
  ]);
  assert.ok(md.includes("| 1 | API \\| UI split \\<b> | 5d | 2×5d |  |"), md);
});

test("nobody overlaps anybody, from two to twelve people", () => {
  const boxes = { laptop: [1232, 520], small: [1318, 450], desktop: [1872, 880], phone: [378, 660], "small phone": [348, 500], landscape: [820, 260] };
  for (const [name, [w, h]] of Object.entries(boxes))
    for (let n = 2; n <= 12; n++) {
      const t = layoutTable(w, h, n);
      const z = SIZES[t.size];
      const all = [
        ...t.seats.map((p) => ({ ...p, w: z.seatW, h: z.seatH })),
        ...t.cards.map((p) => ({ ...p, w: z.cardW, h: z.cardH })),
      ];
      all.forEach((a, i) => {
        assert.ok(a.x - a.w / 2 >= -1 && a.x + a.w / 2 <= w + 1 && a.y - a.h / 2 >= -1 && a.y + a.h / 2 <= h + 1, `${name}, ${n}: off the screen`);
        for (const b of all.slice(i + 1)) {
          const apart = Math.abs(a.x - b.x) >= (a.w + b.w) / 2 - 1 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2 - 1;
          assert.ok(apart, `${name}, ${n} people: overlap`);
        }
      });
    }
});
