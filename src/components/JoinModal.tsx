"use client";

import { useEffect, useState } from "react";
import { avatarUrl } from "@/config/avatars";
import { randomSeed } from "@/config/seed";
import type { PlayerRole } from "@/lib/types";
import Modal from "./Modal";

export interface SeatChoice {
  name: string;
  role: PlayerRole;
  avatarSeed: string;
}

interface Props {
  roomName: string;
  /** Prefill from my current seat, or from the profile so it carries across rooms. */
  initial: { name: string; avatarSeed: string; role: PlayerRole };
  /** Already seated and changing something, rather than sitting down. */
  seated: boolean;
  onJoin: (data: SeatChoice) => void;
  /** Keep the seat as it is, or go back to the lobby. */
  onCancel: () => void;
}

export default function JoinModal({ roomName, initial, seated, onJoin, onCancel }: Props) {
  const [name, setName] = useState(initial.name);
  const [spectator, setSpectator] = useState(initial.role === "spectator");
  // Seed is generated on the client only - otherwise SSR and client render
  // different avatars and React reports a hydration mismatch.
  const [seed, setSeed] = useState(initial.avatarSeed);
  useEffect(() => {
    if (!initial.avatarSeed) setSeed(randomSeed());
  }, [initial.avatarSeed]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onJoin({ name: name.trim(), role: spectator ? "spectator" : "player", avatarSeed: seed });
  };

  return (
    <Modal label={seated ? "Change your seat" : "Take a seat"} onClose={seated ? onCancel : undefined} className="w-[92vw] max-w-[360px]">
      <form onSubmit={submit} className="p-6">
        <h2 className="text-center text-xl font-extrabold">{seated ? "Change your seat" : "Take a seat"}</h2>
        <p className="mt-1 text-center text-xs text-white/50">{roomName}</p>

        <div className="mt-4 flex flex-col items-center gap-2">
          <div className="chip-ring h-20 w-20 overflow-hidden rounded-full bg-black/30">
            {seed && <img src={avatarUrl(seed)} alt="Your avatar" className="h-full w-full" />}
          </div>
          <button
            type="button"
            onClick={() => setSeed(randomSeed())}
            className="text-xs text-white/60 underline hover:text-white"
          >
            shuffle avatar 🎲
          </button>
        </div>

        <input
          data-autofocus
          aria-label="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          maxLength={20}
          className="mt-4 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2.5 text-center outline-none focus:border-gold"
        />

        {/* A real checkbox under the switch: the whole row toggles it, and so
            does the keyboard. */}
        <label className="mt-4 flex cursor-pointer items-center justify-between rounded-lg bg-black/30 px-3 py-2.5 focus-within:ring-2 focus-within:ring-gold/60">
          <span className="text-sm">
            Join as spectator
            <span className="block text-[11px] text-white/45">runs the session, doesn&rsquo;t vote (e.g. PM)</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={spectator}
            onChange={(e) => setSpectator(e.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className="relative h-6 w-11 shrink-0 rounded-full bg-slate-600 transition after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-emerald-500 peer-checked:after:translate-x-5"
          />
        </label>

        <button
          type="submit"
          disabled={!name.trim()}
          className="mt-4 w-full rounded-lg bg-gold py-3 font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:opacity-40"
        >
          {seated ? "Save" : "Join table"}
        </button>
        <button type="button" onClick={onCancel} className="mt-3 w-full text-xs text-white/45 underline transition hover:text-white">
          {seated ? "cancel" : "back to the lobby"}
        </button>
      </form>
    </Modal>
  );
}
