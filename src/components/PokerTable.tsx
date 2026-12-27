"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DECK_LIST, getDeck, type Deck } from "@/config/decks";
import { computeStats, countVotes, estimateLabel } from "@/lib/stats";
import { layoutTable } from "@/lib/tableLayout";
import type { Brand } from "@/lib/tenant";
import type { Player, Votes } from "@/lib/types";
import ChipStack, { chipTone } from "./ChipStack";
import FeltEmblem from "./FeltEmblem";
import PlayingCard from "./PlayingCard";
import Seat from "./Seat";
import StoryBar from "./StoryBar";

interface Props {
  /** The tenant, for the logo pressed into the felt. */
  brand: Brand;
  players: Player[];
  story: string;
  deckId: string;
  revealed: boolean;
  /**
   * The revealed cards, all of them at once, or null. Cards and numbers are
   * driven by this, never by `revealed`, so the table turns in one go.
   */
  results: Votes | null;
  meId: string;
  /** True only for the facilitator - the spectator running the session. */
  canControl: boolean;
  /** Play the 3-2-1 only for a reveal witnessed live, not on joining a room
   *  whose round was already revealed. */
  animateReveal: boolean;
  /** Whose seat carries the dealer button. */
  facilitatorId: string;
  /** Who takes this round's pot. */
  winnerIds: string[];
  /** When the voting timer fires (epoch ms, this computer's clock), or null. */
  deadline: number | null;
  onReveal: () => void;
  onReset: () => void;
  onStory: (text: string) => void;
  /** Facilitator switches the deck; every table converges on it. */
  onDeck: (deckId: string) => void;
  onStartTimer: (seconds: number) => void;
  /** Facilitator stops a running countdown without revealing. */
  onCancelTimer: () => void;
}

/** Facilitator-only deck switch, shown before the reveal. */
function DeckPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  return (
    <label className="flex items-center gap-2 rounded-full bg-black/35 px-3 py-0.5 text-xs text-white/75">
      <span className="uppercase tracking-wide text-white/50">Deck</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="cursor-pointer rounded-md border border-white/15 bg-[#1b202b] px-2 py-0.5 font-semibold text-white outline-none focus:border-gold"
      >
        {DECK_LIST.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const TIMER_PRESETS = [30, 60, 120];
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Live countdown to the deadline - everyone sees the same one. Urgent under 10s. */
function Countdown({ deadline }: { deadline: number }) {
  const [left, setLeft] = useState(() => Math.ceil((deadline - Date.now()) / 1000));
  useEffect(() => {
    // Wake exactly when the shown second changes, not on a fixed beat.
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      const ms = deadline - Date.now();
      setLeft(Math.ceil(ms / 1000));
      if (ms > 0) t = setTimeout(tick, (ms % 1000 || 1000) + 5);
    };
    tick();
    return () => clearTimeout(t);
  }, [deadline]);
  const shown = Math.max(0, left);
  return (
    <div
      role="timer"
      className={`table-label flex items-center gap-1.5 rounded-full px-4 py-1 text-sm font-extrabold tabular-nums sm:text-base ${
        shown <= 10 ? "animate-pulse bg-red-600/80 text-white" : "bg-black/40 text-gold"
      }`}
    >
      ⏱ {fmt(shown)}
    </div>
  );
}

/** Facilitator-only presets to start the voting timer. */
function TimerPresets({ onStart }: { onStart: (seconds: number) => void }) {
  return (
    <div className="flex items-center gap-1.5 text-xs text-white/60">
      <span className="uppercase tracking-wide text-white/40">Timer</span>
      {TIMER_PRESETS.map((s) => (
        <button
          key={s}
          onClick={() => onStart(s)}
          className="rounded-full bg-black/35 px-2.5 py-0.5 font-semibold text-white/80 transition hover:bg-black/55 hover:text-white"
        >
          {fmt(s)}
        </button>
      ))}
    </div>
  );
}

/**
 * A deliberate 3-2-1 plays after the facilitator reveals, then the cards turn.
 * One step per number: it springs in over a soft ring that ripples outward.
 */
const REVEAL_STEP_MS = 800;

function RevealCountdown({ n }: { n: number }) {
  return (
    <div className="relative flex h-16 w-16 items-center justify-center sm:h-20 sm:w-20" role="status" aria-label={`Revealing in ${n}`}>
      <span key={`ring-${n}`} className="count-ring absolute h-12 w-12 rounded-full border-2 border-gold/50 sm:h-14 sm:w-14" />
      <span key={n} className="count-number table-label absolute text-5xl font-extrabold text-gold sm:text-6xl">
        {n}
      </span>
    </div>
  );
}

/** The middle of the table once the cards are up. */
function Results({ results, deck }: { results: Votes; deck: Deck }) {
  const stats = useMemo(() => computeStats(results, deck), [results, deck]);
  return (
    <>
      <div className="flex max-w-full items-end justify-center gap-3 sm:gap-6">
        <div>
          <div className="table-label text-[10px] uppercase tracking-wide text-white/60 sm:text-[11px]">
            {stats.average === null ? "Most picked" : "Average"}
          </div>
          <div className="table-label whitespace-nowrap text-2xl font-extrabold text-gold sm:text-3xl">
            {estimateLabel(stats, deck)}
          </div>
        </div>
        <div className="flex flex-wrap justify-center gap-1.5 pb-1">
          {stats.distribution.map(([value, n]) => (
            <div
              key={value}
              className="rounded bg-black/45 px-2 py-0.5 text-center shadow-[inset_0_1px_0_rgba(255,255,255,.12)]"
            >
              <div className="text-sm font-bold">{value}</div>
              <div className="text-[10px] text-white/60">×{n}</div>
            </div>
          ))}
        </div>
      </div>
      {stats.consensus ? (
        <div className="table-label text-sm font-bold text-emerald-300">🎉 Consensus!</div>
      ) : stats.wideSpread ? (
        // Names are deliberately left out - only the range is shown, so the
        // outliers can speak up rather than being called out.
        <div className="table-label rounded-full bg-black/25 px-3 py-0.5 text-xs font-bold text-amber-300 sm:text-sm">
          ⚠️ Wide spread{" "}
          <span className="font-semibold text-amber-200/80">
            (low {stats.low} · high {stats.high})
          </span>
        </div>
      ) : null}
    </>
  );
}

/** Cards flip, then the bets are gathered, then the pot is pushed to the winner. */
const GATHER_AFTER_MS = 450;
const PAY_AFTER_MS = 1500;

/** Size of the box the table may fill. Null until measured. */
function useBox() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, box] as const;
}

const place = (p: { x: number; y: number }): React.CSSProperties => ({
  transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`,
});

function PokerTable(props: Props) {
  const { brand, players, story, deckId, revealed, results, meId, canControl, animateReveal } = props;
  const { facilitatorId, winnerIds, deadline } = props;
  const deck = getDeck(deckId);
  const { voted, total } = countVotes(players);
  // Everyone who can vote has - the cue for the facilitator to reveal.
  const allVoted = total > 0 && voted === total;

  // "Me" at the bottom, the others clockwise from there.
  const ordered = useMemo(() => {
    const me = players.findIndex((p) => p.id === meId);
    return me > 0 ? [...players.slice(me), ...players.slice(0, me)] : players;
  }, [players, meId]);

  const [boxRef, box] = useBox();
  const table = useMemo(() => layoutTable(box?.w ?? 0, box?.h ?? 0, ordered.length), [box, ordered.length]);

  // 3-2-1 between the reveal and the cards turning. `count` is the number on
  // screen; `countdownDone` flips once it finishes.
  const [count, setCount] = useState(3);
  const [countdownDone, setCountdownDone] = useState(false);
  useEffect(() => {
    setCount(3);
    // Joined into an already-revealed round: skip the 3-2-1 and show the cards.
    setCountdownDone(revealed && !animateReveal);
    if (!revealed || !animateReveal) return;
    const timers = [
      setTimeout(() => setCount(2), REVEAL_STEP_MS),
      setTimeout(() => setCount(1), REVEAL_STEP_MS * 2),
      setTimeout(() => setCountdownDone(true), REVEAL_STEP_MS * 3),
    ];
    return () => timers.forEach(clearTimeout);
  }, [revealed, animateReveal]);

  // The moment the table actually turns: the count has finished AND the cards
  // are here. Drives the cards, chips and numbers - never `revealed`.
  const showdown = revealed && results !== null && countdownDone;

  const [phase, setPhase] = useState<"bet" | "pot" | "payout">("bet");
  useEffect(() => {
    if (!showdown) {
      setPhase("bet");
      return;
    }
    const gather = setTimeout(() => setPhase("pot"), GATHER_AFTER_MS);
    const pay = setTimeout(() => setPhase("payout"), PAY_AFTER_MS);
    return () => {
      clearTimeout(gather);
      clearTimeout(pay);
    };
  }, [showdown]);

  // The database pays the winner the instant the round is revealed. Keep showing
  // the old tally until the pot has been pushed across, or the new count (and
  // the crown) would give the winner away before the cards turn.
  const settled = useRef(new Map<string, number>());
  const paidOut = !revealed || phase === "payout" || !animateReveal;
  useEffect(() => {
    if (paidOut) settled.current = new Map(players.map((p) => [p.id, p.chips]));
  }, [paidOut, players]);
  const chipsOf = (p: Player) => (paidOut ? p.chips : (settled.current.get(p.id) ?? p.chips));

  // Nobody wears the crown while the whole table is still on zero.
  const topChips = Math.max(0, ...ordered.map(chipsOf));

  const mid = { x: (box?.w ?? 0) / 2, y: (box?.h ?? 0) / 2 };
  const stackAt = (i: number) => {
    const winner = winnerIds.length ? ordered.findIndex((p) => p.id === winnerIds[i % winnerIds.length]) : -1;
    if (phase === "bet" || winner < 0) {
      const edge = table.size === "roomy" ? 30 : 21;
      return { x: table.cards[i].x - edge, y: table.cards[i].y + edge * 0.6 };
    }
    if (phase === "pot") return { x: mid.x + ((i % 3) - 1) * 26, y: mid.y + 62 + (i % 2) * 14 };
    return table.seats[winner];
  };

  return (
    <div ref={boxRef} className={`table-${table.size} relative h-full w-full`}>
      {box && (
        <>
          {/* Rail + felt, like a real poker table */}
          <div className="rail absolute p-2 sm:p-3" style={table.rail}>
            <div className="felt relative h-full w-full">
              <FeltEmblem brand={brand} />
            </div>
          </div>

          {/* Cards on the felt */}
          {ordered.map((p, i) =>
            p.role === "spectator" ? null : (
              <div key={`c-${p.id}`} className={`table-spot ${p.away && !p.hasVoted ? "opacity-40" : ""}`} style={place(table.cards[i])}>
                <PlayingCard value={showdown ? p.vote : null} revealed={showdown} hasVoted={p.hasVoted} />
              </div>
            )
          )}

          {/* The bets. Own layer, so a stack can travel from its card to the pot
              and on to the winner in one coordinate space. */}
          {ordered.map((p, i) =>
            p.role === "spectator" || !p.hasVoted ? null : (
              <ChipStack
                key={`chips-${p.id}`}
                tone={showdown ? chipTone(deck, p.vote) : "chip-hidden"}
                {...stackAt(i)}
                jitter={(p.id.charCodeAt(0) % 3) - 1}
                faded={phase === "payout" && winnerIds.length > 0}
              />
            )
          )}

          {/* Seats */}
          {ordered.map((p, i) => (
            <div key={p.id} className="table-spot" style={place(table.seats[i])}>
              <Seat
                player={p}
                chips={chipsOf(p)}
                isMe={p.id === meId}
                isDealer={p.id === facilitatorId}
                showResults={showdown}
                isLeader={topChips > 0 && chipsOf(p) === topChips}
                wonRound={phase === "payout" && winnerIds.includes(p.id)}
              />
            </div>
          ))}

          {/* Table centre, above the cards so its controls are always reachable */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div
              className="table-centre pointer-events-auto flex flex-col items-center text-center"
              style={{ maxWidth: table.centreWidth }}
            >
              <StoryBar story={story} editable={canControl} onChange={props.onStory} />

              {!revealed ? (
                <>
                  {deadline !== null && <Countdown deadline={deadline} />}
                  {canControl ? (
                    <>
                      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                        <DeckPicker value={deckId} onChange={props.onDeck} />
                        {deadline === null ? (
                          <TimerPresets onStart={props.onStartTimer} />
                        ) : (
                          <button
                            onClick={props.onCancelTimer}
                            className="text-xs text-white/50 underline transition hover:text-white"
                          >
                            cancel timer
                          </button>
                        )}
                      </div>
                      <button
                        onClick={props.onReveal}
                        disabled={voted === 0}
                        className={`btn-gloss btn-gold rounded-full px-5 py-2 text-sm font-extrabold disabled:cursor-not-allowed disabled:opacity-40 sm:px-7 sm:text-base ${
                          allVoted ? "reveal-ready" : ""
                        }`}
                      >
                        Reveal cards
                      </button>
                    </>
                  ) : (
                    players.length > 0 && (
                      <div className="table-label rounded-full bg-black/30 px-4 py-1.5 text-xs text-white/75 sm:text-sm">
                        Waiting for the facilitator…
                      </div>
                    )
                  )}
                  {total > 0 && (
                    <div
                      role="status"
                      className={`table-label text-xs ${allVoted ? "font-bold text-emerald-300" : "text-white/75"}`}
                    >
                      {voted} / {total} voted
                      {allVoted && " — all in!"}
                    </div>
                  )}
                </>
              ) : showdown ? (
                <>
                  <Results results={results!} deck={deck} />
                  {canControl && (
                    <button
                      onClick={props.onReset}
                      className="btn-gloss btn-cream rounded-full px-5 py-1.5 text-xs font-bold sm:px-6 sm:py-2 sm:text-sm"
                    >
                      New round
                    </button>
                  )}
                </>
              ) : animateReveal && !countdownDone ? (
                <RevealCountdown n={count} />
              ) : (
                <div className="table-label rounded-full bg-black/30 px-4 py-1.5 text-xs text-white/70 sm:text-sm">
                  Revealing…
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default memo(PokerTable);
