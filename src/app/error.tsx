"use client";

import CrashScreen from "@/components/CrashScreen";

/** Anything that breaks while rendering a page ends here, not on a white screen. */
export default function PageError({ error, reset }: { error: Error; reset: () => void }) {
  return <CrashScreen error={error} onRetry={reset} />;
}
