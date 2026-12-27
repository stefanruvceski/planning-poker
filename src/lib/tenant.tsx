"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { BrandCodeScreen, LoginScreen, NotInvited, Splash } from "@/components/LoginScreens";
import { randomSeed } from "@/config/seed";
import { clearSession, readJson, writeJson } from "./storage";
import { request, retryLogin, supabase } from "./supabase";

/** A tenant: one company's brand, straight from the `brands` table. */
export interface Brand {
  id: string;
  name: string;
  logo_url: string | null;
  teams: string[];
}

/** The signed-in user's display prefs. The brand is resolved separately, live. */
export interface Profile {
  display_name: string | null;
  avatar_seed: string | null;
}

interface TenantValue {
  userId: string;
  brand: Brand;
  profile: Profile;
  /** Update my display name / avatar (persists to the profiles table). */
  updateProfile: (patch: Partial<Profile>) => void;
  signOut: () => Promise<void>;
}

const Ctx = createContext<TenantValue | null>(null);

/** Read the resolved tenant inside anything the provider wraps. */
export function useTenant(): TenantValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTenant must be used inside <TenantProvider>");
  return ctx;
}

type Phase =
  | { step: "loading" }
  | { step: "signedOut" }
  | { step: "notInvited"; email: string }
  | { step: "needCode" }
  | { step: "ready"; userId: string; brand: Brand; profile: Profile };

/** The last tenant seen on this device, so a refresh is back at the table at
 *  once instead of after three requests. Only a picture for the UI: what anyone
 *  can actually read or write is decided by the database on every request. */
const TENANT_KEY = "pp:tenant";
/** Where a magic link should lead back to; the link itself only knows "/". */
const RETURN_KEY = "pp:returnTo";
const RETURN_FOR_MS = 60 * 60 * 1000;

type Ready = Extract<Phase, { step: "ready" }>;

/** Look up who this account belongs to. Throws when the answer isn't known -
 *  only an actual "no" from the database returns a phase without a brand. */
async function resolveTenant(session: Session): Promise<Phase> {
  const guest = !!session.user.is_anonymous;
  const email = session.user.email ?? "";
  const brandId =
    (await request<string | null>(
      "bootstrap_profile",
      // A guest has no email to take a name from; the join form asks for one.
      supabase.rpc("bootstrap_profile", { p_display_name: email.split("@")[0], p_avatar_seed: randomSeed() })
    )) ??
    // Before migration 0005 the call above didn't know about guests.
    (guest ? await request<string | null>("current_brand", supabase.rpc("current_brand")) : null);
  // An anonymous session has no invite to fall back on, so it needs the code.
  const no: Phase = guest ? { step: "needCode" } : { step: "notInvited", email };
  if (!brandId) return no;

  const [brand, profile] = await Promise.all([
    request<Brand | null>(
      "brand",
      supabase.from("brands").select("id, name, logo_url, teams").eq("id", brandId).maybeSingle()
    ),
    request<Profile | null>(
      "profile",
      supabase.from("profiles").select("display_name, avatar_seed").eq("user_id", session.user.id).maybeSingle()
    ),
  ]);
  if (!brand) return no;
  return {
    step: "ready",
    userId: session.user.id,
    brand,
    profile: profile ?? { display_name: null, avatar_seed: null },
  };
}

/**
 * Gates the whole app behind a login and resolves the caller's brand. Renders
 * the login screen, a "not invited" notice, or - once a brand is known - its
 * children with the tenant in context. The brand comes from the account (its
 * invite or team code), never from the URL.
 *
 * Once somebody is in, they stay in: a failed request is retried quietly and
 * never mistaken for "not invited". Signing out, or the database saying no, are
 * the only ways back to the login screen.
 */
export function TenantProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ step: "loading" });
  const [trouble, setTrouble] = useState(false);
  const [guest, setGuest] = useState(false);
  // Bumped to look the brand up again without a fresh sign-in - e.g. right after
  // a guest used a team code.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Pick up where this device left off, before the network has its say.
  useEffect(() => {
    const known = readJson<Ready>("local", TENANT_KEY);
    if (known?.userId && known.brand?.id && known.profile) setPhase({ ...known, step: "ready" });
  }, []);

  // Track the auth session (and the magic-link one detected on the URL).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const check = async (tries: number) => {
      if (tries) retryLogin();
      const { data, error } = await supabase.auth.getSession();
      if (!active) return;
      if (data.session) setSession(data.session);
      // "Couldn't refresh right now" is not "signed out".
      else if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
        setTrouble(true);
        timer = setTimeout(() => void check(tries + 1), Math.min(1000 * 2 ** tries, 10_000));
      } else setSession(null);
    };
    void check(0);
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (s) setSession(s);
      else if (event === "SIGNED_OUT") setSession(null);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      sub.subscription.unsubscribe();
    };
  }, []);

  // Look the tenant up once per account - not per session object, which auth-js
  // replaces on every token refresh and every return to the tab.
  const userId = session?.user.id;
  useEffect(() => {
    if (session === undefined) return; // still checking
    if (session === null) {
      writeJson("local", TENANT_KEY, null);
      setPhase({ step: "signedOut" });
      return;
    }
    // Somebody else's cached tenant must not show for this account.
    setPhase((p) => (p.step === "ready" && p.userId !== session.user.id ? { step: "loading" } : p));

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (tries: number) => {
      try {
        const next = await resolveTenant(session);
        if (!active) return;
        setTrouble(false);
        setPhase(next);
        writeJson("local", TENANT_KEY, next.step === "ready" ? next : null);
      } catch (e) {
        if (!active) return;
        console.warn("[pp]", e instanceof Error ? e.message : e);
        setTrouble(true);
        timer = setTimeout(() => void look(tries + 1), Math.min(1000 * 2 ** tries, 15_000));
      }
    };
    void look(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // `session` is read, but only its user decides when to look again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, session === null, session === undefined, attempt]);

  const signOut = useCallback(async () => {
    setGuest(false);
    clearSession("pp:");
    // This device only: signing out here shouldn't drop me from my phone.
    await supabase.auth.signOut({ scope: "local" });
  }, []);

  const updateProfile = useCallback(
    (patch: Partial<Profile>) => {
      setPhase((p) => {
        if (p.step !== "ready") return p;
        const next = { ...p, profile: { ...p.profile, ...patch } };
        writeJson("local", TENANT_KEY, next);
        return next;
      });
      if (userId)
        request("save profile", supabase.from("profiles").update(patch).eq("user_id", userId)).catch((e) =>
          console.warn("[pp]", e.message)
        );
    },
    [userId]
  );

  const ready = phase.step === "ready" ? phase : null;
  const brandName = ready?.brand.name;
  const logo = ready?.brand.logo_url;

  // A magic link always lands on "/"; carry on to the table it was asked for.
  useEffect(() => {
    if (!brandName) return;
    const back = readJson<{ path: string; at: number }>("local", RETURN_KEY);
    if (!back) return;
    writeJson("local", RETURN_KEY, null);
    const fresh = Date.now() - back.at < RETURN_FOR_MS;
    if (fresh && back.path.startsWith("/room/") && window.location.pathname === "/") router.replace(back.path);
  }, [brandName, router]);

  // Reflect the tenant in the browser tab: the brand's logo as the favicon and
  // its name in the title. A brand with no logo keeps the default app icon.
  //
  // The tags in <head> belong to React, so they are only ever edited, never
  // removed or added: taking one out makes React fail on the next navigation, and
  // the address changes while the old page stays on screen. Each page brings its
  // own tags, hence the observer.
  useEffect(() => {
    if (!brandName) return;
    const title = `${brandName} · Planning Poker`;
    const prevTitle = document.title;
    const icons = new Map<HTMLLinkElement, { href: string; type: string }>();
    const apply = () => {
      if (document.title !== title) document.title = title;
      if (!logo) return;
      document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]').forEach((el) => {
        if (icons.has(el)) return;
        icons.set(el, { href: el.href, type: el.type });
        el.type = logo.startsWith("data:image/svg") ? "image/svg+xml" : "image/png";
        el.href = logo;
      });
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true });
    return () => {
      watch.disconnect();
      document.title = prevTitle;
      icons.forEach((was, el) => Object.assign(el, was));
    };
  }, [brandName, logo]);

  const value = useMemo<TenantValue | null>(
    () => ready && { userId: ready.userId, brand: ready.brand, profile: ready.profile, updateProfile, signOut },
    [ready, updateProfile, signOut]
  );

  if (value) return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
  if (phase.step === "loading") return <Splash trouble={trouble} onRetry={retry} />;
  if (phase.step === "needCode" || (phase.step === "signedOut" && guest))
    return (
      <BrandCodeScreen
        signedIn={!!session}
        onJoined={retry}
        onBack={() => (session ? void signOut() : setGuest(false))}
      />
    );
  if (phase.step === "notInvited") return <NotInvited email={phase.email} onSignOut={signOut} />;
  return (
    <LoginScreen
      onGuest={() => setGuest(true)}
      onLinkSent={() => writeJson("local", RETURN_KEY, { path: window.location.pathname, at: Date.now() })}
    />
  );
}
