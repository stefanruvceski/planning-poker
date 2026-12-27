"use client";

import { useEffect, useState } from "react";
import type { Link } from "@/lib/types";

/** Most hiccups fix themselves faster than anyone could read about them. */
const SHOW_AFTER_MS = 1500;

/**
 * Says out loud that the connection is gone, and that nothing is lost: the seat
 * is kept, the vote is sent as soon as there is a way. No refresh needed.
 */
export default function ConnectionNotice({ link, votePending }: { link: Link; votePending: boolean }) {
  const [shown, setShown] = useState(false);
  const offline = link === "offline";
  useEffect(() => {
    if (!offline) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [offline]);

  if (!shown) return null;
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-16 z-40 flex justify-center px-4">
      <div className="flex items-center gap-2 rounded-full border border-amber-300/40 bg-[#2a2110]/95 px-4 py-2 text-xs font-semibold text-amber-200 shadow-xl sm:text-sm">
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-400" />
        {votePending
          ? "Connection lost. Your vote will be sent as soon as it’s back."
          : "Connection lost. Reconnecting — your seat is saved."}
      </div>
    </div>
  );
}
