"use client";

import { useEffect, useRef } from "react";

interface Props {
  /** What a screen reader announces. */
  label: string;
  /** Esc, or a click beside the box. Leave out when there is no way around it. */
  onClose?: () => void;
  className?: string;
  children: React.ReactNode;
}

/**
 * A dialog on the browser's own <dialog>: it traps the focus, hands it back
 * afterwards and makes the table behind it inert, so nobody votes by accident
 * while reading the recap. Scrolls when the screen is shorter than its content.
 */
export default function Modal({ label, onClose, className = "", children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    dialog?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose?.()}
      className={`m-auto max-h-[calc(100dvh-1.5rem)] rounded-2xl border border-white/10 bg-gradient-to-b from-[#252b38] to-[#151922] text-inherit shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm ${className}`}
    >
      {children}
    </dialog>
  );
}
