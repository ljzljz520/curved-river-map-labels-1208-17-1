/**
 * Layout primitives: per-glyph station/arc/anchor computation, clearance-aware
 * printable height, collision resolution and the native query payload.
 */
import type { Vec2, Bounds } from './geom.ts';
import type { GlyphSet } from './glyph-set.ts';
import { RiverLine, type PointSample } from './polyline.ts';
import { readingSign, isPrintableGlyph } from './reading.ts';

export type Side = 'left' | 'right';

export interface LabelSpec {
  id: string;
  riverId: string;
  text: string;
  /** Requested glyph em size in px. */
  sizePx: number;
  /**
   * Signed lateral offset from the centreline in px, measured along the
   * right-hand normal of the reading direction. Positive = visual right,
   * negative = visual left.
   */
  lateralPx: number;
  /** Reading-direction station of the first glyph's leading edge. */
  startStation: number;
  priority?: number;
  /** Mandatory labels always print (possibly with clearance-limited height). */
  mandatory?: boolean;
  /** Lower bound used when clearance shrinks a mandatory label. */
  minSizePx?: number;
}

export interface GlyphSegmentSpan {
  /** Index into the river's stored (insertion-order) segment array. */
  segment: number;
  /** Geometric segment parameter, stored vertex direction, 0..1. */
  tFrom: number;
  tTo: number;
  /** Reading-direction stations covered. */
  stationFrom: number;
  stationTo: number;
}

export interface NativeGlyph {
  labelId: string;
  riverId: string;
  index: number;
  char: string;
  sizePx: number;
  side: Side;
  stationFrom: number;
  stationTo: number;
  centerStation: number;
  /** Stored-order arc positions (geometric), for segment-by-segment checks. */
  arcFrom: number;
  arcTo: number;
  spans: GlyphSegmentSpan[];
  anchor: Vec2;
  baselineStart: Vec2;
  baselineEnd: Vec2;
  /** Tangent angle at the anchor in screen space (y down), radians. */
  rotationRad: number;
  rotationDeg: number;
  /** Max gap between the straight rendered baseline and the offset arc. */
  baselineDeviationPx: number;
  upright: boolean;
  /** baselineL, baselineR, capTopR, capTopL. */
  quad: [Vec2, Vec2, Vec2, Vec2];
  bbox: Bounds;
  visible: boolean;
}

export interface LabelPlacement {
  labelId: string;
  riverId: string;
  text: string;
  requestedSizePx: number;
  /** Size the label can actually print at after clearance checks. */
  printHeightPx: number;
  startStation: number;
  endStation: number;
  side: Side;
  lateralPx: number;
  sign: 1 | -1;
  glyphs: NativeGlyph[];
  visible: boolean;
  blockedBy: string | null;
  blockedReason: 'collision' | 'river' | 'orientation' | null;
  center: Vec2;
}

export interface SceneRiver {
  id: string;
  name: string;
  line: RiverLine;
}

export interface SceneInputRiver {
  id: string;
  name: string;
  points: ArrayLike<number>;
}

export interface Scene {
  rivers: SceneRiver[];
  labels: LabelSpec[];
}

export interface SceneResult {
  scene: Scene;
  labels: LabelPlacement[];
  byId: Map<string, LabelPlacement>;
}

const EPS = 1e-9;

export function buildScene(rivers: SceneInputRiver[], labels: LabelSpec[]): Scene {
  return {
    rivers: rivers.map((r) => ({
      id: r.id,
      name: r.name,
      line: new RiverLine(r.id, r.name, r.points),
    })),
    labels,
  };
}

/* ------------------------------------------------------------------ */
/* Spatial index over river segments.                                 */
/* ------------------------------------------------------------------ */

interface GridSeg {
  riverId: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function cellKey(cx: number, cy: number): number {
  return (cx + 0x2000000) * 0x4000000 + (cy + 0x2000000);
}

function segmentPointDistance(px: number, py: number, s: GridSeg): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > EPS ? ((px - s.ax) * dx + (py - s.ay) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = s.ax + dx * t;
  const qy = s.ay + dy * t;
  return Math.hypot(px - qx, py - qy);
}

export class SegmentGrid {
  readonly cell: number;
  private readonly cells = new Map<number, GridSeg[]>();
  private _count = 0;

  constructor(rivers: SceneRiver[], cell = 64) {
    this.cell = cell;
    for (const r of rivers) {
      const pts = r.line.points;
      for (let i = 0; i < r.line.segmentCount; i++) {
        const ax = pts[2 * i];
        const ay = pts[2 * i + 1];
        const bx = pts[2 * i + 2];
        const by = pts[2 * i + 3];
        if (Math.hypot(bx - ax, by - ay) < EPS) continue;
        const seg: GridSeg = { riverId: r.id, ax, ay, bx, by };
        this._count++;
        const minX = Math.floor((ax < bx ? ax : bx) / cell);
        const maxX = Math.floor((ax < bx ? bx : ax) / cell);
        const minY = Math.floor((ay < by ? ay : by) / cell);
        const maxY = Math.floor((ay < by ? by : ay) / cell);
        for (let cy = minY; cy <= maxY; cy++) {
          for (let cx = minX; cx <= maxX; cx++) {
            const key = cellKey(cx, cy);
            const bucket = this.cells.get(key);
            if (bucket) bucket.push(seg);
            else this.cells.set(key, [seg]);
          }
        }
      }
    }
  }

  get segmentCount(): number {
    return this._count;
  }

  /** Distance to the nearest segment of a *different* river. */
  nearestOtherRiver(x: number, y: number, ignoreRiverId: string, maxRadius: number): { distance: number; riverId: string | null } {
    let best = Infinity;
    let bestRiver: string | null = null;
    const cx0 = Math.floor(x / this.cell);
    const cy0 = Math.floor(y / this.cell);
    const maxRing = Math.ceil(maxRadius / this.cell);
    for (let ring = 0; ring <= maxRing; ring++) {
      const minX = cx0 - ring;
      const maxX = cx0 + ring;
      const minY = cy0 - ring;
      const maxY = cy0 + ring;
      for (let cy = minY; cy <= maxY; cy++) {
        for (let cx = minX; cx <= maxX; cx++) {
          if (ring > 0 && cx > minX && cx < maxX && cy > minY && cy < maxY) continue;
          const bucket = this.cells.get(cellKey(cx, cy));
          if (!bucket) continue;
          for (const s of bucket) {
            if (s.riverId === ignoreRiverId) continue;
            const d = segmentPointDistance(x, y, s);
            if (d < best) {
              best = d;
              bestRiver = s.riverId;
            }
          }
        }
      }
      if (best <= (ring + 1) * this.cell) break;
    }
    return { distance: best, riverId: bestRiver };
  }
}

/* ------------------------------------------------------------------ */
/* Geometry helpers.                                                  */
/* ------------------------------------------------------------------ */

function offsetPoint(sample: PointSample, lateralPx: number): Vec2 {
  return { x: sample.x - sample.ty * lateralPx, y: sample.y + sample.tx * lateralPx };
}

function rotatePoint(x: number, y: number, cos: number, sin: number): Vec2 {
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function boundsOf(points: Vec2[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Glyph box at (anchor, rotation). Local coordinates are centred on the
 * advance, baseline at y=0, font y-up converted to screen y-down.
 */
export function glyphQuad(
  anchor: Vec2,
  advancePx: number,
  sizePx: number,
  bbox: Bounds,
  rotationRad: number,
): { quad: [Vec2, Vec2, Vec2, Vec2]; bbox: Bounds } {
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const half = advancePx / 2;
  const top = bbox.maxY * sizePx;
  const bottom = bbox.minY * sizePx;
  const local: Vec2[] = [
    { x: -half, y: 0 },
    { x: half, y: 0 },
    { x: half, y: -top },
    { x: -half, y: -top },
    { x: -half, y: -bottom },
    { x: half, y: -bottom },
  ];
  const world = local.map((p) => {
    const r = rotatePoint(p.x, p.y, cos, sin);
    return { x: anchor.x + r.x, y: anchor.y + r.y };
  });
  return {
    quad: [world[0], world[1], world[2], world[3]],
    bbox: boundsOf(world),
  };
}

/* ------------------------------------------------------------------ */
/* Per-label layout.                                                  */
/* ------------------------------------------------------------------ */

interface LayoutDraft {
  placement: LabelPlacement;
  advances: number[];
  totalAdvance: number;
}

/**
 * Lay a label out at exactly `sizePx`. Stations are clamped to the river.
 * Returns null when the text cannot fit on the river at that size.
 */
export function layoutAtSize(
  river: RiverLine,
  spec: LabelSpec,
  glyphs: GlyphSet,
  sizePx: number,
): LayoutDraft | null {
  const sign = readingSign(river);
  const chars = Array.from(spec.text);
  if (chars.length === 0) return null;
  const advances = chars.map((ch) => glyphs.get(ch).advance * sizePx);
  const totalAdvance = advances.reduce((a, b) => a + b, 0);
  const L = river.length;
  if (totalAdvance > L + EPS) return null;

  let start = spec.startStation;
  if (!Number.isFinite(start)) start = 0;
  start = Math.max(0, Math.min(L - totalAdvance, start));

  const glyphList: NativeGlyph[] = [];
  let cum = 0;
  let allPrintable = true;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const g = glyphs.get(ch);
    const stationFrom = start + cum;
    const stationTo = stationFrom + advances[i];
    cum += advances[i];
    const centerStation = (stationFrom + stationTo) / 2;

    const pC = river.sampleAtStation(centerStation, sign);
    const pS = river.sampleAtStation(stationFrom, sign);
    const pE = river.sampleAtStation(stationTo, sign);
    const anchor = offsetPoint(pC, spec.lateralPx);
    const baselineStart = offsetPoint(pS, spec.lateralPx);
    const baselineEnd = offsetPoint(pE, spec.lateralPx);
    const rotationRad = Math.atan2(pC.ty, pC.tx);
    const printable = isPrintableGlyph(pC.tx, pC.ty);
    if (!printable) allPrintable = false;

    const midpoint: Vec2 = {
      x: (baselineStart.x + baselineEnd.x) / 2,
      y: (baselineStart.y + baselineEnd.y) / 2,
    };
    const baselineDeviationPx = Math.hypot(anchor.x - midpoint.x, anchor.y - midpoint.y);

    const arcFrom = river.toGeometric(stationFrom, sign);
    const arcTo = river.toGeometric(stationTo, sign);
    const s0 = Math.min(arcFrom, arcTo);
    const s1 = Math.max(arcFrom, arcTo);
    const spans: GlyphSegmentSpan[] = river.segmentSpans(s0, s1).map((sp) => {
      const stationA = river.toStation(sp.from, sign);
      const stationB = river.toStation(sp.to, sign);
      return {
        segment: sp.index,
        tFrom: sp.t0,
        tTo: sp.t1,
        stationFrom: Math.min(stationA, stationB),
        stationTo: Math.max(stationA, stationB),
      };
    });
    spans.sort((a, b) => a.stationFrom - b.stationFrom);

    const { quad, bbox } = glyphQuad(anchor, advances[i], sizePx, g.bbox, rotationRad);

    glyphList.push({
      labelId: spec.id,
      riverId: river.id,
      index: i,
      char: ch,
      sizePx,
      side: spec.lateralPx >= 0 ? 'right' : 'left',
      stationFrom,
      stationTo,
      centerStation,
      arcFrom,
      arcTo,
      spans,
      anchor,
      baselineStart,
      baselineEnd,
      rotationRad,
      rotationDeg: (rotationRad * 180) / Math.PI,
      baselineDeviationPx,
      upright: printable,
      quad,
      bbox,
      visible: false,
    });
  }

  const center: Vec2 = {
    x: (glyphList[0].anchor.x + glyphList[glyphList.length - 1].anchor.x) / 2,
    y: (glyphList[0].anchor.y + glyphList[glyphList.length - 1].anchor.y) / 2,
  };

  return {
    advances,
    totalAdvance,
    placement: {
      labelId: spec.id,
      riverId: river.id,
      text: spec.text,
      requestedSizePx: spec.sizePx,
      printHeightPx: sizePx,
      startStation: start,
      endStation: start + totalAdvance,
      side: spec.lateralPx >= 0 ? 'right' : 'left',
      lateralPx: spec.lateralPx,
      sign,
      glyphs: glyphList,
      visible: allPrintable,
      blockedBy: null,
      blockedReason: allPrintable ? null : 'orientation',
      center,
    },
  };
}

/**
 * Maximum glyph size whose em box (2*size) fits between the label baseline and
 * the nearest other river, keeping a 2px safety gap. Only consulted when the
 * requested size does not fit, i.e. mandatory labels.
 */
export function printableHeight(
  river: RiverLine,
  spec: LabelSpec,
  glyphs: GlyphSet,
  grid: SegmentGrid,
): number {
  const draft = layoutAtSize(river, spec, glyphs, spec.sizePx);
  if (!draft) return 0;
  let limit = Infinity;
  for (const g of draft.placement.glyphs) {
    const d = grid.nearestOtherRiver(g.anchor.x, g.anchor.y, river.id, 4 * spec.sizePx + 64);
    if (d.distance < limit) limit = d.distance;
  }
  if (!Number.isFinite(limit)) return spec.sizePx;
  const maxSize = 2 * Math.max(0, limit - 2);
  return Math.min(spec.sizePx, maxSize);
}
