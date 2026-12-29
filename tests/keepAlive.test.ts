import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { dynamic, GET } from "@/app/api/keep-alive/route";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "key";
console.error = () => {};

test("the keep-alive runs a read-only query, and a failed one is reported as failed", async (t) => {
  let answer: () => Promise<Response> = async () => Response.json(true);
  const { mock } = t.mock.method(globalThis, "fetch", () => answer());

  assert.equal((await GET()).status, 200);
  const [url, init] = mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(url, "https://db.test/rest/v1/rpc/keep_alive");
  assert.equal(init.method ?? "GET", "GET"); // PostgREST: GET = read-only transaction
  assert.deepEqual(init.headers, { apikey: "key" });

  answer = async () => new Response("no such function", { status: 404 });
  assert.equal((await GET()).status, 502);
  answer = async () => { throw new Error("offline"); };
  assert.equal((await GET()).status, 502);
});

test("the schedule points at a route that exists and is never cached", () => {
  const { schedules } = JSON.parse(readFileSync("vercel.json", "utf8"));
  const { path, requestMethod } = schedules["keep-alive"];
  assert.ok(existsSync(`src/app${path}/route.ts`));
  assert.equal(requestMethod, "GET"); // Vercel sends POST unless told otherwise
  assert.equal(dynamic, "force-dynamic");
});
