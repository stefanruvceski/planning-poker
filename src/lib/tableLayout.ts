/**
 * Where everything sits on the table, in pixels, for a given size and number of
 * people. Pure geometry, so "nobody overlaps with ten players on a laptop" is a
 * test and not a hope.
 */
export interface Point {
  x: number;
  y: number;
}

export interface TableLayout {
  /** Drives the CSS sizes: roomy (desktop), snug (phone), tight (landscape phone). */
  size: "roomy" | "snug" | "tight";
  /** Centres of the seats and of the cards in front of them. "Me" comes first,
   *  at the bottom, and the rest follow clockwise. */
  seats: Point[];
  cards: Point[];
  /** The wooden rail; the felt fills it. */
  rail: { left: number; top: number; width: number; height: number; borderRadius: number };
  /** Width left between the cards for the story and the numbers. */
  centreWidth: number;
}

/** Box sizes per tier, in step with .table-roomy / -snug / -tight in globals.css. */
export const SIZES = {
  roomy: { seatW: 112, seatH: 104, cardW: 50, cardH: 68, gap: 6 },
  snug: { seatW: 66, seatH: 84, cardW: 36, cardH: 50, gap: 4 },
  tight: { seatW: 72, seatH: 56, cardW: 28, cardH: 38, gap: 2 },
} as const;

/** A table wider than this looks like a bowling lane. */
const MAX_ASPECT = 2.35;

/**
 * Point at a fraction (0..1) of the way around a rounded rectangle centred on
 * 0,0, measured along its edge from the bottom middle, clockwise. Going by
 * distance rather than by angle is what keeps neighbours evenly spaced.
 */
function around(halfW: number, halfH: number, radius: number, fraction: number): Point {
  const r = Math.min(radius, halfW, halfH);
  const flat = halfW - r;
  const side = halfH - r;
  const arc = (Math.PI / 2) * r;
  let d = fraction * (4 * flat + 4 * side + 4 * arc);

  const corner = (cx: number, cy: number, from: number): Point => {
    const a = from + (r === 0 ? 0 : d / r);
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  };
  if (d <= flat) return { x: -d, y: halfH };
  if ((d -= flat) <= arc) return corner(-flat, side, Math.PI / 2);
  if ((d -= arc) <= 2 * side) return { x: -halfW, y: side - d };
  if ((d -= 2 * side) <= arc) return corner(-flat, -side, Math.PI);
  if ((d -= arc) <= 2 * flat) return { x: -flat + d, y: -halfH };
  if ((d -= 2 * flat) <= arc) return corner(flat, -side, -Math.PI / 2);
  if ((d -= arc) <= 2 * side) return { x: halfW, y: -side + d };
  if ((d -= 2 * side) <= arc) return corner(flat, side, 0);
  return { x: flat - (d - arc), y: halfH };
}

export function layoutTable(width: number, height: number, count: number): TableLayout {
  const size = height < 340 ? "tight" : width < 640 ? "snug" : "roomy";
  const { seatW, seatH, cardW, cardH, gap } = SIZES[size];
  const w = Math.min(width, height * MAX_ASPECT);
  const at = (p: Point): Point => ({ x: width / 2 + p.x, y: height / 2 + p.y });

  // Seats ride the edge of the box, cards a lane just inside them.
  const seatHalfW = Math.max(0, (w - seatW) / 2);
  const seatHalfH = Math.max(0, (height - seatH) / 2);
  const laneHalfW = Math.max(cardW, seatHalfW - (seatW + cardW) / 2 - gap);
  const laneHalfH = Math.max(cardH / 2, seatHalfH - (seatH + cardH) / 2 - gap);
  const round = Math.min(seatHalfW, seatHalfH) * 0.6;
  const laneRound = Math.min(laneHalfW, laneHalfH) * 0.8;

  const steps = Array.from({ length: count }, (_, i) => i / count);
  // The rail runs under the avatars: just inside the middle of each seat.
  const railHalfW = Math.max(0, seatHalfW - seatW * 0.08);
  const railHalfH = Math.max(0, seatHalfH - seatH * 0.12);

  return {
    size,
    seats: steps.map((s) => at(around(seatHalfW, seatHalfH, round, s))),
    cards: steps.map((s) => at(around(laneHalfW, laneHalfH, laneRound, s))),
    rail: {
      left: width / 2 - railHalfW,
      top: height / 2 - railHalfH,
      width: 2 * railHalfW,
      height: 2 * railHalfH,
      borderRadius: Math.min(railHalfW, railHalfH) * 0.85,
    },
    centreWidth: Math.max(150, 2 * laneHalfW - cardW - 3 * gap),
  };
}
