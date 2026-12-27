"use client";

import type { RoomView } from "@/lib/roomSession";

interface Props {
  meId: string;
  view: RoomView;
}

/**
 * Opt-in diagnostics for the realtime bugs. Add ?debug to the room URL on every
 * client, reproduce the reveal, and screenshot each one: the panel shows exactly
 * what that client sees, so the failure is obvious - a player missing here but
 * not there (presence drop), a vote stuck at null after reveal (the value didn't
 * arrive), or two clients on a different rev (the round didn't converge).
 * Invisible unless ?debug is set, so it's safe to ship.
 */
export default function DebugPanel({ meId, view }: Props) {
  const { link, rev, revealed, results, myVote, votePending, canControl, facilitatorId, players, error } = view;
  const short = (id: string) => id.slice(0, 4);
  return (
    <div className="pointer-events-none fixed left-2 top-16 z-50 max-w-[92vw] rounded-lg border border-white/20 bg-black/85 p-2 font-mono text-[10px] leading-tight text-white/90 shadow-xl sm:text-[11px]">
      <div className="mb-1 font-bold text-emerald-300">DEBUG · rev {rev}</div>
      {error && (
        <div className="mb-1 rounded bg-red-600/80 px-1 py-0.5 font-bold text-white">
          LAST ERROR: {error}
        </div>
      )}
      <div>
        link=<b className={link === "live" ? "text-emerald-400" : "text-red-400"}>{link}</b> revealed=
        <b>{String(revealed)}</b> results=<b>{results ? Object.keys(results).length : "—"}</b>
      </div>
      <div>
        me=<b>{short(meId)}</b> myVote=<b>{myVote ?? "—"}{votePending && " (sending)"}</b> canControl=<b>{String(canControl)}</b>{" "}
        facil=<b>{short(facilitatorId)}</b> players=<b>{players.length}</b>
      </div>
      <table className="mt-1 w-full border-collapse">
        <thead>
          <tr className="text-white/50">
            <th className="pr-2 text-left">id</th>
            <th className="pr-2 text-left">name</th>
            <th className="pr-2 text-left">role</th>
            <th className="pr-2 text-left">voted</th>
            <th className="pr-2 text-left">away</th>
            <th className="text-left">vote</th>
          </tr>
        </thead>
        <tbody>
          {players.map((p) => (
            <tr key={p.id} className={p.id === meId ? "text-gold" : ""}>
              <td className="pr-2">{short(p.id)}</td>
              <td className="pr-2">{p.name}</td>
              <td className="pr-2">{p.role === "spectator" ? "spec" : "play"}</td>
              <td className="pr-2">{p.hasVoted ? "yes" : "—"}</td>
              <td className="pr-2">{p.away ? "yes" : "—"}</td>
              <td>{p.vote ?? "·"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
