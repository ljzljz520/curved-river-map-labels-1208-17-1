/**
 * Reading-direction contract.
 *
 * A river's insertion order must be freely reversible without moving any
 * label. Every station is therefore measured from a geometric reading start
 * that ignores insertion order:
 *
 *   - horizontal rivers read left to right (smaller x first),
 *   - near-vertical rivers read top to bottom (smaller y first).
 *
 * `readingSign` says whether that reading direction coincides with the stored
 * vertex order. Reversing the vertices flips the sign but leaves the physical
 * start, stations and anchors unchanged, which is what makes one-click
 * reversal lossless.
 *
 * Glyphs are never printed mirrored or upside down. A glyph is printable only
 * when its tangent keeps a non-negative horizontal component; the exact
 * vertical (rotation = +90 degrees) case is accepted only when the tangent
 * points downward (top-to-bottom vertical reading).
 */
import type { RiverLine } from './polyline.ts';

const EPS = 1e-9;

/** +1 when reading runs from stored start to stored end, -1 otherwise. */
export function readingSign(line: RiverLine): 1 | -1 {
  const dx = line.end.x - line.start.x;
  if (Math.abs(dx) > EPS) return dx > 0 ? 1 : -1;
  const dy = line.end.y - line.start.y;
  if (Math.abs(dy) > EPS) return dy > 0 ? 1 : -1;
  return 1;
}

/** Physical reading start in world coordinates (leftmost / topmost end). */
export function readingStart(line: RiverLine): { x: number; y: number } {
  return readingSign(line) > 0 ? line.start : line.end;
}

export function readingEnd(line: RiverLine): { x: number; y: number } {
  return readingSign(line) > 0 ? line.end : line.start;
}

/** Reading-direction station of a geometric arc position. */
export function stationOf(line: RiverLine, geometricS: number): number {
  return readingSign(line) > 0 ? geometricS : line.length - geometricS;
}

export function geometricOf(line: RiverLine, station: number): number {
  return readingSign(line) > 0 ? station : line.length - station;
}

/** Right-hand normal of the reading direction (y-down screen space). */
export function readingNormal(tx: number, ty: number): { x: number; y: number } {
  return { x: -ty, y: tx };
}

/**
 * Printable orientation test. Rotation is measured in (-90, 90] degrees.
 * A tangent pointing straight up (ty < 0 with tx ~ 0) would print
 * bottom-to-top, which is rejected.
 */
export function isPrintableGlyph(tx: number, ty: number): boolean {
  if (tx > EPS) return true;
  if (tx < -EPS) return false;
  return ty > 0;
}
