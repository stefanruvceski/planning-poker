import { DEFAULT_DECK_ID, getDeck } from "@/config/decks";
import { LatestWriter } from "./latest";
import type { RoomApi, RoomFeed, Watch } from "./roomApi";
import {
  clockOffset,
  dropSeat,
  mergeRoom,
  mergeSeat,
  mergeSnapshot,
  pickFacilitator,
  seatedVotes,
  toPlayers,
  type Seats,
} from "./roomState";
import { settlePot } from "./scoring";
import { computeStats, estimateLabel } from "./stats";
import { readJson, writeJson } from "./storage";
import { delay, sleep } from "./ticker";
import type { Identity, Link, Player, RecapEntry, RoomRow, Votes } from "./types";

/** What the UI renders. A new object only when something in it changed. */
export interface RoomView {
  /** The room has been read at least once. */
  loaded: boolean;
  link: Link;
  players: Player[];
  /** Round state: locks voting the moment the facilitator flips it. */
  revealed: boolean;
  /** The revealed cards, all of them at once; null until they are here. */
  results: Votes | null;
  /** Whether the 3-2-1 should play - only for a reveal I actually witnessed. */
  animateReveal: boolean;
  rev: number;
  story: string;
  deckId: string;
  /** When the timer ends, on THIS computer's clock (epoch ms), or null. */
  deadline: number | null;
  myVote: string | null;
  /** My vote is chosen but the database hasn't confirmed it yet. */
  votePending: boolean;
  canControl: boolean;
  facilitatorId: string;
  winnerIds: string[];
  recap: RecapEntry[];
  /** Last failure, for the debug panel. */
  error: string | null;
}

export const EMPTY_VIEW: RoomView = {
  loaded: false,
  link: "connecting",
  players: [],
  revealed: false,
  results: null,
  animateReveal: false,
  rev: 0,
  story: "",
  deckId: DEFAULT_DECK_ID,
  deadline: null,
  myVote: null,
  votePending: false,
  canControl: false,
  facilitatorId: "",
  winnerIds: [],
  recap: [],
  error: null,
};

/**
 * Every sync also marks me alive. The server calls a seat away after 45s of
 * silence, so while changes stream in live, one every 15s is plenty; without
 * the stream it is also how changes get here, so it runs faster.
 */
const SYNC_LIVE_MS = 15_000;
const SYNC_POLLING_MS = 3_000;
const SYNC_POLLING_HIDDEN_MS = 12_000;
/** A gap this long between two ticks means the computer was asleep. */
const SLEPT_MS = 40_000;

/** How long a click on a control keeps trying before it is dropped. */
const ACT_PATIENCE_MS = 6_000;

/** This tab only: my open vote, the round I was last paid for, and the recap. */
const voteKey = (roomId: string) => `pp:${roomId}:myvote`;
const paidKey = (roomId: string) => `pp:${roomId}:paidRev`;
const recapKey = (roomId: string) => `pp:${roomId}:recap`;

const shallowEqual = <T extends object>(a: T, b: T) =>
  (Object.keys(b) as (keyof T)[]).every((k) => Object.is(a[k], b[k]));

interface Options {
  roomId: string;
  me: Identity;
  api: RoomApi;
  watch: (feed: RoomFeed) => Watch;
  /** Called when the connection may just have come back. */
  onWake?: () => void;
}

/**
 * One seat at one table: keeps the seat alive, keeps the local copy equal to the
 * database, and turns clicks into writes that survive a bad connection. No React
 * in here - useRoom just renders what `getView` returns.
 *
 * The rule behind all of it: the database is the truth, clients never negotiate
 * with each other, and anything missed is repaired by the next sync.
 */
export class RoomSession {
  private view: RoomView = EMPTY_VIEW;
  private listeners = new Set<() => void>();

  private room: RoomRow | null = null;
  private seats: Seats = new Map();
  private players: Player[] = [];
  private link: Link = "connecting";
  private error: string | null = null;
  private offset = 0;

  private started = false;
  private stopped = false;
  private claimed = false;
  private live = false;
  private watching: Watch | null = null;
  private failures = 0;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  private cancelNext = () => {};
  private lastTick = Date.now();
  /** Seats the stream changed while a snapshot was on its way. */
  private touched = new Set<string>();

  private myVote: string | null = null;
  /** Counts my clicks, to tell a snapshot taken before the last one. */
  private voteClicks = 0;
  private votes: LatestWriter<{ rev: number; card: string | null }>;
  private stories: LatestWriter<string>;
  private acting = false;

  /** The rev I last saw OPEN: if that same rev then reveals, I witnessed it. */
  private openRev: number | null = null;
  private animateReveal = false;
  private winnerIds: string[] = [];
  private settledRev: number | null = null;
  private recap: RecapEntry[];
  private cancelTimer = () => {};
  private timerFor: string | null = null;
  private fetchingResults = false;

  constructor(private o: Options) {
    this.votes = new LatestWriter((v) => this.sendVote(v), () => this.emit());
    this.stories = new LatestWriter(
      async (story) => this.applyRoom(await this.guard(this.o.api.setStory(story))),
      () => this.emit()
    );
    const recap = readJson<RecapEntry[]>("session", recapKey(o.roomId));
    this.recap = Array.isArray(recap) ? recap : [];
  }

  // --------------------------------------------------------------- lifecycle

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.sync();
    this.watching = this.o.watch({
      onRoom: (row) => {
        this.applyRoom(row);
        this.emit();
      },
      onSeat: (row) => {
        this.touched.add(row.player_id);
        this.seats = mergeSeat(this.seats, row);
        this.emit();
      },
      onSeatGone: (id) => {
        this.touched.add(id);
        this.seats = dropSeat(this.seats, id);
        this.emit();
        // My own seat went while I'm sitting here (another tab of mine closed):
        // take it back right away.
        if (id === this.o.me.id) void this.sync();
      },
      onLive: (live) => {
        if (this.live === live) return;
        this.live = live;
        // Going live: whatever changed before the stream started was missed.
        // Losing it: fall back to frequent syncs at once.
        void this.sync();
      },
    });
    window.addEventListener("online", this.wake);
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("pageshow", this.wake);
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("visibilitychange", this.wake);
  }

  /** Stop for good. `leave` when I walked away from the table. */
  stop(leave: boolean): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelNext();
    this.cancelTimer();
    this.votes.cancel();
    this.stories.cancel();
    this.watching?.close();
    window.removeEventListener("online", this.wake);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("pageshow", this.wake);
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("visibilitychange", this.wake);
    // After a sync still on its way, or that would seat me again.
    if (leave) void Promise.resolve(this.syncing).then(() => this.o.api.leave(true));
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getView = (): RoomView => this.view;

  /** Back from a hidden tab, a tunnel or a closed lid. */
  private wake = () => {
    if (this.stopped || document.visibilityState === "hidden") return;
    // After a real sleep the socket often looks open but is dead, and would take
    // most of a minute to notice. Don't wait for that.
    if (Date.now() - this.lastTick > SLEPT_MS) this.watching?.restart();
    this.failures = 0;
    this.o.onWake?.();
    void this.sync();
  };

  private onOffline = () => {
    this.link = "offline";
    this.emit();
  };

  /** Closing the tab and refreshing it look the same from here, so this only
   *  announces it; coming back within the grace period takes it back. */
  private onPageHide = () => this.o.api.leave(false);

  // -------------------------------------------------------------------- sync

  /** Read the truth. Concurrent calls share one request, plus one more after it
   *  so nothing that prompted a call is missed. */
  private sync(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.cancelNext();
    this.syncing = this.syncOnce().finally(() => {
      this.syncing = null;
      if (this.syncAgain && !this.stopped) {
        this.syncAgain = false;
        void this.sync();
      } else this.schedule();
    });
    return this.syncing;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.lastTick = Date.now();
    this.cancelNext();
    const base = this.failures
      ? Math.min(1000 * 2 ** (this.failures - 1), 10_000)
      : this.live
        ? SYNC_LIVE_MS
        : document.visibilityState === "hidden"
          ? SYNC_POLLING_HIDDEN_MS
          : SYNC_POLLING_MS;
    // A little spread, so ten clients don't all knock in the same instant.
    this.cancelNext = delay(() => {
      if (Date.now() - this.lastTick > SLEPT_MS) this.watching?.restart();
      void this.sync();
    }, base * (0.85 + Math.random() * 0.3));
  }

  private async syncOnce(): Promise<void> {
    this.touched.clear();
    const clicks = this.voteClicks;
    const sentAt = Date.now();
    try {
      const snap = await this.o.api.sync(!this.claimed);
      if (this.stopped) return;
      this.claimed = true;
      this.failures = 0;
      this.error = null;
      this.link = this.live ? "live" : "polling";
      const offset = clockOffset(snap, sentAt, Date.now());
      // Only move the clock for a real difference, or the countdown would jitter.
      if (offset !== null && Math.abs(offset - this.offset) > 250) this.offset = offset;
      this.seats = mergeSnapshot(this.seats, snap.seats, this.touched);
      this.applyRoom(snap.room);
      this.reconcileVote(snap.reseated, clicks);
    } catch (e) {
      if (this.stopped) return;
      this.fail(e);
      this.failures++;
      // One lost request is noise; two in a row is a lost connection.
      if (this.failures > 1 || navigator.onLine === false) this.link = "offline";
    }
    this.emit();
  }

  /** Take over a room row, wherever it came from, if it isn't older than ours. */
  private applyRoom(row: RoomRow | null): void {
    if (!row || this.stopped) return;
    const prev = this.room;
    const next = mergeRoom(prev, row);
    if (next === prev) return;
    this.room = next;

    if (!prev) {
      // First look at the room: a revealed round was revealed without me.
      this.openRev = next.revealed ? null : next.rev;
      this.restoreVote(next);
    } else {
      if (!next.revealed) this.openRev = next.rev;
      // A new round (or another deck, which is one too) clears my card.
      if (next.rev !== prev.rev) {
        this.votes.cancel();
        this.setMyVote(null);
      }
    }
    this.animateReveal = next.revealed && this.openRev === next.rev;

    if (next.revealed && !next.results) void this.fetchResults(next.rev);
    if (next.revealed && next.results) this.settle(next, next.results);
    if (!next.revealed) this.winnerIds = [];
    this.armTimer();
  }

  /** The cards normally arrive with the reveal. When they didn't (a database
   *  without migration 0005), keep asking until they are here - a round must
   *  never stay blank because one request failed. */
  private async fetchResults(rev: number): Promise<void> {
    if (this.fetchingResults) return;
    this.fetchingResults = true;
    for (let tries = 0; !this.stopped; tries++) {
      const room = this.room;
      if (!room?.revealed || room.rev !== rev || room.results) break;
      try {
        const votes = await this.o.api.revealedVotes();
        if (this.room?.rev === rev && this.room.revealed && !this.room.results && this.seats.size) {
          this.applyRoom({ ...this.room, results: seatedVotes(votes, this.seats.values()) });
          this.emit();
          break;
        }
      } catch (e) {
        this.fail(e);
      }
      await sleep(Math.min(300 * 2 ** tries, 5000));
    }
    this.fetchingResults = false;
    // The round moved on meanwhile and the next one is waiting for its cards.
    if (this.room?.revealed && !this.room.results && !this.stopped) void this.fetchResults(this.room.rev);
  }

  // -------------------------------------------------------------------- vote

  vote(card: string): void {
    const room = this.room;
    if (!room || room.revealed || this.o.me.role === "spectator") return;
    const next = this.myVote === card ? null : card;
    this.voteClicks++;
    this.setMyVote(next);
    this.votes.push({ rev: room.rev, card: next });
    this.emit();
  }

  private async sendVote({ rev, card }: { rev: number; card: string | null }): Promise<void> {
    const open = () => !this.stopped && this.room?.rev === rev && !this.room.revealed;
    if (!open()) return;
    let accepted = await this.guard(this.o.api.vote(rev, card));
    if (!accepted && open()) {
      // Refused in a round we think is open: our seat or our view is stale. A
      // sync repairs either, then it is worth exactly one more try.
      await this.sync();
      if (open()) accepted = await this.guard(this.o.api.vote(rev, card));
    }
    if (accepted) {
      // Reflect it now rather than when the change echoes back - and don't let a
      // snapshot that was read just before it say otherwise.
      this.voteClicks++;
      this.touched.add(this.o.me.id);
      const mine = this.seats.get(this.o.me.id);
      if (mine && this.room?.rev === rev)
        this.seats = new Map(this.seats).set(mine.player_id, { ...mine, has_voted: card !== null, voted_rev: rev });
    } else if (this.votes.pending?.value.card === card) {
      this.setMyVote(null);
    }
  }

  private setMyVote(card: string | null): void {
    this.myVote = card;
    writeJson("session", voteKey(this.o.roomId), card === null ? null : { rev: this.room?.rev ?? 0, value: card });
  }

  /** After a refresh: relight my card if it belongs to the round on the table.
   *  The database only knows THAT I voted, by design, so this tab remembers. */
  private restoreVote(room: RoomRow): void {
    const saved = readJson<{ rev: number; value: string }>("session", voteKey(this.o.roomId));
    if (saved?.rev === room.rev && getDeck(room.deck_id).cards.includes(saved.value)) this.myVote = saved.value;
    else writeJson("session", voteKey(this.o.roomId), null);
  }

  /** Make my lit card and the database agree after a snapshot. */
  private reconcileVote(reseated: boolean, clicksBefore: number): void {
    const room = this.room;
    if (!room || room.revealed || this.myVote === null) return;
    if (this.votes.pending || this.voteClicks !== clicksBefore) return;
    const mine = this.seats.get(this.o.me.id);
    if (!mine || (mine.has_voted && mine.voted_rev === room.rev)) return;
    if (reseated) this.votes.push({ rev: room.rev, card: this.myVote });
    else this.setMyVote(null); // taken back from another tab of mine
  }

  // ---------------------------------------------------------- round controls

  reveal = () => this.act((rev) => this.o.api.reveal(rev), (r) => !r.revealed && this.players.some((p) => p.hasVoted));
  reset = () => this.act((rev) => this.o.api.newRound(rev), (r) => r.revealed);
  setDeck = (id: string) => this.act((rev) => this.o.api.setDeck(rev, id), (r) => r.deck_id !== id);
  startTimer = (seconds: number) => this.act((rev) => this.o.api.setTimer(rev, seconds), (r) => !r.revealed);
  stopTimer = () => this.act((rev) => this.o.api.setTimer(rev, null), (r) => r.deadline !== null);

  setStory = (story: string): void => {
    if (story !== (this.stories.pending?.value ?? this.room?.story)) this.stories.push(story);
  };

  /** One control at a time, each tied to the round it was clicked in, so a
   *  double click or a retry can never act on the following round. */
  private async act(run: (rev: number) => Promise<RoomRow | null>, allowed: (room: RoomRow) => boolean): Promise<void> {
    const room = this.room;
    if (!room || this.acting || !allowed(room)) return;
    this.acting = true;
    const giveUpAt = Date.now() + ACT_PATIENCE_MS;
    try {
      for (let tries = 0; !this.stopped && this.room?.rev === room.rev; tries++) {
        try {
          const row = await this.guard(run(room.rev));
          if (row) this.applyRoom(row);
          else await this.sync();
          break;
        } catch {
          if (Date.now() > giveUpAt) break;
          await sleep(400 * 2 ** tries);
          if (this.room && !allowed(this.room)) break; // it did get through
        }
      }
    } finally {
      this.acting = false;
      this.emit();
    }
  }

  /** When the time is up, the facilitator's client reveals at once and the
   *  others step in shortly after, in case that client is asleep. */
  private armTimer(): void {
    const room = this.room;
    const key = room && !room.revealed && room.deadline ? `${room.rev}|${room.deadline}` : null;
    if (key === this.timerFor) return;
    this.cancelTimer();
    this.timerFor = key;
    if (!room || key === null) return;
    const due = Date.parse(room.deadline!) - this.offset;
    const serverChecks = this.o.api.checksTimer;
    const ring = async () => {
      if (this.timerFor !== key || this.stopped) return;
      try {
        // Nobody voted: nothing to reveal, the timer just ends. The server makes
        // the same call where it checks the time itself.
        const over = serverChecks || this.players.some((p) => p.hasVoted);
        const { api } = this.o;
        this.applyRoom(await this.guard(over ? api.expireTimer(room.rev) : api.setTimer(room.rev, null)));
        this.emit();
      } catch {
        // Tried again below.
      }
      if (this.timerFor === key) this.cancelTimer = delay(() => void ring(), 1000);
    };
    const arm = () => {
      if (this.timerFor !== key) return;
      if (pickFacilitator(this.players) === this.o.me.id) void ring();
      else if (serverChecks) this.cancelTimer = delay(() => void ring(), 1500 + Math.random() * 1000);
    };
    this.cancelTimer = delay(arm, Math.max(0, due - Date.now()));
  }

  // --------------------------------------------------------- pot and recap

  /**
   * Settle the round, once, from the complete set of cards. Every client reaches
   * the same winners from the same cards; each only ever pays its own seat.
   */
  private settle(room: RoomRow, results: Votes): void {
    const deck = getDeck(room.deck_id);
    // My card didn't make it into the round - don't leave it lit as if it had.
    if (this.myVote !== null && !(this.o.me.id in results)) this.setMyVote(null);
    this.log(room, results);
    if (this.settledRev === room.rev) return;
    this.settledRev = room.rev;
    const { winners, each } = settlePot(results, deck);
    this.winnerIds = winners;
    if (!winners.includes(this.o.me.id) || each < 1) return;
    if (!this.o.api.awardIsIdempotent) {
      // An older database pays whoever asks, so this tab remembers it was paid.
      if (readJson<number>("session", paidKey(this.o.roomId)) === room.rev) return;
      writeJson("session", paidKey(this.o.roomId), room.rev);
    }
    void this.collect(room.rev, each);
  }

  private async collect(rev: number, chips: number): Promise<void> {
    for (let tries = 0; tries < 5 && !this.stopped && this.room?.rev === rev; tries++) {
      try {
        return await this.guard(this.o.api.awardChips(chips));
      } catch {
        // Only a database that remembers who was paid may be asked twice.
        if (!this.o.api.awardIsIdempotent) return;
        await sleep(500 * 2 ** tries);
      }
    }
  }

  /** One recap line per round; fixing the story afterwards fixes the line. */
  private log(room: RoomRow, results: Votes): void {
    if (!Object.keys(results).length) return;
    const at = this.recap.findIndex((e) => e.rev === room.rev);
    if (at < 0 && this.clearedRev === room.rev) return;
    if (at >= 0 && this.recap[at].story === room.story) return;
    const deck = getDeck(room.deck_id);
    const stats = computeStats(results, deck);
    const entry: RecapEntry = {
      rev: room.rev,
      story: room.story,
      estimate: estimateLabel(stats, deck),
      consensus: stats.consensus,
      distribution: stats.distribution,
      at: at >= 0 ? this.recap[at].at : Date.now(),
    };
    this.recap = at >= 0 ? this.recap.map((e, i) => (i === at ? entry : e)) : [...this.recap, entry];
    writeJson("session", recapKey(this.o.roomId), this.recap);
  }

  private clearedRev: number | null = null;
  clearRecap = (): void => {
    this.clearedRev = this.room?.rev ?? null;
    this.recap = [];
    writeJson("session", recapKey(this.o.roomId), null);
    this.emit();
  };

  // ------------------------------------------------------------------ output

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
    console.warn("[pp]", this.error);
  }

  /** Note a failure on its way to whoever handles it. */
  private async guard<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  /** Rebuild the view and tell React, but only if something visible changed. */
  private emit(): void {
    if (this.stopped) return;
    const { room } = this;
    const pending = this.votes.pending;
    const myId = this.o.me.id;
    const mine = pending && pending.value.rev === room?.rev ? { id: myId, hasVoted: pending.value.card !== null } : undefined;
    this.players = toPlayers(this.seats, room, this.players, mine);
    const facilitatorId = pickFacilitator(this.players);
    const deadline = room && !room.revealed && room.deadline ? Date.parse(room.deadline) - this.offset : null;
    const next: RoomView = {
      loaded: room !== null,
      link: this.link,
      players: this.players,
      revealed: room?.revealed ?? false,
      results: room?.revealed ? (room.results ?? null) : null,
      animateReveal: this.animateReveal,
      rev: room?.rev ?? 0,
      story: this.stories.pending?.value ?? room?.story ?? "",
      deckId: room?.deck_id ?? DEFAULT_DECK_ID,
      deadline,
      myVote: this.myVote,
      votePending: !!pending,
      canControl: room !== null && (this.o.me.role === "spectator" || facilitatorId === myId),
      facilitatorId,
      winnerIds: this.winnerIds,
      recap: this.recap,
      error: this.error,
    };
    if (shallowEqual(this.view, next)) return;
    this.view = next;
    this.listeners.forEach((l) => l());
  }
}
