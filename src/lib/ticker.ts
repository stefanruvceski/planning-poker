/**
 * setTimeout that keeps time in a background tab.
 *
 * Browsers slow the timers of a hidden page to about one a minute, which is how
 * a player who switched to Jira used to go quiet and lose their seat. Timers in
 * a worker are not slowed, so ours live there; the page only gets the wake-up.
 * Falls back to a plain setTimeout where workers are unavailable.
 */
const SOURCE = `const t = {};
onmessage = ({ data: [id, ms] }) => {
  clearTimeout(t[id]);
  delete t[id];
  if (ms !== null) t[id] = setTimeout(() => { delete t[id]; postMessage(id); }, ms);
};`;

interface Pending {
  fn: () => void;
  due: number;
  fallback?: ReturnType<typeof setTimeout>;
}

const pending = new Map<number, Pending>();
let worker: Worker | null | undefined;
let nextId = 1;

const fire = (id: number) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  p.fn();
};

const plain = (id: number, p: Pending) => {
  p.fallback = setTimeout(() => fire(id), Math.max(0, p.due - Date.now()));
};

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  worker = null;
  try {
    if (typeof Worker === "undefined" || typeof URL.createObjectURL !== "function") return null;
    const w = new Worker(URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" })));
    w.onmessage = (e: MessageEvent<number>) => fire(e.data);
    w.onerror = () => {
      // Blocked or crashed: move whatever is still waiting onto plain timers.
      worker = null;
      pending.forEach((p, id) => p.fallback === undefined && plain(id, p));
    };
    worker = w;
  } catch {
    // e.g. a strict content policy - plain timers it is.
  }
  return worker;
}

/** Run `fn` once after `ms`. Returns a cancel function. */
export function delay(fn: () => void, ms: number): () => void {
  const id = nextId++;
  const p: Pending = { fn, due: Date.now() + ms };
  pending.set(id, p);
  const w = getWorker();
  if (w) w.postMessage([id, ms]);
  else plain(id, p);
  return () => {
    if (!pending.delete(id)) return;
    if (p.fallback !== undefined) clearTimeout(p.fallback);
    else worker?.postMessage([id, null]);
  };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => void delay(resolve, ms));
