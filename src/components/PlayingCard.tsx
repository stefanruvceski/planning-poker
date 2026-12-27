import { memo } from "react";

interface Props {
  /** Null while the round is open; the value isn't in this browser before that. */
  value: string | null;
  revealed: boolean;
  /** false = player has not voted yet (empty slot) */
  hasVoted: boolean;
}

/** Card on the table: face down until reveal, then flips to its value. */
function PlayingCard({ value, revealed, hasVoted }: Props) {
  if (!hasVoted) {
    return <div className="table-card rounded-lg border-2 border-dashed border-white/25 bg-black/15" aria-label="No vote yet" />;
  }
  const open = revealed && value !== null;
  return (
    <div className="table-card [perspective:800px]" aria-label={open ? `Voted ${value}` : "Card face down"}>
      <div className={`card-flip ${open ? "card-flip-open" : ""}`}>
        <div className="card-back absolute inset-0 rounded-lg [backface-visibility:hidden]" />
        <div className="card-face absolute inset-0 flex items-center justify-center rounded-lg font-bold text-slate-900 [backface-visibility:hidden] [transform:rotateY(180deg)]">
          {value}
        </div>
      </div>
    </div>
  );
}

export default memo(PlayingCard);
