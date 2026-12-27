import type { Player, RoomRow, SeatRow, Snapshot, Votes } from "./types";

/**
 * How what we hold is merged with what arrives. Pure functions, so the rules
 * that decide who is at the table can be tested without a browser or a socket.
 *
 * Two sources describe the room: snapshots we ask for and changes streamed to
 * us. They travel separately and can overtake each other, so nothing is applied
 * blindly: rows carry a server-side counter (`seq`) and the older one loses.
 */
export type Seats = ReadonlyMap<string, SeatRow>;

const older = (next: { seq?: number }, held: { seq?: number }) =>
  next.seq !== undefined && held.seq !== undefined && Number(next.seq) < Number(held.seq);

const same = <T extends object>(a: T, b: T) =>
  (Object.keys(b) as (keyof T)[]).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;

export function mergeSeat(seats: Seats, row: SeatRow): Seats {
  const held = seats.get(row.player_id);
  if (held && older(row, held)) return seats;
  return new Map(seats).set(row.player_id, row);
}

export function dropSeat(seats: Seats, playerId: string): Seats {
  if (!seats.has(playerId)) return seats;
  const next = new Map(seats);
  next.delete(playerId);
  return next;
}

/**
 * Replace the roster with a snapshot. `touched` are the seats that changed on
 * the stream while the snapshot was on its way: for those, what we hold is what
 * counts - otherwise somebody who sat down in that instant would vanish again.
 */
export function mergeSnapshot(seats: Seats, snapshot: SeatRow[], touched: ReadonlySet<string>): Seats {
  const next = new Map<string, SeatRow>();
  for (const row of snapshot) {
    const held = seats.get(row.player_id);
    if (touched.has(row.player_id)) {
      if (held) next.set(row.player_id, older(held, row) ? row : held);
    } else next.set(row.player_id, held && older(row, held) ? held : row);
  }
  for (const id of touched) {
    const held = seats.get(id);
    if (held && !next.has(id)) next.set(id, held);
  }
  return next;
}

/** Only the cards of players at the table. The database already sends exactly
 *  those with the reveal; this is for votes that had to be fetched separately. */
export function seatedVotes(votes: Votes, seats: Iterable<SeatRow>): Votes {
  const out: Votes = {};
  for (const s of seats) if (s.role === "player" && s.player_id in votes) out[s.player_id] = votes[s.player_id];
  return out;
}

/** The newer of two room rows; keeps the held object when nothing changed. */
export function mergeRoom(held: RoomRow | null, next: RoomRow): RoomRow {
  if (!held) return next;
  if (older(next, held)) return held;
  const { id, deck_id, story, revealed, rev, seq } = next;
  const deadline = next.deadline ?? null;
  // The cards of a revealed round never change, so once we have them, keep them:
  // before migration 0005 they don't come with the row.
  const results = !revealed ? null : (next.results ?? (held.rev === rev ? held.results : null) ?? null);
  const unchanged =
    held.deck_id === deck_id &&
    held.story === story &&
    held.revealed === revealed &&
    held.rev === rev &&
    (held.deadline === deadline || Date.parse(held.deadline ?? "") === Date.parse(deadline ?? "")) &&
    !!held.results === !!results;
  if (unchanged) return held.seq === seq ? held : Object.assign(held, { seq });
  return { id, deck_id, story, revealed, rev, deadline, results, seq };
}

/**
 * The visible player list, in seating order. Unchanged players keep their object
 * identity (and an unchanged list its own), so a quiet table renders nothing.
 */
export function toPlayers(seats: Seats, room: RoomRow | null, prev: Player[], mine?: { id: string; hasVoted: boolean }): Player[] {
  const rev = room?.rev ?? 0;
  const results: Votes | null = room?.revealed ? (room.results ?? null) : null;
  const before = new Map(prev.map((p) => [p.id, p]));
  const next = [...seats.values()]
    .sort((a, b) => Date.parse(a.joined_at) - Date.parse(b.joined_at) || (a.player_id < b.player_id ? -1 : 1))
    .map((s): Player => {
      const vote = results?.[s.player_id] ?? null;
      const flagged = s.has_voted && s.voted_rev === rev;
      const player: Player = {
        id: s.player_id,
        name: s.name,
        avatarSeed: s.avatar_seed,
        role: s.role,
        // Once the cards are known they decide: no card, no vote.
        hasVoted: s.role === "player" && (results ? vote !== null : mine?.id === s.player_id ? mine.hasVoted : flagged),
        vote,
        chips: s.chips,
        away: s.away ?? false,
      };
      const held = before.get(s.player_id);
      return held && same(held, player) ? held : player;
    });
  return next.length === prev.length && next.every((p, i) => p === prev[i]) ? prev : next;
}

/**
 * Who runs the round: a spectator who is here, otherwise the longest-seated
 * player who is here. Skipping the ones who dropped off is what keeps the table
 * from getting stuck behind a facilitator whose laptop went to sleep.
 */
export function pickFacilitator(players: Player[]): string {
  const here = players.filter((p) => !p.away);
  return (here.find((p) => p.role === "spectator") ?? here[0] ?? players[0])?.id ?? "";
}

/** Server clock minus this computer's clock, or null when the server didn't say. */
export const clockOffset = (snapshot: Snapshot, sentAt: number, receivedAt: number): number | null =>
  snapshot.now === null ? null : snapshot.now - (sentAt + receivedAt) / 2;
