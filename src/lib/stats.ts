import { cardValue, isEstimate, type Deck } from "@/config/decks";
import type { Player, Votes } from "./types";

export interface VoteStats {
  /** Mean of the numeric estimates to one decimal, for display. */
  average: number | null;
  /** Everybody gave the same estimate. "?" and "☕" are not something to agree on. */
  consensus: boolean;
  /** [value, vote count], most votes first, then in deck order. */
  distribution: [string, number][];
  /** The lowest / highest numeric estimates, as their card labels (e.g. "2d"). */
  low: string | null;
  high: string | null;
  /** True when the estimates disagree enough to be worth a quick chat. */
  wideSpread: boolean;
}

/**
 * How far apart the estimates have to be before we flag disagreement: the top
 * estimate at least this many times the bottom one, and not merely the next card
 * up - in Powers of 2 every neighbour is twice the last, and a warning on every
 * round is a warning nobody reads. Deliberately only the range is surfaced,
 * never who voted it, so nobody is singled out.
 */
const SPREAD_RATIO = 2;

/** Exact mean of the numeric cards - round only what is shown, never the maths. */
export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/**
 * Everything shown in the middle of the table, from the revealed cards alone.
 * Not from the player list: that keeps moving after a reveal, and the average
 * must not shift because somebody left the call.
 */
export function computeStats(votes: Votes | null, deck: Deck): VoteStats {
  const cards = Object.values(votes ?? {});
  const numeric = cards
    .map((label) => ({ label, n: cardValue(deck, label) }))
    .filter((c): c is { label: string; n: number } => c.n !== null);

  const counts = new Map<string, number>();
  cards.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1));

  let low: string | null = null;
  let high: string | null = null;
  let wideSpread = false;
  if (numeric.length >= 2) {
    const min = numeric.reduce((a, b) => (b.n < a.n ? b : a));
    const max = numeric.reduce((a, b) => (b.n > a.n ? b : a));
    low = min.label;
    high = max.label;
    // Ratio when the floor is above zero; a zero next to any real estimate is
    // itself a disagreement worth naming.
    const apart = deck.cards.indexOf(high) - deck.cards.indexOf(low);
    wideSpread = apart > 1 && (min.n > 0 ? max.n / min.n >= SPREAD_RATIO : true);
  }

  const average = mean(numeric.map((c) => c.n));
  return {
    average: average === null ? null : Math.round(average * 10) / 10,
    consensus: cards.length > 1 && counts.size === 1 && isEstimate(cards[0]),
    distribution: [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || deck.cards.indexOf(a[0]) - deck.cards.indexOf(b[0])
    ),
    low,
    high,
    wideSpread,
  };
}

/** The round in one label: "4.5d", or the most picked size ("M", "M / L"). */
export function estimateLabel(stats: VoteStats, deck: Deck): string {
  if (stats.average !== null) return `${stats.average}${deck.suffix ?? ""}`;
  const sizes = stats.distribution.filter(([card]) => isEstimate(card));
  const top = sizes.filter(([, n]) => n === sizes[0][1]).map(([card]) => card);
  return top.length && top.length <= 2 ? top.join(" / ") : "—";
}

/**
 * The "x / y voted" counter. Spectators are NEVER counted - that is the whole
 * point of the role - and nobody waits for a player whose connection dropped,
 * unless their card is already down.
 */
export function countVotes(players: Player[]): { voted: number; total: number } {
  const voting = players.filter((p) => p.role === "player" && (!p.away || p.hasVoted));
  return { voted: voting.filter((p) => p.hasVoted).length, total: voting.length };
}
