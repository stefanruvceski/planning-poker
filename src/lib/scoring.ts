import { cardValue, type Deck } from "@/config/decks";
import { mean } from "./stats";
import type { Votes } from "./types";

/** Two distances this close are the same distance (0.1 + 0.2 and friends). */
const EPSILON = 1e-9;

/**
 * Everyone who put a real estimate on the table antes one chip, so the pot is
 * simply how many people estimated; "?" and the coffee card neither pay in nor
 * play. It goes to the estimate closest to the average - several people if they
 * are equally close, which is common on a small table.
 *
 * Every client runs this over the same revealed cards, so they all reach the
 * same answer without another message on the wire. Each client then only ever
 * adjusts its own chip count. Measured against the EXACT mean: rounding it first
 * used to hand the pot to one of two equally close players.
 */
export function settlePot(votes: Votes | null, deck: Deck) {
  const runners = Object.entries(votes ?? {})
    .map(([id, card]) => ({ id, value: cardValue(deck, card) }))
    .filter((c): c is { id: string; value: number } => c.value !== null);
  const average = mean(runners.map((c) => c.value));
  if (average === null || runners.length < 2) return { pot: 0, winners: [] as string[], each: 0 };

  const off = (c: { value: number }) => Math.abs(c.value - average);
  const closest = Math.min(...runners.map(off));
  const winners = runners.filter((c) => off(c) - closest < EPSILON).map((c) => c.id);

  // Split ties evenly; a remainder just stays on the table rather than being
  // invented out of nowhere.
  return { pot: runners.length, winners, each: Math.floor(runners.length / winners.length) };
}
