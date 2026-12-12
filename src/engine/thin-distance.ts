/**
 * Independent collision baseline built from real glyph outlines.
 *
 * The engine resolves collisions with glyph boxes (fast, conservative). To
 * verify it, we flatten each glyph to thin contours with the reference
 * implementation and measure the true minimum outline-to-outline distance for
 * every pair of printed labels. Any pair the engine accepted as non-overlapping
 * must have a positive thin-contour distance.
 */
import type { Pt, RawGlyphAsset } from '../reference/reference.ts';
import { glyphContours } from '../reference/reference.ts';
import type { LabelPlacement } from './placement.ts';

export interface ThinDistanceReport {
  labelA: string;
  labelB: string;
  /** Minimum distance between sampled contours of the two labels, px. */
  distance: number;
  /** Distance between the closest pair of anchor points, for reference. */
  anchorDistance: number;
}

/**
 * Compute thin-outline distances for all visible label pairs. Only pairs whose
 * anchor distance is below `candidateRadius` are measured (outline sets are
 * large); the report is sorted by increasing distance.
 */
export function thinOutlineDistances(
  asset: RawGlyphAsset,
  labels: LabelPlacement[],
  candidateRadius = 240,
): ThinDistanceReport[] {
  const visible = labels.filter((l) => l.visible);
  const contourCache = new Map<string, Pt[][]>();
  const contoursFor = (l: LabelPlacement, index: number): Pt[][] => {
    const key = `${l.labelId}#${index}`;
    let c = contourCache.get(key);
    if (!c) {
      const g = l.glyphs[index];
      c = glyphContours(asset, g.char, g.anchor, g.sizePx, g.rotationRad, g.sizePx * asset.glyphs[g.char].advance);
      contourCache.set(key, c);
    }
    return c;
  };

  const reports: ThinDistanceReport[] = [];
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const a = visible[i];
      const b = visible[j];
      const anchorDistance = Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y);
      if (anchorDistance > candidateRadius + 200) continue;
      let best = Infinity;
      for (let ga = 0; ga < a.glyphs.length; ga++) {
        const ca = contoursFor(a, ga);
        for (const p of ca.flat()) {
          for (let gb = 0; gb < b.glyphs.length; gb++) {
            for (const cb of contoursFor(b, gb)) {
              const d = minDistanceToPolyline(p, cb);
              if (d < best) best = d;
            }
          }
        }
      }
      reports.push({ labelA: a.labelId, labelB: b.labelId, distance: best, anchorDistance });
    }
  }
  reports.sort((x, y) => x.distance - y.distance);
  return reports;
}

export function minDistanceToPolyline(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best) best = d;
  }
  return best;
}

/** Segment–segment shortest distance via endpoint and crossing tests. */
export function segmentDistance(a0: Pt, a1: Pt, b0: Pt, b1: Pt): number {
  if (segmentsIntersect(a0, a1, b0, b1)) return 0;
  return Math.min(
    minDistanceToPolyline(a0, [b0, b1]),
    minDistanceToPolyline(a1, [b0, b1]),
    minDistanceToPolyline(b0, [a0, a1]),
    minDistanceToPolyline(b1, [a0, a1]),
  );
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function segmentsIntersect(a0: Pt, a1: Pt, b0: Pt, b1: Pt): boolean {
  const d1 = cross(a1.x - a0.x, a1.y - a0.y, b0.x - a0.x, b0.y - a0.y);
  const d2 = cross(a1.x - a0.x, a1.y - a0.y, b1.x - a0.x, b1.y - a0.y);
  const d3 = cross(b1.x - b0.x, b1.y - b0.y, a0.x - b0.x, a0.y - b0.y);
  const d4 = cross(b1.x - b0.x, b1.y - b0.y, a1.x - b0.x, a1.y - b0.y);
  return d1 * d2 < 0 && d3 * d4 < 0;
}
