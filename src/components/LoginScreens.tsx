"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

/** While the account is being looked up. Says so when the network is the holdup,
 *  instead of an endless "Loading…". */
export function Splash({ trouble, onRetry }: { trouble: boolean; onRetry: () => void }) {
  return (
    <main className="flex h-[100dvh] flex-col items-center justify-center gap-3 text-sm text-white/50" role="status">
      {trouble ? (
        <>
          <p>Can&rsquo;t reach the server. Trying again…</p>
          <button onClick={onRetry} className="rounded-lg bg-black/40 px-4 py-2 font-semibold text-white/80 transition hover:bg-black/60">
            Retry now
          </button>
        </>
      ) : (
        "Loading…"
      )}
    </main>
  );
}

/**
 * Login: enter an email, then either click the link OR type the 6-digit code
 * from the same email. The code path matters because corporate mail scanners
 * (Outlook / Microsoft Safe Links) pre-open the magic link and burn the
 * one-time token before the user clicks - a typed code can't be consumed that
 * way, so it works where the link doesn't.
 */
export function LoginScreen({ onGuest, onLinkSent }: { onGuest: () => void; onLinkSent: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A used or expired magic link comes back with the reason in the URL.
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    if (!hash.get("error")) return;
    setError(
      hash.get("error_code") === "otp_expired"
        ? "That sign-in link has expired or was already used. Send a new one, or type the code from the email."
        : (hash.get("error_description") ?? "That sign-in link didn't work. Please try again.")
    );
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const addr = email.trim().toLowerCase();
    if (!addr) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithOtp({
      email: addr,
      options: { emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (error) setError(error.message);
    else {
      setSent(true);
      onLinkSent();
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = code.trim();
    if (token.length < 6) return;
    setBusy(true);
    setError(null);
    // On success onAuthStateChange fires and the provider takes over.
    const { error } = await supabase.auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token,
      type: "email",
    });
    setBusy(false);
    if (error) setError(error.message);
  };

  return (
    <main className="flex h-[100dvh] overflow-y-auto px-4 py-6">
      <div className="m-auto w-full max-w-sm rounded-2xl border border-white/10 bg-gradient-to-b from-[#252b38] to-[#151922] p-6 text-center shadow-2xl">
        <h1 className="text-2xl font-extrabold tracking-tight">
          <span className="text-red-500">planning</span>
          <span className="text-white">poker</span>
        </h1>
        {sent ? (
          <>
            <p className="mt-6 text-sm text-white/70">
              We sent a link and a 6-digit code to <span className="font-semibold text-white">{email}</span>.
              Click the link, or enter the code:
            </p>
            <form onSubmit={verify} className="mt-4 flex flex-col gap-3">
              <input
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="123456"
                className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2.5 text-center text-lg tracking-[0.3em] outline-none focus:border-gold"
              />
              {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
              <button
                type="submit"
                disabled={busy || code.length < 6}
                className="w-full rounded-lg bg-gold py-3 font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:opacity-40"
              >
                {busy ? "Verifying…" : "Verify code"}
              </button>
              <button
                type="button"
                onClick={() => { setSent(false); setCode(""); setError(null); }}
                className="text-xs text-white/45 underline transition hover:text-white"
              >
                use a different email
              </button>
            </form>
          </>
        ) : (
          <form onSubmit={send} className="mt-6 flex flex-col gap-3">
            <p className="text-sm text-white/50">Sign in with your work email.</p>
            <input
              type="email"
              autoFocus
              aria-label="Work email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2.5 text-center outline-none focus:border-gold"
            />
            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
            <button
              type="submit"
              disabled={busy || !email.trim()}
              className="w-full rounded-lg bg-gold py-3 font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:opacity-40"
            >
              {busy ? "Sending…" : "Send sign-in email"}
            </button>
            <div className="mt-2 flex items-center gap-3 text-[11px] uppercase tracking-wider text-white/30">
              <span className="h-px flex-1 bg-white/10" />
              or
              <span className="h-px flex-1 bg-white/10" />
            </div>
            <button
              type="button"
              onClick={onGuest}
              disabled={busy}
              className="w-full rounded-lg border border-white/10 bg-black/40 py-2.5 text-sm font-semibold text-white/80 transition hover:bg-black/60 active:scale-95 disabled:opacity-40"
            >
              Join with a team code
            </button>
            <p className="text-[11px] text-white/35">
              No email needed — use the code your team shared with you.
            </p>
          </form>
        )}
      </div>
    </main>
  );
}

/**
 * Guest path: bind an anonymous session to a brand by its shared team code, for
 * users whose company mail never delivers the sign-in email. The code is checked
 * server-side by join_with_code (the code itself is never sent to the browser);
 * on a match the caller is bound to the brand and the provider re-resolves.
 */
export function BrandCodeScreen({ signedIn, onJoined, onBack }: { signedIn: boolean; onJoined: () => void; onBack: () => void }) {
  const [brandId, setBrandId] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = brandId.trim().toLowerCase();
    const secret = code.trim();
    if (!id || !secret) return;
    setBusy(true);
    setError(null);
    // The guest account is only made now, with a code in hand - not for everyone
    // who clicks "Join with a team code" out of curiosity.
    if (!signedIn) {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) {
        setBusy(false);
        setError(error.message);
        return;
      }
    }
    const { data, error } = await supabase.rpc("join_with_code", {
      p_brand_id: id,
      p_code: secret,
    });
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    if (!data) {
      setError("That team or code doesn't match. Check both and try again.");
      return;
    }
    onJoined();
  };

  return (
    <main className="flex h-[100dvh] overflow-y-auto px-4 py-6">
      <div className="m-auto w-full max-w-sm rounded-2xl border border-white/10 bg-gradient-to-b from-[#252b38] to-[#151922] p-6 text-center shadow-2xl">
        <h1 className="text-2xl font-extrabold tracking-tight">
          <span className="text-red-500">planning</span>
          <span className="text-white">poker</span>
        </h1>
        <p className="mt-6 text-sm text-white/60">
          Enter your team&rsquo;s name and the code they shared with you.
        </p>
        <form onSubmit={join} className="mt-4 flex flex-col gap-3">
          <input
            autoFocus
            aria-label="Team"
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
            placeholder="team"
            autoCapitalize="none"
            autoCorrect="off"
            className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2.5 text-center outline-none focus:border-gold"
          />
          <input
            aria-label="Team code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="team code"
            autoCapitalize="none"
            autoCorrect="off"
            className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2.5 text-center tracking-wider outline-none focus:border-gold"
          />
          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
          <button
            type="submit"
            disabled={busy || !brandId.trim() || !code.trim()}
            className="w-full rounded-lg bg-gold py-3 font-extrabold text-black transition hover:brightness-110 active:scale-95 disabled:opacity-40"
          >
            {busy ? "Joining…" : "Join table"}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-white/45 underline transition hover:text-white"
          >
            use email instead
          </button>
        </form>
      </div>
    </main>
  );
}

/** Signed in, but the email isn't on any brand's invite list. */
export function NotInvited({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  return (
    <main className="flex h-[100dvh] overflow-y-auto px-4 py-6 text-center">
      <div className="m-auto w-full max-w-sm rounded-2xl border border-white/10 bg-gradient-to-b from-[#252b38] to-[#151922] p-6 shadow-2xl">
        <h2 className="text-lg font-extrabold">No table yet</h2>
        <p className="mt-2 text-sm text-white/60">
          <span className="text-white">{email}</span> isn&rsquo;t on a team&rsquo;s invite list. Ask
          your admin to add you, then sign in again.
        </p>
        <button
          onClick={onSignOut}
          className="mt-5 rounded-lg bg-black/40 px-4 py-2 text-sm font-semibold text-white/80 transition hover:bg-black/60"
        >
          Sign out
        </button>
      </div>
    </main>
  );
}
