import type { RealtimeChannel } from "@supabase/supabase-js";
import { legacyRoomApi } from "./legacyRoomApi";
import { RequestError, request, rpcOnExit, supabase } from "./supabase";
import { delay } from "./ticker";
import type { Identity, RoomRow, SeatRow, Snapshot, Votes } from "./types";

/** Everything a table asks of the database. Each call throws if it fails. */
export interface RoomApi {
  /** Keep / take / restore my seat, mark me alive, and read the whole room.
   *  `claim` when I just sat down, so my name and role win. */
  sync(claim: boolean): Promise<Snapshot>;
  /** Cast (or with null, take back) my vote. False if the round has moved on. */
  vote(rev: number, card: string | null): Promise<boolean>;
  reveal(rev: number): Promise<RoomRow | null>;
  newRound(rev: number): Promise<RoomRow | null>;
  /** Start a countdown, or stop it with null. */
  setTimer(rev: number, seconds: number | null): Promise<RoomRow | null>;
  /** Reveal because time is up - the server checks that it really is. */
  expireTimer(rev: number): Promise<RoomRow | null>;
  setStory(story: string): Promise<RoomRow | null>;
  setDeck(rev: number, deckId: string): Promise<RoomRow | null>;
  /** The cards of a revealed round, when the room row came without them. */
  revealedVotes(): Promise<Votes>;
  awardChips(count: number): Promise<void>;
  /** True when awarding twice for one round is harmless, so it may be retried. */
  readonly awardIsIdempotent: boolean;
  /** True when expireTimer is refused before time is up, so anyone may call it. */
  readonly checksTimer: boolean;
  /** Give up the seat: at once, or with a short grace in case it's a refresh. */
  leave(now: boolean): void;
}

export interface RoomFeed {
  onRoom(row: RoomRow): void;
  onSeat(row: SeatRow): void;
  onSeatGone(playerId: string): void;
  /** The stream really delivers now (true), or stopped doing so (false). */
  onLive(live: boolean): void;
}

export interface Watch {
  /** Start over with a fresh channel, e.g. after the computer slept. */
  restart(): void;
  close(): void;
}

const isMissing = (e: unknown) => e instanceof RequestError && e.code === "PGRST202";

function modernRoomApi(roomId: string, me: Identity, deckId: string): RoomApi {
  const rpc = <T>(fn: string, args: Record<string, unknown> = {}) =>
    request<T>(fn, supabase.rpc(fn, { p_room_id: roomId, ...args }));
  const patch = (label: string, values: Partial<RoomRow>) =>
    request<RoomRow | null>(
      label,
      supabase
        .from("rooms")
        .update(values)
        .eq("id", roomId)
        .select("id, deck_id, story, revealed, rev, deadline, results, seq")
        .maybeSingle()
    );

  return {
    sync: async (claim) => {
      const data = await rpc<Omit<Snapshot, "reseated">>("sync_room", {
        p_name: me.name,
        p_avatar_seed: me.avatarSeed,
        p_role: me.role,
        p_deck_id: deckId,
        p_claim: claim,
      });
      // The database restores a returning seat's vote by itself.
      return { ...data, reseated: false };
    },
    vote: (rev, card) =>
      card === null
        ? rpc<boolean>("clear_vote", { p_round_rev: rev })
        : rpc<boolean>("cast_vote", { p_value: card, p_round_rev: rev }),
    reveal: (rev) => rpc("reveal_room", { p_rev: rev }),
    newRound: (rev) => rpc("new_round", { p_rev: rev }),
    setTimer: (rev, seconds) => rpc("set_timer", { p_rev: rev, p_seconds: seconds }),
    expireTimer: (rev) => rpc("expire_timer", { p_rev: rev }),
    setStory: (story) => patch("set story", { story }),
    setDeck: (_rev, id) => patch("set deck", { deck_id: id }),
    revealedVotes: async () =>
      Object.fromEntries(
        (await rpc<{ player_id: string; value: string }[]>("revealed_votes")).map((v) => [v.player_id, v.value])
      ),
    awardChips: (count) => rpc("award_chips", { p_delta: count }),
    awardIsIdempotent: true,
    checksTimer: true,
    leave: (now) => rpcOnExit("leave_room", { p_room_id: roomId, p_now: now }),
  };
}

/** Until when to assume the database doesn't have migration 0005. Asked again
 *  now and then, so open tabs move over by themselves once it has run. */
const RECHECK_MS = 5 * 60_000;
let legacyUntil = 0;

/**
 * The room API. Runs on the functions from migration 0005, and steps down to the
 * older tables-and-heartbeat protocol when the database doesn't have them yet,
 * so deploying the app and running the migration need no coordination.
 */
export function createRoomApi(roomId: string, brandId: string, me: Identity, deckId: string): RoomApi {
  const modern = modernRoomApi(roomId, me, deckId);
  const old = legacyRoomApi(roomId, brandId, me, deckId);
  let legacy = legacyUntil > Date.now();
  const pick = () => (legacy ? old : modern);
  return {
    sync: async (claim) => {
      if (legacyUntil > Date.now()) return old.sync(claim);
      try {
        const snapshot = await modern.sync(claim);
        legacy = false;
        return snapshot;
      } catch (e) {
        if (!isMissing(e)) throw e;
        legacy = true;
        legacyUntil = Date.now() + RECHECK_MS;
        return old.sync(claim);
      }
    },
    vote: (...a) => pick().vote(...a),
    reveal: (...a) => pick().reveal(...a),
    newRound: (...a) => pick().newRound(...a),
    setTimer: (...a) => pick().setTimer(...a),
    expireTimer: (...a) => pick().expireTimer(...a),
    setStory: (...a) => pick().setStory(...a),
    setDeck: (...a) => pick().setDeck(...a),
    revealedVotes: () => pick().revealedVotes(),
    awardChips: (...a) => pick().awardChips(...a),
    get awardIsIdempotent() {
      return pick().awardIsIdempotent;
    },
    get checksTimer() {
      return pick().checksTimer;
    },
    leave: (...a) => pick().leave(...a),
  };
}

/** How long a channel gets to come up (or come back) before we replace it. */
const CHANNEL_PATIENCE_MS = 15_000;
let channelNo = 0;

/**
 * The live stream of a room's changes. The library reconnects a dropped socket
 * and rejoins the channel by itself; we only step in when that hasn't worked
 * for a while, with a new channel under a new name - asking for the old name
 * would hand back the old, dying channel.
 */
export function watchRoom(roomId: string, feed: RoomFeed): Watch {
  let channel: RealtimeChannel | null = null;
  let cancelWatchdog = () => {};
  let closed = false;
  let attempts = 0;

  const waitOrReplace = () => {
    cancelWatchdog();
    // Spread retries out, so a whole team doesn't come back in the same instant.
    const patience = Math.min(CHANNEL_PATIENCE_MS * 1.5 ** attempts, 60_000) * (0.8 + Math.random() * 0.4);
    cancelWatchdog = delay(() => {
      attempts++;
      open();
    }, patience);
  };

  const open = () => {
    if (closed) return;
    const previous = channel;
    const ch = supabase.channel(`room:${roomId}:${++channelNo}`);
    channel = ch;
    const current = () => channel === ch && !closed;

    ch.on("postgres_changes", { event: "*", schema: "public", table: "rooms", filter: `id=eq.${roomId}` }, (p) => {
      if (current() && (p.new as RoomRow).id === roomId) feed.onRoom(p.new as RoomRow);
    });
    ch.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "participants", filter: `room_id=eq.${roomId}` },
      (p) => {
        if (!current()) return;
        // The filter covers deletes only as long as the table's replica identity
        // says so. Checked here too, because getting it wrong means my old seat
        // at another table being swept removes me from this one.
        const row = (p.eventType === "DELETE" ? p.old : p.new) as SeatRow;
        if (row.room_id !== roomId) return;
        if (p.eventType === "DELETE") feed.onSeatGone(row.player_id);
        else feed.onSeat(row);
      }
    );
    // "Subscribed" only means the channel is open; changes start flowing when
    // the database side confirms, a moment later. Until then we are not live.
    ch.on("system", {}, (p: { extension?: string; status?: string }) => {
      if (!current() || p.extension !== "postgres_changes") return;
      if (p.status === "ok") {
        cancelWatchdog();
        attempts = 0;
        feed.onLive(true);
      } else {
        feed.onLive(false);
        waitOrReplace();
      }
    });
    ch.subscribe((status) => {
      if (!current() || status === "SUBSCRIBED") return;
      feed.onLive(false);
      waitOrReplace();
    });

    waitOrReplace();
    if (previous) void supabase.removeChannel(previous);
  };

  open();
  return {
    restart: () => {
      feed.onLive(false);
      attempts = 0;
      open();
    },
    close: () => {
      closed = true;
      cancelWatchdog();
      if (channel) void supabase.removeChannel(channel);
      channel = null;
    },
  };
}
