"use client";

import { memo, useEffect, useRef, useState } from "react";

interface Props {
  story: string;
  editable: boolean;
  onChange: (text: string) => void;
}

/**
 * The story being estimated. Only the facilitator sees an input; everyone else
 * sees the text, and nothing at all while it is empty.
 */
function StoryBar({ story, editable, onChange }: Props) {
  // What I am typing, or null when I'm not: then the shared story shows. Only
  // keystrokes are ever sent, so two facilitators can't bounce their texts off
  // each other forever.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };

  const flush = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    if (latest.current.draft !== null) latest.current.onChange(latest.current.draft);
  };
  useEffect(() => flush, []);

  if (!editable) {
    if (!story.trim()) return null;
    return <div className="max-w-full truncate rounded-full bg-black/35 px-4 py-1 text-xs text-white/85 sm:text-sm" title={story}>{story}</div>;
  }

  return (
    <input
      value={draft ?? story}
      onChange={(e) => {
        setDraft(e.target.value);
        // Debounced: typing shouldn't put a message on the wire per keystroke.
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(flush, 400);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={() => {
        flush();
        setDraft(null);
      }}
      maxLength={80}
      aria-label="Story being estimated"
      placeholder="What are we estimating? (optional)"
      className="w-80 max-w-full rounded-full border border-white/15 bg-black/35 px-4 py-1.5 text-center text-base text-white outline-none transition placeholder:text-white/40 focus:border-gold focus:bg-black/50 sm:text-sm"
    />
  );
}

export default memo(StoryBar);
