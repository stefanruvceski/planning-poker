/**
 * A room id is brand-qualified, so two brands can both have a "platform" table
 * without colliding: `<brandId>__<slug>` (e.g. `tma__identity-payments`). The
 * URL is /room/<that>. Which teams a brand lists lives in the `brands` table.
 */
const ROOM_SEP = "__";

export function makeRoomId(brandId: string, slug: string): string {
  return `${brandId}${ROOM_SEP}${slug}`;
}

export function parseRoomId(id: string): { brandId: string; slug: string } {
  const i = id.indexOf(ROOM_SEP);
  if (i < 0) return { brandId: "", slug: id };
  return { brandId: id.slice(0, i), slug: id.slice(i + ROOM_SEP.length) };
}

/** Letters that don't come apart into a base letter plus an accent. */
const LETTERS: Record<string, string> = {
  đ: "dj", ł: "l", ø: "o", ß: "ss", æ: "ae", œ: "oe",
  а: "a", б: "b", в: "v", г: "g", д: "d", ђ: "dj", е: "e", ж: "z", з: "z", и: "i",
  ј: "j", к: "k", л: "l", љ: "lj", м: "m", н: "n", њ: "nj", о: "o", п: "p", р: "r",
  с: "s", т: "t", ћ: "c", у: "u", ф: "f", х: "h", ц: "c", ч: "c", џ: "dz", ш: "s",
};

/**
 * URL-safe slug from a free-text team or room name. "Plaćanja" and "Плаћања" are
 * both `placanja`. A name in a script we can't spell out still gets a slug of
 * its own rather than sharing an empty one with every other such name.
 */
export function slugifyRoom(name: string): string {
  const slug = [...name.trim().toLowerCase()]
    .map((c) => LETTERS[c] ?? c)
    .join("")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug || !/[\p{L}\p{N}]/u.test(name)) return slug;
  let hash = 0;
  for (const c of name.trim().toLowerCase()) hash = (hash * 31 + c.codePointAt(0)!) >>> 0;
  return `table-${hash.toString(36)}`;
}

/**
 * The one true id behind whatever was typed or pasted: `Sandbox`, `Ruvceski__Sandbox`
 * and `ruvceski__sandbox%20` are the same table, not three with the same label.
 * A link without a brand means a table of the reader's own.
 */
export function canonicalRoomId(raw: string, myBrandId: string): string {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // A stray % - use it as it is.
  }
  const { brandId, slug } = parseRoomId(id.trim());
  return makeRoomId(brandId.toLowerCase() || myBrandId, slugifyRoom(slug) || "default");
}

/**
 * Readable label for a room id: the slug (brand prefix stripped) turned back
 * into words. Works for team tables and one-off rooms alike.
 */
export function roomLabel(id: string): string {
  const { slug } = parseRoomId(id);
  const words = slug
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.length ? words.join(" ") : "Table";
}
