export type PlayerRole = "player" | "spectator";

/** Me at this table. The id is always the signed-in account, never stored. */
export interface Identity {
  id: string;
  name: string;
  avatarSeed: string;
  role: PlayerRole;
}

export interface Player {
  /** The account's user id. */
  id: string;
  name: string;
  /** DiceBear avatar seed - deterministic, same seed = same avatar */
  avatarSeed: string;
  role: PlayerRole;
  /** Visible to everyone before the reveal - only "has voted or not" */
  hasVoted: boolean;
  /** Null until cards are revealed - the value is unreadable before that */
  vote: string | null;
  /** Chips won across the planning (see settlePot) */
  chips: number;
  /** Lost contact a moment ago. Keeps the seat, but nobody waits for them. */
  away: boolean;
}

/** A row of the rooms table - the authoritative round state. */
export interface RoomRow {
  id: string;
  deck_id: string;
  story: string;
  revealed: boolean;
  rev: number;
  deadline: string | null;
  /** {player id: card}, filled by the database at the reveal, null before it. */
  results?: Votes | null;
  /** Server-side change counter; absent before migration 0005. */
  seq?: number;
}

/** A row of the participants table. Never carries a vote value. */
export interface SeatRow {
  room_id: string;
  player_id: string;
  name: string;
  avatar_seed: string;
  role: PlayerRole;
  has_voted: boolean;
  voted_rev: number;
  chips: number;
  joined_at: string;
  away?: boolean;
  seq?: number;
}

/** Revealed cards by player id. */
export type Votes = Record<string, string>;

/** The whole truth about a room, read in one go. */
export interface Snapshot {
  /** Server time, to show the timer without trusting this computer's clock. */
  now: number | null;
  room: RoomRow;
  seats: SeatRow[];
  /** My seat had been lost and was taken again. */
  reseated: boolean;
}

/** One estimated story, logged when its round is revealed - the session recap. */
export interface RecapEntry {
  /** The round's rev, so a refresh never logs the same round twice. */
  rev: number;
  story: string;
  /** Formatted estimate like "5d", or "—" when nobody gave one. */
  estimate: string;
  consensus: boolean;
  /** [value, count], the same breakdown the table shows. */
  distribution: [string, number][];
  at: number;
}

/**
 * live       changes stream in as they happen
 * polling    no live stream (a firewall that blocks WebSockets); the table still
 *            works, refreshed every few seconds
 * offline    the database can't be reached; everything resumes by itself
 */
export type Link = "connecting" | "live" | "polling" | "offline";
