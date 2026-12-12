/**
 * Scene evaluation: clearance-aware printable height, cross-label collision
 * resolution, native queries and the position-only fast path used by the
 * performance harness.
 */
import type { Vec2 } from './geom.ts';
import type { GlyphSet } from './glyph-set.ts';
import {
  layoutAtSize,
  printableHeight,
  SegmentGrid,
  type LabelPlacement,
  type LabelSpec,
  type NativeGlyph,
  type SceneResult,
  type SceneRiver,
  type Scene,
} from './placement.ts';
import { readingSign } from './reading.ts';

const EPS = 1e-9;

/* ------------------------------------------------------------------ */
/* SAT overlap for two convex quads.                                  */
/* ------------------------------------------------------------------ */

function project(quad: Vec2[], ax: number, ay: number): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const p of quad) {
    const v = p.x * ax + p.y * ay;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

export function quadsOverlap(a: Vec2[], b: Vec2[]): boolean {
  for (const q of [a, b]) {
    for (let i = 0; i < 2; i++) {
      const ex = q[i + 1].x - q[i].x;
      const ey = q[i + 1].y - q[i].y;
      const len = Math.hypot(ex, ey);
      if (len < EPS) continue;
      const ax = -ey / len;
      const ay = ex / len;
      const pa = project(a, ax, ay);
      const pb = project(b, ax, ay);
      if (pa.max <= pb.min + EPS || pb.max <= pa.min + EPS) return false;
    }
  }
  return true;
}

class GlyphHash {
  readonly cell: number;
  private readonly cells = new Map<number, NativeGlyph[]>();
  constructor(cell = 64) {
    this.cell = cell;
  }
  private key(cx: number, cy: number): number {
    return (cx + 0x2000000) * 0x4000000 + (cy + 0x2000000);
  }
  insert(g: NativeGlyph): void {
    const b = g.bbox;
    for (let cy = Math.floor(b.minY / this.cell); cy <= Math.floor(b.maxY / this.cell); cy++) {
      for (let cx = Math.floor(b.minX / this.cell); cx <= Math.floor(b.maxX / this.cell); cx++) {
        const k = this.key(cx, cy);
        const bucket = this.cells.get(k);
        if (bucket) bucket.push(g);
        else this.cells.set(k, [g]);
      }
    }
  }
  query(g: NativeGlyph): NativeGlyph[] {
    const b = g.bbox;
    const out: NativeGlyph[] = [];
    const seen = new Set<NativeGlyph>();
    for (let cy = Math.floor(b.minY / this.cell); cy <= Math.floor(b.maxY / this.cell); cy++) {
      for (let cx = Math.floor(b.minX / this.cell); cx <= Math.floor(b.maxX / this.cell); cx++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (const o of bucket) {
          if (!seen.has(o)) {
            seen.add(o);
            out.push(o);
          }
        }
      }
    }
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* Evaluation.                                                        */
/* ------------------------------------------------------------------ */

export interface EvaluateOptions {
  /**
   * When true (default), mandatory labels whose requested size collides with
   * another river are shrunk to the printable height instead of being moved.
   */
  shrinkMandatory?: boolean;
}

export function evaluateScene(scene: Scene, glyphs: GlyphSet, options: EvaluateOptions = {}): SceneResult {
  const shrinkMandatory = options.shrinkMandatory ?? true;
  const grid = new SegmentGrid(scene.rivers);
  const riverById = new Map<string, SceneRiver>();
  for (const r of scene.rivers) riverById.set(r.id, r);

  const order = [...scene.labels].sort((a, b) => {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pa !== pb) return pb - pa;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const h = new GlyphHash();

  // First pass: layout at requested size (and shrink mandatory labels).
  const drafts = new Map<string, LabelPlacement>();
  for (const spec of order) {
    const river = riverById.get(spec.riverId);
    if (!river) continue;
    let draft = layoutAtSize(river.line, spec, glyphs, spec.sizePx);
    if (!draft) continue;

    if (!draft.placement.visible) {
      drafts.set(spec.id, draft.placement);
      continue;
    }

    // Mandatory labels may shrink to fit between rivers.
    if ((spec.mandatory ?? false) && shrinkMandatory) {
      const hMax = printableHeight(river.line, spec, glyphs, grid);
      if (hMax > 0 && hMax < spec.sizePx - 1e-6) {
        const floor = spec.minSizePx ?? 6;
        const target = Math.max(floor, hMax);
        const shrunk = layoutAtSize(river.line, spec, glyphs, target);
        if (shrunk) {
          shrunk.placement.printHeightPx = Math.round(target * 1000) / 1000;
          draft = shrunk;
        }
      }
    }
    drafts.set(spec.id, draft.placement);
  }

  // Second pass: accept in priority order, recording blockers.
  const byId = new Map<string, LabelPlacement>();
  for (const spec of order) {
    const p = drafts.get(spec.id);
    if (!p) continue;
    if (!p.visible) {
      byId.set(spec.id, p);
      continue;
    }
    const mandatory = spec.mandatory ?? false;

    let blocker: LabelPlacement | null = null;
    let riverBlocked = false;
    for (const g of p.glyphs) {
      for (const other of h.query(g)) {
        if (quadsOverlap(g.quad, other.quad)) {
          blocker = byId.get(other.labelId) ?? blocker;
        }
      }
      if (blocker) break;
      const near = grid.nearestOtherRiver(
        g.anchor.x,
        g.anchor.y,
        p.riverId,
        p.printHeightPx * (Math.abs(p.lateralPx) / Math.max(p.printHeightPx, EPS) + 4) + 64,
      );
      if (near.distance < 0.15 * p.printHeightPx) {
        riverBlocked = true;
        break;
      }
    }

    if (!blocker && !riverBlocked) {
      accept(p, h);
      byId.set(spec.id, p);
      continue;
    }

    if (mandatory) {
      // Mandatory still prints; the overlap is reported, never hidden.
      accept(p, h);
      p.blockedBy = blocker ? blocker.labelId : null;
      p.blockedReason = blocker ? 'collision' : 'river';
      byId.set(spec.id, p);
      continue;
    }

    p.visible = false;
    p.blockedBy = blocker ? blocker.labelId : null;
    p.blockedReason = blocker ? 'collision' : 'river';
    for (const g of p.glyphs) g.visible = false;
    byId.set(spec.id, p);
  }

  const labels: LabelPlacement[] = [];
  for (const spec of scene.labels) {
    const p = byId.get(spec.id);
    if (p) labels.push(p);
  }
  return { scene, labels, byId };
}

function accept(p: LabelPlacement, hash: GlyphHash): void {
  for (const g of p.glyphs) {
    g.visible = true;
    hash.insert(g);
  }
  p.visible = true;
  p.blockedBy = null;
  p.blockedReason = null;
}

/* ------------------------------------------------------------------ */
/* Native query.                                                      */
/* ------------------------------------------------------------------ */

export interface NativeLabelQuery {
  labelId: string;
  riverId: string;
  text: string;
  sign: 1 | -1;
  visible: boolean;
  requestedSizePx: number;
  /** Actual printable em height after clearance checks. */
  printHeightPx: number;
  blockedBy: string | null;
  blockedReason: LabelPlacement['blockedReason'];
  center: Vec2;
  glyphs: Array<{
    index: number;
    char: string;
    stationFrom: number;
    stationTo: number;
    centerStation: number;
    arcFrom: number;
    arcTo: number;
    anchor: Vec2;
    baselineStart: Vec2;
    baselineEnd: Vec2;
    rotationDeg: number;
    baselineDeviationPx: number;
    upright: boolean;
    visible: boolean;
    spans: Array<{ segment: number; tFrom: number; tTo: number; stationFrom: number; stationTo: number }>;
  }>;
}

export function nativeQuery(result: SceneResult, labelId: string): NativeLabelQuery | null {
  const p = result.byId.get(labelId);
  if (!p) return null;
  return {
    labelId: p.labelId,
    riverId: p.riverId,
    text: p.text,
    sign: p.sign,
    visible: p.visible,
    requestedSizePx: p.requestedSizePx,
    printHeightPx: p.printHeightPx,
    blockedBy: p.blockedBy,
    blockedReason: p.blockedReason,
    center: p.center,
    glyphs: p.glyphs.map((g) => ({
      index: g.index,
      char: g.char,
      stationFrom: g.stationFrom,
      stationTo: g.stationTo,
      centerStation: g.centerStation,
      arcFrom: g.arcFrom,
      arcTo: g.arcTo,
      anchor: g.anchor,
      baselineStart: g.baselineStart,
      baselineEnd: g.baselineEnd,
      rotationDeg: g.rotationDeg,
      baselineDeviationPx: g.baselineDeviationPx,
      upright: g.upright,
      visible: g.visible,
      spans: g.spans.map((s) => ({ ...s })),
    })),
  };
}

/** All labels blocked by a given label (the "hidden" side of a conflict). */
export function blockedPositions(result: SceneResult): Array<{
  labelId: string;
  riverId: string;
  blockedBy: string;
  reason: LabelPlacement['blockedReason'];
  center: Vec2;
}> {
  const out = [];
  for (const p of result.labels) {
    if (!p.visible) {
      out.push({
        labelId: p.labelId,
        riverId: p.riverId,
        blockedBy: p.blockedBy ?? '',
        reason: p.blockedReason,
        center: p.center,
      });
    }
  }
  return out;
}
