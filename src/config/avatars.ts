import { createAvatar } from "@dicebear/core";
// The one style, straight from its own package: importing it through
// @dicebear/collection drags in all thirty and doubles the size of the app.
import * as bottts from "@dicebear/bottts";

/**
 * Silly robots: fun, colorful, and neutral - nothing that could read as
 * a person being sick, or as any real-world group. Generated locally as SVG, no
 * API calls. To change the style, install another @dicebear package.
 */
const cache = new Map<string, string>();

export function avatarUrl(seed: string): string {
  const hit = cache.get(seed);
  if (hit) return hit;

  const svg = createAvatar(bottts, {
    seed,
    radius: 50,
    backgroundColor: ["7dd3fc", "c4b5fd", "fda4af", "fcd34d", "86efac", "f9a8d4"],
  }).toString();

  const url = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  cache.set(seed, url);
  return url;
}
