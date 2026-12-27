/**
 * Browser storage that never throws: private mode, a full quota or a corrupt
 * entry costs a remembered preference, not the table.
 */
type Area = "local" | "session";

const area = (which: Area): Storage | null => {
  try {
    return which === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
};

export function readJson<T>(which: Area, key: string): T | null {
  try {
    const raw = area(which)?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Store a value, or remove the key when it is null. */
export function writeJson(which: Area, key: string, value: unknown): void {
  try {
    if (value === null || value === undefined) area(which)?.removeItem(key);
    else area(which)?.setItem(key, JSON.stringify(value));
  } catch {
    // Nothing to do - see above.
  }
}

/** Drop everything this app keeps for the current tab (on sign-out). */
export function clearSession(prefix: string): void {
  try {
    const s = area("session");
    if (!s) return;
    for (const key of Object.keys(s)) if (key.startsWith(prefix)) s.removeItem(key);
  } catch {
    // Same.
  }
}
