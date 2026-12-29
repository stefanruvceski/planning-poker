/**
 * Keeps the free Supabase project awake. Supabase pauses one that sees too few
 * database queries for a week, which used to take the table down right when a
 * quiet week ended in a meeting. vercel.json calls this four times a day.
 *
 * It must be a query Postgres really runs: a health check, or a request the API
 * turns down by itself, never reaches the database. GET makes PostgREST run
 * keep_alive() in a read-only transaction, so this can't change anything.
 *
 * Open to anyone on purpose. It takes no input and says nothing about the data,
 * and whoever has the publishable key could make the same call directly.
 */

// Never answered from a cache or at build time - that would query nothing.
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/keep_alive`, {
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return Response.json({ ok: true });
  } catch (e) {
    // An error status, so that a run that did nothing shows up as failed in Vercel.
    console.error("keep-alive:", e);
    return Response.json({ ok: false }, { status: 502 });
  }
}
