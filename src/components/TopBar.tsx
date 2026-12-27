"use client";

import { memo, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { copyText } from "@/lib/copyText";
import type { Brand } from "@/lib/tenant";
import type { Link as LinkState } from "@/lib/types";
import BrandLogo from "./BrandLogo";

interface Props {
  brand: Brand;
  roomId: string;
  roomName: string;
  deckName: string;
  playerCount: number;
  link: LinkState;
  /** How many stories the session has estimated - drives the recap button. */
  recapCount: number;
  onShowRecap: () => void;
  /** Change my name, avatar or role; absent until I'm seated. */
  onEditSeat?: () => void;
}

const STATUS: Record<LinkState, { label: string; hint: string; dot: string }> = {
  live: { label: "Live", hint: "Connected - changes arrive instantly", dot: "bg-emerald-400" },
  polling: {
    label: "Connected",
    hint: "Connected - this network blocks live updates, so the table refreshes every few seconds",
    dot: "bg-emerald-400/60",
  },
  connecting: { label: "Connecting…", hint: "Connecting…", dot: "animate-pulse bg-amber-400" },
  offline: { label: "Reconnecting…", hint: "Connection lost - trying again", dot: "animate-pulse bg-red-400" },
};

const QUIET_BUTTON =
  "rounded-md bg-black/40 px-2.5 py-1.5 text-sm font-bold text-white/85 shadow transition hover:bg-black/60 active:scale-95 sm:px-3";

function TopBar({ brand, roomId, roomName, deckName, playerCount, link, recapCount, onShowRecap, onEditSeat }: Props) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (resetTimer.current) clearTimeout(resetTimer.current); }, []);

  /** Copy the room URL - that link is the whole invite. Built from the room id,
   *  not from the address bar, so ?debug or ?deck don't travel along. */
  const invite = async () => {
    if (!(await copyText(`${window.location.origin}/room/${roomId}`, "Copy the room link:"))) return;
    setCopied(true);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const status = STATUS[link];
  return (
    <header className="top-bar flex h-14 shrink-0 items-center justify-between gap-3 border-b border-black/60 bg-gradient-to-b from-[#2b3140] to-[#171b24] px-3 shadow-lg sm:px-4">
      <Link href="/" className="flex shrink-0 items-center gap-3 transition hover:opacity-80" title="Back to lobby">
        <BrandLogo brand={brand} className="h-7 w-7 shrink-0" />
        <div className="hidden text-xl font-extrabold leading-none tracking-tight text-white sm:block">{brand.name}</div>
      </Link>

      <div className="flex min-w-0 items-center gap-2 text-sm text-white/70 sm:gap-4">
        <span className="truncate font-semibold text-white">{roomName}</span>
        <span className="hidden shrink-0 rounded bg-black/40 px-2 py-0.5 md:inline">Deck: {deckName}</span>
        <span className="shrink-0 rounded bg-black/40 px-1.5 py-0.5 sm:px-2" title={`${playerCount} at the table`}>
          👥 {playerCount}
        </span>
        <span className="flex shrink-0 items-center gap-1.5" title={status.hint} role="status">
          <span className={`h-2 w-2 rounded-full ${status.dot}`} />
          <span className="sr-only sm:not-sr-only">{status.label}</span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {onEditSeat && (
          <button onClick={onEditSeat} className={QUIET_BUTTON} title="Change your name, avatar or role" aria-label="My seat">
            🪑<span className="hidden lg:inline"> My seat</span>
          </button>
        )}
        {recapCount > 0 && (
          <button onClick={onShowRecap} className={QUIET_BUTTON} title="Session recap" aria-label={`Session recap, ${recapCount}`}>
            📋<span className="hidden lg:inline"> Recap</span> {recapCount}
          </button>
        )}
        <button
          onClick={invite}
          aria-live="polite"
          className={`rounded-md px-3 py-1.5 text-sm font-bold shadow transition active:scale-95 sm:min-w-[116px] ${
            copied ? "bg-emerald-500" : "bg-emerald-600 hover:bg-emerald-500"
          }`}
        >
          {copied ? "Copied ✓" : <>Invite<span className="hidden sm:inline"> team</span></>}
        </button>
      </div>
    </header>
  );
}

export default memo(TopBar);
