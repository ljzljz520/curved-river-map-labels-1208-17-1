/**
 * Bulk positioning kernel.
 *
 * Computes the native-query essentials for one label into flat typed arrays:
 * per-glyph station interval, arc interval, anchor, rotation, baseline
 * deviation and the list of segments the glyph's advance actually covers.
 * Uses a single cumulative-length table per river plus a monotone cursor, so
 * the cost per glyph is independent of the river's segment count.
 *
 * This is the production fast path used by the map worker and the performance
 * harness. `layoutAtSize` (the object-oriented path used by the interactive
 * desk) is checked against it in tests/kernel.test.ts.
 */
import type { GlyphSet } from './glyph-set.ts';
import type { RiverLine } from './polyline.ts';
import { readingSign } from './reading.ts';
import type { LabelSpec } from './placement.ts';

export interface GlyphPositionBuffer {
  count: number;
  /** World-space anchor per glyph, interleaved [x,y]. */
  anchors: Float64Array;
  stationFrom: Float64Array;
  stationTo: Float64Array;
  /** Stored-order (geometric) arc positions. */
  arcFrom: Float64Array;
  arcTo: Float64Array;
  rotationRad: Float64Array;
  baselineDeviationPx: Float64Array;
  /** Upright (printable) flag per glyph, 1/0. */
  upright: Uint8Array;
  /** Flat segment indices covered, plus CSR offsets. */
  spanSegment: Int32Array;
  spanOffset: Int32Array;
  startStation: number;
  endStation: number;
  sign: 1 | -1;
  sizePx: number;
}

function makeBuffers(capacity: number): GlyphPositionBuffer {
  return {
    count: 0,
    anchors: new Float64Array(capacity * 2),
    stationFrom: new Float64Array(capacity),
    stationTo: new Float64Array(capacity),
    arcFrom: new Float64Array(capacity),
    arcTo: new Float64Array(capacity),
    rotationRad: new Float64Array(capacity),
    baselineDeviationPx: new Float64Array(capacity),
    upright: new Uint8Array(capacity),
    spanSegment: new Int32Array(capacity * 4),
    spanOffset: new Int32Array(capacity + 1),
    startStation: 0,
    endStation: 0,
    sign: 1,
    sizePx: 0,
  };
}

/**
 * Position one label. `reuse` lets callers avoid reallocating buffers; it is
 * grown as needed and may be returned with a larger capacity than count.
 */
export function positionLabel(
  line: RiverLine,
  spec: LabelSpec,
  glyphs: GlyphSet,
  reuse?: GlyphPositionBuffer,
): GlyphPositionBuffer | null {
  const chars = Array.from(spec.text);
  const n = chars.length;
  if (n === 0) return null;
  const advances = chars.map((ch) => glyphs.get(ch).advance * spec.sizePx);
  let total = 0;
  for (const a of advances) total += a;
  const L = line.length;
  if (total > L + 1e-9) return null;

  let start = spec.startStation;
  if (!Number.isFinite(start)) start = 0;
  start = Math.max(0, Math.min(L - total, start));
  const sign = readingSign(line);
  const lat = spec.lateralPx;

  let out = reuse ?? makeBuffers(n);
  if (out.anchors.length < n * 2) out = makeBuffers(n);
  out.count = n;
  out.startStation = start;
  out.endStation = start + total;
  out.sign = sign;
  out.sizePx = spec.sizePx;

  const cum = line.cum;
  const segLen = line.segLen;
  const pts = line.points;
  const segCount = line.segmentCount;
  let spanWrite = 0;
  let advanceBefore = 0;

  for (let g = 0; g < n; g++) {
    const stationFrom = start + advanceBefore;
    const stationTo = stationFrom + advances[g];
    advanceBefore += advances[g];
    const center = (stationFrom + stationTo) / 2;
    const geomCenter = sign > 0 ? center : L - center;

    // Locate the centre exactly like RiverLine.sampleAt: binary search over the
    // cumulative table, then skip zero-length segments. This keeps the kernel
    // bit-compatible with the object layout path on duplicate vertices.
    let i = upperBound(cum, Math.min(L, Math.max(0, geomCenter))) - 1;
    if (i < 0) i = 0;
    if (i > segCount - 1) i = segCount - 1;
    while (i < segCount - 1 && segLen[i] <= 1e-12) i++;
    while (i > 0 && segLen[i] <= 1e-12) i--;
    const seg = segLen[i];
    let t = seg > 1e-12 ? (geomCenter - cum[i]) / seg : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = pts[2 * i + 2] - pts[2 * i];
    const dy = pts[2 * i + 3] - pts[2 * i + 1];
    const inv = seg > 1e-12 ? 1 / seg : 0;
    let tx = dx * inv;
    let ty = dy * inv;

    const px = pts[2 * i] + dx * t;
    const py = pts[2 * i + 1] + dy * t;
    if (sign < 0) {
      tx = -tx;
      ty = -ty;
    }
    const ax = px - ty * lat;
    const ay = py + tx * lat;

    // Baseline chord deviation: offset start/end midpoints vs the anchor.
    const gFrom = sign > 0 ? stationFrom : L - stationFrom;
    const gTo = sign > 0 ? stationTo : L - stationTo;
    const bStart = sampleAtGeometric(line, gFrom, sign, lat);
    const bEnd = sampleAtGeometric(line, gTo, sign, lat);
    const mx = (bStart.x + bEnd.x) / 2;
    const my = (bStart.y + bEnd.y) / 2;

    out.anchors[2 * g] = ax;
    out.anchors[2 * g + 1] = ay;
    out.stationFrom[g] = stationFrom;
    out.stationTo[g] = stationTo;
    out.arcFrom[g] = gFrom;
    out.arcTo[g] = gTo;
    out.rotationRad[g] = Math.atan2(ty, tx);
    out.baselineDeviationPx[g] = Math.hypot(ax - mx, ay - my);
    out.upright[g] = tx > 1e-9 || (Math.abs(tx) <= 1e-9 && ty > 0) ? 1 : 0;

    // Covered segments: overlap of [min,max] arc with (segFrom, segTo).
    const lo = Math.min(gFrom, gTo);
    const hi = Math.max(gFrom, gTo);
    out.spanOffset[g] = spanWrite;
    let k = i;
    while (k > 0 && cum[k] > lo) k--;
    for (; k < segCount; k++) {
      if (cum[k] >= hi) break;
      if (cum[k + 1] <= lo) continue;
      if (segLen[k] <= 1e-12) continue;
      if (spanWrite >= out.spanSegment.length) {
        const grown = new Int32Array(out.spanSegment.length * 2);
        grown.set(out.spanSegment);
        out.spanSegment = grown;
      }
      out.spanSegment[spanWrite++] = k;
    }
  }
  out.spanOffset[n] = spanWrite;
  return out;
}

function upperBound(arr: Float64Array, value: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sampleAtGeometric(
  line: RiverLine,
  s: number,
  sign: 1 | -1,
  lat: number,
): { x: number; y: number } {
  // Reuse the general sampler only for the two baseline endpoints per glyph.
  const p = line.sampleAt(Math.min(line.length, Math.max(0, s)));
  const tx = sign > 0 ? p.tx : -p.tx;
  const ty = sign > 0 ? p.ty : -p.ty;
  return { x: p.x - ty * lat, y: p.y + tx * lat };
}
