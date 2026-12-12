/**
 * Independent reference implementation.
 *
 * Deliberately shares no code with src/engine. It resolves every glyph
 * station by walking the river segment by segment and accumulating arc
 * length, which is the slow-but-obvious method the engine is checked against.
 * It also flattens real glyph outlines so collisions can be measured against
 * an independent thin-contour distance rather than the engine's boxes.
 */

export type Pt = { x: number; y: number };

export interface RefRiver {
  points: number[];
  cum: number[];
  segLen: number[];
  length: number;
  pointCount: number;
  segmentCount: number;
}

export interface RefSample {
  x: number;
  y: number;
  tx: number;
  ty: number;
  s: number;
  segment: number;
  t: number;
}

export interface RefSpan {
  segment: number;
  tFrom: number;
  tTo: number;
  stationFrom: number;
  stationTo: number;
  arcFrom: number;
  arcTo: number;
}

export interface RefGlyph {
  index: number;
  char: string;
  stationFrom: number;
  stationTo: number;
  centerStation: number;
  anchor: Pt;
  baselineStart: Pt;
  baselineEnd: Pt;
  rotationDeg: number;
  baselineDeviationPx: number;
  upright: boolean;
  arcFrom: number;
  arcTo: number;
  spans: RefSpan[];
}

export function prepareRiver(points: ArrayLike<number>): RefRiver {
  const pts = Array.from(points);
  const n = pts.length / 2;
  if (n < 2) throw new Error('reference river needs >= 2 points');
  const cum = new Array<number>(n).fill(0);
  const segLen = new Array<number>(n - 1).fill(0);
  let total = 0;
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[2 * i + 2] - pts[2 * i];
    const dy = pts[2 * i + 3] - pts[2 * i + 1];
    const len = Math.sqrt(dx * dx + dy * dy);
    segLen[i] = len;
    total += len;
    cum[i + 1] = total;
  }
  return { points: pts, cum, segLen, length: total, pointCount: n, segmentCount: n - 1 };
}

export function reversedPoints(points: ArrayLike<number>): number[] {
  const out: number[] = [];
  const n = points.length / 2;
  for (let i = n - 1; i >= 0; i--) out.push(points[2 * i], points[2 * i + 1]);
  return out;
}

export function refReadingSign(river: RefRiver): 1 | -1 {
  const p = river.points;
  const dx = p[p.length - 2] - p[0];
  if (Math.abs(dx) > 1e-9) return dx > 0 ? 1 : -1;
  const dy = p[p.length - 1] - p[1];
  if (Math.abs(dy) > 1e-9) return dy > 0 ? 1 : -1;
  return 1;
}

/** Walk segments from the start, accumulating length, to locate arc s. */
export function refSampleAt(river: RefRiver, s: number): RefSample {
  const clamped = Math.min(river.length, Math.max(0, s));
  let acc = 0;
  let idx = river.segmentCount - 1;
  let t = 1;
  for (let i = 0; i < river.segmentCount; i++) {
    const len = river.segLen[i];
    if (len <= 1e-12) continue;
    if (clamped <= acc + len || i === river.segmentCount - 1) {
      idx = i;
      t = Math.min(1, Math.max(0, (clamped - acc) / len));
      break;
    }
    acc += len;
  }
  const x0 = river.points[2 * idx];
  const y0 = river.points[2 * idx + 1];
  const x1 = river.points[2 * idx + 2];
  const y1 = river.points[2 * idx + 3];
  const len = river.segLen[idx];
  return {
    x: x0 + (x1 - x0) * t,
    y: y0 + (y1 - y0) * t,
    tx: len > 0 ? (x1 - x0) / len : 0,
    ty: len > 0 ? (y1 - y0) / len : 0,
    s: clamped,
    segment: idx,
    t,
  };
}

export function refSampleAtStation(river: RefRiver, station: number, sign: 1 | -1): RefSample {
  const geom = sign > 0 ? station : river.length - station;
  const sample = refSampleAt(river, geom);
  if (sign < 0) {
    sample.tx = -sample.tx;
    sample.ty = -sample.ty;
  }
  return sample;
}

/** Offset a reading-oriented sample to the visual right by lateralPx. */
export function refOffset(sample: RefSample, lateralPx: number): Pt {
  return { x: sample.x - sample.ty * lateralPx, y: sample.y + sample.tx * lateralPx };
}

/** Segment-by-segment arc walk covering [s0,s1], in stored order. */
export function refSpans(river: RefRiver, s0: number, s1: number, sign: 1 | -1): RefSpan[] {
  const a = Math.max(0, Math.min(s0, s1));
  const b = Math.min(river.length, Math.max(s0, s1));
  const spans: RefSpan[] = [];
  if (b - a <= 1e-12) {
    const smp = refSampleAt(river, a);
    const st = sign > 0 ? a : river.length - a;
    return [
      {
        segment: smp.segment,
        tFrom: smp.t,
        tTo: smp.t,
        stationFrom: st,
        stationTo: st,
        arcFrom: a,
        arcTo: a,
      },
    ];
  }
  for (let i = 0; i < river.segmentCount; i++) {
    const segFrom = river.cum[i];
    const segTo = river.cum[i + 1];
    if (segTo <= a + 1e-12) continue;
    if (segFrom >= b - 1e-12) break;
    if (river.segLen[i] <= 1e-12) continue;
    const from = Math.max(a, segFrom);
    const to = Math.min(b, segTo);
    const t0 = (from - segFrom) / river.segLen[i];
    const t1 = (to - segFrom) / river.segLen[i];
    const sa = sign > 0 ? from : river.length - from;
    const sb = sign > 0 ? to : river.length - to;
    spans.push({
      segment: i,
      tFrom: t0,
      tTo: t1,
      stationFrom: Math.min(sa, sb),
      stationTo: Math.max(sa, sb),
      arcFrom: from,
      arcTo: to,
    });
  }
  return spans;
}

export interface RefLayoutParams {
  points: ArrayLike<number>;
  chars: string[];
  /** Advance width per character in px, including the requested size. */
  advances: number[];
  lateralPx: number;
  startStation: number;
}

/**
 * Reference glyph slots. This is the "human baseline" used to freeze fixture
 * expectations and to check native queries after river reversal.
 */
export function refLayout(params: RefLayoutParams): RefGlyph[] {
  const river = prepareRiver(params.points);
  const sign = refReadingSign(river);
  const total = params.advances.reduce((a, b) => a + b, 0);
  const start = Math.max(0, Math.min(river.length - total, params.startStation));
  let cum = 0;
  const out: RefGlyph[] = [];
  for (let i = 0; i < params.chars.length; i++) {
    const stationFrom = start + cum;
    const stationTo = stationFrom + params.advances[i];
    cum += params.advances[i];
    const center = (stationFrom + stationTo) / 2;
    const pC = refSampleAtStation(river, center, sign);
    const pS = refSampleAtStation(river, stationFrom, sign);
    const pE = refSampleAtStation(river, stationTo, sign);
    const anchor = refOffset(pC, params.lateralPx);
    const baselineStart = refOffset(pS, params.lateralPx);
    const baselineEnd = refOffset(pE, params.lateralPx);
    const midX = (baselineStart.x + baselineEnd.x) / 2;
    const midY = (baselineStart.y + baselineEnd.y) / 2;
    const rotationRad = Math.atan2(pC.ty, pC.tx);
    const arcFrom = sign > 0 ? stationFrom : river.length - stationFrom;
    const arcTo = sign > 0 ? stationTo : river.length - stationTo;
    const spans = refSpans(river, Math.min(arcFrom, arcTo), Math.max(arcFrom, arcTo), sign);
    spans.sort((a, b) => a.stationFrom - b.stationFrom);
    out.push({
      index: i,
      char: params.chars[i],
      stationFrom,
      stationTo,
      centerStation: center,
      anchor,
      baselineStart,
      baselineEnd,
      rotationDeg: (rotationRad * 180) / Math.PI,
      baselineDeviationPx: Math.hypot(anchor.x - midX, anchor.y - midY),
      upright: pC.tx >= -1e-9,
      arcFrom,
      arcTo,
      spans,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Glyph outline flattening and thin-contour distance.                */
/* ------------------------------------------------------------------ */

type RawCmd =
  | ['M', number, number]
  | ['L', number, number]
  | ['Q', number, number, number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

export interface RawGlyphAsset {
  family: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  glyphs: Record<string, { cp: number; advance: number; bbox: { minX: number; minY: number; maxX: number; maxY: number }; commands: RawCmd[] }>;
}

/**
 * Flatten one glyph into world-space contours. The glyph's baseline origin is
 * placed at `anchor`, rotated by `rotationRad`, size `sizePx`, font y-up.
 */
export function glyphContours(
  asset: RawGlyphAsset,
  char: string,
  anchor: Pt,
  sizePx: number,
  rotationRad: number,
  advancePx: number,
): Pt[][] {
  const raw = asset.glyphs[char];
  if (!raw) throw new Error(`reference glyph asset missing ${char}`);
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const transform = (x: number, y: number): Pt => {
    // The anchor is the advance midpoint, so the glyph's pen origin sits half
    // an advance behind it along the baseline. Font y-up flips to y-down.
    const lx = x * sizePx - advancePx / 2;
    const ly = -y * sizePx;
    return { x: anchor.x + lx * cos - ly * sin, y: anchor.y + lx * sin + ly * cos };
  };
  const contours: Pt[][] = [];
  let current: Pt[] = [];
  let cx = 0;
  let cy = 0;
  let startX = 0;
  let startY = 0;
  const push = (p: Pt) => current.push(p);

  for (const cmd of raw.commands) {
    if (cmd[0] === 'M') {
      if (current.length > 1) contours.push(current);
      current = [];
      cx = cmd[1];
      cy = cmd[2];
      startX = cx;
      startY = cy;
      push(transform(cx, cy));
    } else if (cmd[0] === 'L') {
      cx = cmd[1];
      cy = cmd[2];
      push(transform(cx, cy));
    } else if (cmd[0] === 'Q') {
      const x1 = cmd[1];
      const y1 = cmd[2];
      const x2 = cmd[3];
      const y2 = cmd[4];
      const steps = 8;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const mt = 1 - t;
        const x = mt * mt * cx + 2 * mt * t * x1 + t * t * x2;
        const y = mt * mt * cy + 2 * mt * t * y1 + t * t * y2;
        push(transform(x, y));
      }
      cx = x2;
      cy = y2;
    } else if (cmd[0] === 'C') {
      const x1 = cmd[1];
      const y1 = cmd[2];
      const x2 = cmd[3];
      const y2 = cmd[4];
      const x3 = cmd[5];
      const y3 = cmd[6];
      const steps = 10;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const mt = 1 - t;
        const x = mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
        const y = mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
        push(transform(x, y));
      }
      cx = x3;
      cy = y3;
    } else {
      if (current.length > 1) {
        push(transform(startX, startY));
        contours.push(current);
        current = [];
      }
      cx = startX;
      cy = startY;
    }
  }
  if (current.length > 1) contours.push(current);
  return contours;
}

function pointSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** Minimum distance between any sampled glyph contour point and a polyline. */
export function contourDistanceToPolyline(contours: Pt[][], points: ArrayLike<number>): number {
  const n = points.length / 2;
  let best = Infinity;
  for (const contour of contours) {
    for (const p of contour) {
      for (let i = 0; i < n - 1; i++) {
        const a = { x: points[2 * i], y: points[2 * i + 1] };
        const b = { x: points[2 * i + 2], y: points[2 * i + 3] };
        const d = pointSegmentDistance(p, a, b);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

/** Minimum distance between two sets of sampled contours (thin reference). */
export function contourSetDistance(a: Pt[][], b: Pt[][]): number {
  let best = Infinity;
  for (const ca of a) {
    for (const pa of ca) {
      for (const cb of b) {
        for (let i = 0; i < cb.length - 1; i++) {
          const d = pointSegmentDistance(pa, cb[i], cb[i + 1]);
          if (d < best) best = d;
        }
      }
    }
  }
  return best;
}
