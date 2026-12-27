import { memo } from "react";
import { avatarUrl } from "@/config/avatars";
import type { Player } from "@/lib/types";

interface Props {
  player: Player;
  /** The tally to show; held back during a reveal so it doesn't name the winner
   *  before the cards do. */
  chips: number;
  isMe: boolean;
  /** The one running the table - dealer button sits with them. */
  isDealer: boolean;
  /** Only then may the vote be shown, so the table turns in one go. */
  showResults: boolean;
  /** Top of the tally so far - nobody wears it while everyone is on zero. */
  isLeader: boolean;
  /** Took this round's pot; briefly lights the count up. */
  wonRound: boolean;
}

/** Avatar + name plate, in the style of the old Zynga seat. */
function Seat({ player, chips, isMe, isDealer, showResults, isLeader, wonRound }: Props) {
  const spectator = player.role === "spectator";
  const ready = player.hasVoted && !spectator;

  return (
    <div className={`seat ${player.away ? "seat-away" : ""}`} title={player.away ? `${player.name} lost connection` : player.name}>
      <div className="relative">
        <img
          src={avatarUrl(player.avatarSeed)}
          alt=""
          className={`seat-avatar rounded-full object-cover ${
            spectator ? "opacity-60 shadow-[0_0_0_3px_#64748b]" : ready ? "glow-turn" : "chip-ring"
          }`}
        />
        {isDealer && (
          <span
            title="Dealer - runs the round"
            className="dealer-button absolute -right-1.5 -top-1 flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-black text-slate-900"
          >
            D
          </span>
        )}
      </div>

      <div
        className={`seat-name w-full truncate rounded-md px-1.5 text-center font-bold ${
          isMe ? "name-plate-me text-black" : "name-plate text-white"
        }`}
      >
        {player.name}
      </div>

      <div className="seat-info table-label">
        {spectator ? (
          <span className="rounded-full border border-white/20 bg-white/10 px-1.5 text-[9px] font-bold uppercase tracking-wide text-white/70">
            {player.away ? "Away" : "Spectator"}
          </span>
        ) : (
          <>
            {/* The chip count, exactly where the old table kept it. */}
            <span
              className={`flex items-center gap-1 text-sm font-extrabold transition-transform ${
                wonRound ? "scale-125 text-emerald-300" : "text-gold"
              }`}
            >
              {isLeader && <span title="Most chips so far">👑</span>}
              <span className="chip chip-gold-mini" />
              {chips}
            </span>
            {(player.away || !showResults) && (
              <span className={`seat-status text-[10px] ${player.away ? "font-bold text-amber-300" : "text-white/55"}`}>
                {player.away ? "Away" : player.hasVoted ? "Ready" : "Thinking…"}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default memo(Seat);
