"use client";

import "./globals.css";
import CrashScreen from "@/components/CrashScreen";

/** The last resort, for a failure in the layout itself; it brings its own page. */
export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <CrashScreen error={error} onRetry={reset} />
      </body>
    </html>
  );
}
