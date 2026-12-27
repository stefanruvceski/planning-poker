"use client";

import { useEffect, useState } from "react";
import { request, supabase } from "./supabase";

const REFRESH_MS = 10_000;

/**
 * How many people are currently sitting at each room of the caller's brand, for
 * the lobby head counts. Counted in the DATABASE (server clock) via the
 * room_head_counts() RPC. Refreshed lightly, and not at all while nobody is
 * looking at the tab.
 */
export function useRoomCounts(brandId: string): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      try {
        const rows = await request<{ room_id: string; n: number }[]>("head counts", supabase.rpc("room_head_counts"));
        if (!active) return;
        const next = Object.fromEntries(rows.map((r) => [r.room_id, r.n]));
        setCounts((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      } catch {
        // The badges are a nicety; the next round of numbers is on its way.
      }
      clearTimeout(timer);
      if (active) timer = setTimeout(load, REFRESH_MS);
    };

    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [brandId]);

  return counts;
}
