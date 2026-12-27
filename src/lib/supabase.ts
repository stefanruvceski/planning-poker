import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!url || !key) {
  throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY - see .env.local");
}

/**
 * Postgres + Realtime + login. The room state lives in the database (see
 * supabase/migrations), the single source of truth every client reconciles
 * against; Realtime just streams row changes so the table stays live. The
 * publishable key is meant to live in the browser: RLS decides what a signed-in
 * user can reach, and keeps a vote unreadable until the round is revealed.
 *
 * Cached on globalThis so there is exactly ONE client - and therefore one
 * WebSocket - for the whole app. Without this, dev Fast Refresh re-evaluates
 * this module and spins up a second client/socket on every hot reload.
 */
const globalForSupabase = globalThis as unknown as { __ppSupabase?: SupabaseClient };

export const supabase =
  globalForSupabase.__ppSupabase ??
  (globalForSupabase.__ppSupabase = createClient(url, key, {
    // Keep the session so a refresh stays signed in, refresh the token in the
    // background, and pick up the magic-link session from the URL.
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    // The socket's keep-alive runs in a worker, so a background tab - whose own
    // timers the browser slows to one a minute - doesn't lose the connection.
    realtime: { worker: true },
  }));

/** The current access token, kept at hand for a request made while the page is
 *  closing, when there is no time left to ask for it. */
let accessToken: string | null = null;
if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((_event, session) => {
    accessToken = session?.access_token ?? null;
  });
}

/**
 * The network is back: let the next request renew an expired login right away.
 * After a failed refresh auth-js sends everything unauthenticated for a minute
 * before it tries again, which would keep somebody who just opened their laptop
 * out of the table for that minute. There is no public switch for it.
 */
export function retryLogin(): void {
  (supabase.auth as unknown as { lastRefreshFailure: unknown }).lastRefreshFailure = null;
}

/** Fire an RPC that outlives the page (closing a tab). Best effort. */
export function rpcOnExit(fn: string, args: Record<string, unknown>): void {
  if (!accessToken) return;
  try {
    void fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      keepalive: true,
      headers: { apikey: key!, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    }).catch(() => {});
  } catch {
    // The seat is freed by the sweep instead.
  }
}

export class RequestError extends Error {
  constructor(
    label: string,
    message: string,
    readonly code?: string
  ) {
    super(`${label}: ${message}`);
  }
}

const TIMEOUT_MS = 8000;

type Query = PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> & {
  abortSignal?: (signal: AbortSignal) => unknown;
};

/**
 * Run a query and get its data, or throw. A request that neither answers nor
 * fails (a laptop between two networks) is given up on after a few seconds, so
 * whoever called it can try again instead of waiting forever. Given up means
 * cancelled: a vote we stopped waiting for must not land after the next one.
 */
export async function request<T>(label: string, query: Query, timeoutMs = TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  query.abortSignal?.(controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RequestError(label, "timed out"));
      controller.abort();
    }, timeoutMs);
  });
  try {
    const { data, error } = await Promise.race([query, timeout]);
    if (error) throw new RequestError(label, error.message, error.code);
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}
