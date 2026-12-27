import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LatestWriter } from "@/lib/latest";
import type { RoomApi, RoomFeed } from "@/lib/roomApi";
import { RoomSession } from "@/lib/roomSession";
import { mergeRoom, mergeSnapshot, pickFacilitator, toPlayers } from "@/lib/roomState";
import type { Identity, RoomRow, SeatRow } from "@/lib/types";

// The session listens to the page; a bare event target is all it needs here.
const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const win = Object.assign(new EventTarget(), { sessionStorage: storage(), localStorage: storage() });
Object.assign(globalThis, { window: win, document: page, Worker: undefined });
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
console.warn = () => {};

const seat = (id: string, over: Partial<SeatRow> = {}): SeatRow => ({
  room_id: "b__r", player_id: id, name: id, avatar_seed: id, role: "player", has_voted: false, voted_rev: -1,
  chips: 0, joined_at: `2026-01-01T00:00:0${id.charCodeAt(0) % 10}Z`, away: false, seq: 1, ...over,
});
const room = (over: Partial<RoomRow> = {}): RoomRow => ({
  id: "b__r", deck_id: "days", story: "", revealed: false, rev: 0, deadline: null, results: null, seq: 1, ...over,
});
const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A tiny database: just enough rules to play a round against. */
function table(t: TestContext, me: Identity = { id: "a", name: "a", avatarSeed: "a", role: "player" }) {
  win.sessionStorage = storage();
  const db = { room: room(), seats: [seat("a"), seat("b")], votes: {} as Record<string, string>, awards: 0, down: false, seq: 1 };
  let feed!: RoomFeed;
  const up = async () => { if (db.down) throw new Error("offline"); };
  const touch = (over: Partial<RoomRow>) => (db.room = { ...db.room, ...over, seq: ++db.seq });
  const api: RoomApi = {
    sync: async () => { await up(); return { now: Date.now(), room: { ...db.room }, seats: db.seats.map((s) => ({ ...s })), reseated: false }; },
    vote: async (rev, card) => {
      await up();
      if (db.room.revealed || rev !== db.room.rev) return false;
      if (card === null) delete db.votes[me.id]; else db.votes[me.id] = card;
      db.seats = db.seats.map((s) => (s.player_id === me.id ? { ...s, has_voted: card !== null, voted_rev: rev, seq: ++db.seq } : s));
      return true;
    },
    reveal: async (rev) => { await up(); if (rev === db.room.rev && !db.room.revealed) touch({ revealed: true, results: { ...db.votes } }); return { ...db.room }; },
    newRound: async (rev) => { await up(); if (rev === db.room.rev) { db.votes = {}; touch({ revealed: false, results: null, rev: rev + 1 }); } return { ...db.room }; },
    setTimer: async () => ({ ...db.room }),
    expireTimer: async () => ({ ...db.room }),
    setStory: async (story) => { await up(); return touch({ story }); },
    setDeck: async () => ({ ...db.room }),
    revealedVotes: async () => { await up(); return db.votes; },
    awardChips: async () => { await up(); db.awards++; },
    awardIsIdempotent: true,
    checksTimer: true,
    leave: () => {},
  };
  const session = new RoomSession({ roomId: "b__r", me, api, watch: (f) => { feed = f; return { restart() {}, close() {} }; } });
  session.start();
  t.after(() => session.stop(false));
  return { db, session, view: session.getView, feed: () => feed, api, touch };
}

test("a snapshot cannot remove somebody who sat down while it was on its way", () => {
  const held = new Map([["a", seat("a")], ["new", seat("new", { seq: 9 })]]);
  assert.deepEqual([...mergeSnapshot(held, [seat("a")], new Set(["new"])).keys()], ["a", "new"]);
  assert.deepEqual([...mergeSnapshot(held, [seat("a")], new Set()).keys()], ["a"]);
  // ...nor bring back somebody who left in that instant.
  assert.deepEqual([...mergeSnapshot(new Map(), [seat("gone")], new Set(["gone"])).keys()], []);
});

test("an older change never overwrites a newer one", () => {
  const now = room({ revealed: true, results: { a: "3d" }, seq: 5 });
  assert.equal(mergeRoom(now, room({ story: "late", seq: 4 })), now);
  const held = new Map([["a", seat("a", { has_voted: true, voted_rev: 0, seq: 7 })]]);
  assert.equal(mergeSnapshot(held, [seat("a", { seq: 3 })], new Set()).get("a")!.has_voted, true);
});

test("a quiet table keeps the very same player objects, so nothing re-renders", () => {
  const seats = new Map([["a", seat("a")], ["b", seat("b")]]);
  const first = toPlayers(seats, room(), []);
  assert.equal(toPlayers(new Map([...seats].map(([k, v]) => [k, { ...v }])), room(), first), first);
});

test("the controls move on when the facilitator drops off", () => {
  const seats = (away: boolean) => new Map([["b", seat("b")], ["s", seat("s", { role: "spectator", away })], ["c", seat("c")]]);
  assert.equal(pickFacilitator(toPlayers(seats(false), room(), [])), "s");
  assert.equal(pickFacilitator(toPlayers(seats(true), room(), [])), "b");
});

test("only the last of several quick choices is kept, in order", async () => {
  const sent: string[] = [];
  const w = new LatestWriter<string>(async (v) => { await settle(v === "3d" ? 20 : 1); sent.push(v); });
  w.push("3d"); w.push("5d"); w.push("8d");
  await settle(60);
  assert.deepEqual(sent, ["3d", "8d"]);
});

test("a vote made offline arrives once the connection is back", async (t) => {
  const { db, session, view } = table(t);
  await settle();
  db.down = true;
  session.vote("5d");
  await settle(50);
  assert.equal(view().myVote, "5d");
  assert.equal(view().votePending, true);
  db.down = false;
  await settle(700);
  assert.equal(db.votes.a, "5d");
  assert.equal(view().votePending, false);
});

test("a snapshot read just before my vote cannot take it back", async (t) => {
  const { db, session, view, api } = table(t);
  await settle();
  const before = { now: null, room: { ...db.room }, seats: db.seats.map((s) => ({ ...s })), reseated: false };
  let answer!: () => void;
  api.sync = () => new Promise((resolve) => (answer = () => resolve(before)));
  session.vote("3d"); // the click...
  page.dispatchEvent(new Event("visibilitychange")); // ...then a sync that reads too early
  await settle(5);
  answer();
  await settle(5);
  assert.equal(view().myVote, "3d");
  assert.equal(view().players.find((p) => p.id === "a")!.hasVoted, true);
});

test("the reveal and its values arrive as one, and the pot is claimed once", async (t) => {
  const { db, session, view, feed, touch } = table(t);
  await settle();
  session.vote("5d");
  await settle();
  touch({ revealed: true, results: { a: "5d", b: "5d" } });
  feed().onRoom({ ...db.room });
  assert.deepEqual(view().results, { a: "5d", b: "5d" });
  assert.equal(view().animateReveal, true);
  feed().onRoom({ ...db.room, story: "renamed", seq: 99 });
  await settle();
  assert.equal(db.awards, 1);
  assert.deepEqual(view().recap.map((r) => [r.story, r.estimate]), [["renamed", "5d"]]);
});

test("a double click on New round opens one round", async (t) => {
  const { db, session, touch, feed } = table(t, { id: "a", name: "a", avatarSeed: "a", role: "spectator" });
  await settle();
  touch({ revealed: true, results: {} });
  feed().onRoom({ ...db.room });
  void session.reset(); void session.reset();
  await settle(20);
  assert.equal(db.room.rev, 1);
});

test("refreshing keeps my card lit in the same round, and only there", async (t) => {
  const first = table(t);
  await settle();
  first.touch({ rev: 3 });
  first.feed().onRoom({ ...first.db.room });
  first.session.vote("8d");
  await settle();
  const saved = win.sessionStorage;
  const again = table(t);
  win.sessionStorage = saved;
  again.db.room = room({ rev: 3 });
  again.db.seats = [seat("a", { has_voted: true, voted_rev: 3 })];
  await settle(5);
  assert.equal(again.view().myVote, "8d");
  again.touch({ rev: 4 });
  again.feed().onRoom({ ...again.db.room });
  assert.equal(again.view().myVote, null);
});

test("one lost request is a hiccup, two are a lost connection", async (t) => {
  const { db, view, feed } = table(t);
  await settle();
  assert.equal(view().link, "polling");
  feed().onLive(true);
  await settle();
  assert.equal(view().link, "live");
  db.down = true;
  feed().onLive(false);
  await settle();
  assert.equal(view().link, "live");
  await settle(1300);
  assert.equal(view().link, "offline");
  assert.equal(view().players.length, 2, "the table stays put while offline");
});
