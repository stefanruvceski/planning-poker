"use client";

import { memo } from "react";
import { cardHotkey, type Deck } from "@/config/decks";

interface Props {
  deck: Deck;
  myVote: string | null;
  disabled: boolean;
  spectator: boolean;
  onPick: (value: string) => void;
}

/** My hand - cards at the bottom of the screen, lifting on hover. */
function HandDeck({ deck, myVote, disabled, spectator, onPick }: Props) {
  if (spectator) {
    return (
      <div className="hand-pad flex min-h-16 items-center justify-center px-4 pt-2 text-center text-xs text-white/50 sm:text-sm">
        You are the facilitator — you run the story, the reveal and the rounds, but you don&apos;t vote.
      </div>
    );
  }

  return (
    // Two rows on a phone so the whole deck is in reach without scrolling, one
    // row wherever it fits.
    <div className="hand-pad hand" style={{ "--half": Math.ceil(deck.cards.length / 2) } as React.CSSProperties} role="group" aria-label="Your cards">
      {deck.cards.map((c, i) => {
        const selected = myVote === c;
        const hotkey = cardHotkey(i);
        return (
          <button
            key={c}
            onClick={() => onPick(c)}
            disabled={disabled}
            aria-pressed={selected}
            className={`hand-card card-face relative flex items-center justify-center rounded-lg font-bold text-slate-900 ${
              selected ? "hand-card-selected" : ""
            }`}
          >
            {hotkey && (
              <span className="hand-hotkey pointer-events-none absolute left-1 top-0.5 text-[9px] font-semibold text-slate-400" aria-hidden="true">
                {hotkey}
              </span>
            )}
            {c}
          </button>
        );
      })}
    </div>
  );
}

export default memo(HandDeck);
