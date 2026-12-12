/**
 * Arc-length parameterised polyline used for river labelling.
 *
 * Points are stored as an interleaved Float64Array [x0,y0,x1,y1,...] in the
 * order the user entered them. All public "station" values are measured along
 * the *canonical reading direction*, which is derived from the geometry (not
 * from the insertion order) so that reversing the input order is a lossless
 * operation for label placement.
 */

export interface PointSample {
  x: number;
  y: number;
  /** Unit tangent in reading direction (not necessarily insertion direction). */
  tx: number;
  ty: number;
  /** Geometric arc position measured from points[0]. */
  s: number;
  /** Index of the polyline segment containing the sample. */
  segment: number;
  /** Fraction along that segment, 0..1. */
  t: number;
}

export interface SegmentSpan {
  index: number;
  /** Geometric arc positions (from points[0]) clipped to the segment. */
  from: number;
  to: number;
  /** Fraction of the segment covered, 0..1 (from/to order matches arc). */
  t0: number;
  t1: number;
}

const EPS = 1e-12;

export class RiverLine {
  readonly id: string;
  readonly name: string;
  readonly points: Float64Array;
  /** cum[i] = arc length from point 0 to point i. Length = n points. */
  readonly cum: Float64Array;
  /** segLen[i] = length of segment i (between point i and i+1). */
  readonly segLen: Float64Array;
  readonly revision: number;

  constructor(id: string, name: string, points: ArrayLike<number>, revision = 0) {
    if (points.length < 4) throw new Error(`river ${id}: need at least 2 points`);
    if (points.length % 2 !== 0) throw new Error(`river ${id}: odd coordinate count`);
    this.id = id;
    this.name = name;
    this.points = points instanceof Float64Array ? points : Float64Array.from(points);
    this.revision = revision;
    const n = this.points.length / 2;
    this.cum = new Float64Array(n);
    this.segLen = new Float64Array(n - 1);
    let acc = 0;
    for (let i = 0; i < n - 1; i++) {
      const dx = this.points[2 * i + 2] - this.points[2 * i];
      const dy = this.points[2 * i + 3] - this.points[2 * i + 1];
      const len = Math.hypot(dx, dy);
      this.segLen[i] = len;
      acc += len;
      this.cum[i + 1] = acc;
    }
    if (!Number.isFinite(acc)) throw new Error(`river ${id}: non-finite coordinates`);
  }

  get pointCount(): number {
    return this.points.length / 2;
  }

  get segmentCount(): number {
    return this.segLen.length;
  }

  get length(): number {
    return this.cum[this.cum.length - 1];
  }

  get start(): { x: number; y: number } {
    return { x: this.points[0], y: this.points[1] };
  }

  get end(): { x: number; y: number } {
    return { x: this.points[this.points.length - 2], y: this.points[this.points.length - 1] };
  }

  /**
   * +1 when reading runs from points[0] to points[n-1], -1 when it runs the
   * other way. Depends only on geometry and the hint, so input reversal keeps
   * the physical reading start and the labels in place.
   */
  canonicalSign(hintX = 1, hintY = 0): 1 | -1 {
    let d = (this.end.x - this.start.x) * hintX + (this.end.y - this.start.y) * hintY;
    if (Math.abs(d) < 1e-9) {
      // Degenerate chord (loop or symmetric river): fall back to the
      // length-weighted tangent sum, which also negates under reversal.
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < this.segmentCount; i++) {
        const len = this.segLen[i];
        if (len === 0) continue;
        sx += ((this.points[2 * i + 2] - this.points[2 * i]) / len) * len;
        sy += ((this.points[2 * i + 3] - this.points[2 * i + 1]) / len) * len;
      }
      d = sx * hintX + sy * hintY;
      if (Math.abs(d) < 1e-9) d = 1;
    }
    return d >= 0 ? 1 : -1;
  }

  /** Convert a reading-direction station to geometric arc position. */
  toGeometric(station: number, sign: 1 | -1): number {
    return sign > 0 ? station : this.length - station;
  }

  /** Convert a geometric arc position to a reading-direction station. */
  toStation(s: number, sign: 1 | -1): number {
    return sign > 0 ? s : this.length - s;
  }

  /**
   * Sample the polyline at geometric arc position s. Binary search over the
   * cumulative-length table, O(log n). Tangent returned in geometric direction
   * (insertion direction), not yet oriented for reading.
   */
  sampleAt(s: number): PointSample {
    const L = this.length;
    const sc = Math.min(L, Math.max(0, s));
    let i = upperBound(this.cum, sc) - 1;
    if (i < 0) i = 0;
    if (i > this.segmentCount - 1) i = this.segmentCount - 1;
    // Skip zero-length segments (duplicate vertices) forward.
    while (i < this.segmentCount - 1 && this.segLen[i] <= EPS) i++;
    // If we landed on a trailing zero-length segment, walk back.
    while (i > 0 && this.segLen[i] <= EPS) i--;
    const segLen = this.segLen[i];
    const base = this.cum[i];
    let t = segLen > EPS ? (sc - base) / segLen : 0;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    const x0 = this.points[2 * i];
    const y0 = this.points[2 * i + 1];
    const x1 = this.points[2 * i + 2];
    const y1 = this.points[2 * i + 3];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const inv = segLen > EPS ? 1 / segLen : 0;
    return {
      x: x0 + dx * t,
      y: y0 + dy * t,
      tx: dx * inv,
      ty: dy * inv,
      s: sc,
      segment: i,
      t,
    };
  }

  /**
   * Sample at a reading-direction station, with the tangent oriented toward
   * the reading direction (+1/-1 supplied or derived from the hint).
   */
  sampleAtStation(station: number, sign: 1 | -1): PointSample {
    const p = this.sampleAt(this.toGeometric(station, sign));
    if (sign < 0) {
      p.tx = -p.tx;
      p.ty = -p.ty;
    }
    return p;
  }

  /**
   * Segment spans covered by the geometric interval [s0, s1]. Includes zero
   * length segments only if they are strictly inside the interval.
   */
  segmentSpans(s0: number, s1: number): SegmentSpan[] {
    let a = Math.max(0, Math.min(s0, s1));
    let b = Math.min(this.length, Math.max(s0, s1));
    if (b < a) [a, b] = [b, a];
    if (b - a <= EPS) {
      const smp = this.sampleAt(a);
      return [{ index: smp.segment, from: a, to: a, t0: smp.t, t1: smp.t }];
    }
    let i = upperBound(this.cum, a) - 1;
    if (i < 0) i = 0;
    if (i > this.segmentCount - 1) i = this.segmentCount - 1;
    const spans: SegmentSpan[] = [];
    // Start with the segment that contains a; zero-length segments get skipped.
    while (i < this.segmentCount && this.segLen[i] <= EPS) i++;
    for (; i < this.segmentCount; i++) {
      const segFrom = this.cum[i];
      const segTo = this.cum[i + 1];
      if (segTo <= a + EPS) continue;
      if (segFrom >= b - EPS) break;
      if (this.segLen[i] <= EPS) {
        if (segFrom > a && segFrom < b) {
          spans.push({ index: i, from: segFrom, to: segFrom, t0: 0, t1: 0 });
        }
        continue;
      }
      const f = Math.max(a, segFrom);
      const t = Math.min(b, segTo);
      spans.push({
        index: i,
        from: f,
        to: t,
        t0: (f - segFrom) / this.segLen[i],
        t1: (t - segFrom) / this.segLen[i],
      });
      if (segTo >= b - EPS) break;
    }
    if (spans.length === 0) {
      const smp = this.sampleAt(a);
      spans.push({ index: smp.segment, from: a, to: b, t0: smp.t, t1: smp.t });
    }
    return spans;
  }

  /** Nearest point on the polyline to (x,y); linear scan. */
  nearest(x: number, y: number): { s: number; x: number; y: number; dist: number; segment: number; t: number } {
    let bestS = 0;
    let bestD2 = Infinity;
    let bestX = this.points[0];
    let bestY = this.points[1];
    let bestT = 0;
    let bestSeg = 0;
    for (let i = 0; i < this.segmentCount; i++) {
      const x0 = this.points[2 * i];
      const y0 = this.points[2 * i + 1];
      const dx = this.points[2 * i + 2] - x0;
      const dy = this.points[2 * i + 3] - y0;
      const len2 = dx * dx + dy * dy;
      let t = len2 > EPS ? ((x - x0) * dx + (y - y0) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x0 + dx * t;
      const py = y0 + dy * t;
      const d2 = (x - px) * (x - px) + (y - py) * (y - py);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = this.cum[i] + Math.sqrt(len2) * t;
        bestX = px;
        bestY = py;
        bestT = t;
        bestSeg = i;
      }
    }
    return { s: bestS, x: bestX, y: bestY, dist: Math.sqrt(bestD2), segment: bestSeg, t: bestT };
  }

  /** Return a river with the insertion order of its vertices reversed. */
  reversed(): RiverLine {
    const n = this.pointCount;
    const pts = new Float64Array(this.points.length);
    for (let i = 0; i < n; i++) {
      pts[2 * i] = this.points[2 * (n - 1 - i)];
      pts[2 * i + 1] = this.points[2 * (n - 1 - i) + 1];
    }
    return new RiverLine(this.id, this.name, pts, this.revision + 1);
  }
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

export function pointDistance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Perpendicular (right side in a y-down screen coordinate system). */
export function rightNormal(tx: number, ty: number): { x: number; y: number } {
  return { x: -ty, y: tx };
}

/** Distance from a point to a polyline, independent of RiverLine internals. */
export function distancePointToPolyline(x: number, y: number, points: ArrayLike<number>): number {
  let best = Infinity;
  const n = points.length / 2;
  for (let i = 0; i < n - 1; i++) {
    const x0 = points[2 * i];
    const y0 = points[2 * i + 1];
    const dx = points[2 * i + 2] - x0;
    const dy = points[2 * i + 3] - y0;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((x - x0) * dx + (y - y0) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const d = Math.hypot(x - px, y - py);
    if (d < best) best = d;
  }
  if (n === 1) return Math.hypot(x - points[0], y - points[1]);
  return best;
}
