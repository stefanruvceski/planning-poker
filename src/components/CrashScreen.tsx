"use client";

import { useEffect } from "react";

export default function CrashScreen({ error, onRetry }: { error: Error; onRetry: () => void }) {
  useEffect(() => console.error("[pp]", error), [error]);
  return (
    <main className="flex h-[100dvh] flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-lg font-extrabold">Something went wrong</h1>
      <p className="max-w-sm text-sm text-white/60">Your seat, chips and vote are saved. Reload to get back to the table.</p>
      <div className="flex gap-3">
        <button onClick={() => window.location.reload()} className="rounded-lg bg-gold px-5 py-2 font-extrabold text-black transition hover:brightness-110">
          Reload
        </button>
        <button onClick={onRetry} className="rounded-lg bg-black/40 px-5 py-2 text-sm font-semibold text-white/80 transition hover:bg-black/60">
          Try again
        </button>
      </div>
    </main>
  );
}
