import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { buildScene, type LabelSpec } from '../src/engine/placement.ts';
import { evaluateScene, nativeQuery, blockedPositions } from '../src/engine/evaluate.ts';
import {
  prepareRiver,
  refLayout,
  refReadingSign,
  reversedPoints,
  type RawGlyphAsset,
} from '../src/reference/reference.ts';

const root = resolve(import.meta.dirname, '..');
const glyphAsset = JSON.parse(
  readFileSync(resolve(root, 'src/generated/glyphs.json'), 'utf8'),
) as RawGlyphAsset;
const glyphs = new GlyphSet(glyphAsset);

interface FixtureLabel {
  id: string;
  riverId: string;
  text: string;
  sizePx: number;
  lateralPx: number;
  startStation: number;
  mandatory?: boolean;
  minSizePx?: number;
  priority?: number;
}

interface FixtureScene {
  id: string;
  kind: string;
  rivers: Array<{ id: string; name: string; points: number[] }>;
  labels: FixtureLabel[];
  reversed: Record<string, number[]>;
  expected: Record<string, { sign: 1 | -1; printHeightPx: number; glyphs: unknown[] }>;
}

const fixtures = JSON.parse(readFileSync(resolve(root, 'src/generated/fixtures.json'), 'utf8')) as {
  scenes: FixtureScene[];
};

function sceneById(id: string): FixtureScene {
  const s = fixtures.scenes.find((x) => x.id === id);
  if (!s) throw new Error(`fixture ${id} missing`);
  return s;
}

function evaluate(rivers: FixtureScene['rivers'], labels: LabelSpec[]) {
  return evaluateScene(buildScene(rivers, labels), glyphs);
}

/** Independent point-to-polyline distance (reference, not engine code). */
function distanceToPolyline(p: { x: number; y: number }, points: number[]): number {
  let best = Infinity;
  const n = points.length / 2;
  for (let i = 0; i < n - 1; i++) {
    const ax = points[2 * i];
    const ay = points[2 * i + 1];
    const dx = points[2 * i + 2] - ax;
    const dy = points[2 * i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((p.x - ax) * dx + (p.y - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(p.x - (ax + dx * t), p.y - (ay + dy * t));
    if (d < best) best = d;
  }
  if (n === 1) return Math.hypot(p.x - points[0], p.y - points[1]);
  return best;
}

describe('same-name tributaries on opposite banks', () => {
  const scene = sceneById('tributary-pair');

  it('each label hugs its own line and never crosses to the other bank', () => {
    const result = evaluate(scene.rivers, scene.labels);
    const byId = new Map(scene.rivers.map((r) => [r.id, r.points]));
    for (const label of scene.labels) {
      const q = nativeQuery(result, label.id)!;
      expect(q.visible).toBe(true);
      const own = byId.get(label.riverId)!;
      expect(q.glyphs.length).toBe(Array.from(label.text).length);
      // The engine's anchors must be exactly the lateral offset from the own
      // centreline (within sub-pixel), and never near another river.
      for (const g of q.glyphs) {
        const dOwn = distanceToPolyline(g.anchor, own);
        expect(Math.abs(dOwn - Math.abs(label.lateralPx))).toBeLessThan(0.75);
        for (const [otherId, other] of byId) {
          if (otherId === label.riverId) continue;
          expect(distanceToPolyline(g.anchor, other)).toBeGreaterThan(dOwn);
        }
      }
    }
  });

  it('prints the same four characters in both tributaries (no swapped glyphs)', () => {
    const result = evaluate(scene.rivers, scene.labels);
    const north = nativeQuery(result, 'tributary-north-label')!;
    const south = nativeQuery(result, 'tributary-south-label')!;
    expect(north.text).toBe(south.text);
    expect(north.glyphs.map((g) => g.char).join('')).toBe(Array.from(south.text).join(''));
    expect(south.glyphs.map((g) => g.char).join('')).toBe(Array.from(south.text).join(''));
    // Never reversed.
    expect(north.glyphs.map((g) => g.char).join('')).toBe(north.text);
    expect(south.glyphs.map((g) => g.char).join('')).toBe(south.text);
  });

  it('reversal leaves both banks untouched', () => {
    const forward = evaluate(scene.rivers, scene.labels);
    const reversedRivers = scene.rivers.map((r) => ({ ...r, points: scene.reversed[r.id] }));
    const reversed = evaluate(reversedRivers, scene.labels);
    for (const label of scene.labels) {
      const a = nativeQuery(forward, label.id)!;
      const b = nativeQuery(reversed, label.id)!;
      expect(b.sign).toBe(-a.sign);
      for (let i = 0; i < a.glyphs.length; i++) {
        expect(Math.abs(a.glyphs[i].anchor.x - b.glyphs[i].anchor.x)).toBeLessThan(1e-6);
        expect(Math.abs(a.glyphs[i].anchor.y - b.glyphs[i].anchor.y)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('confluence shared stretch', () => {
  const scene = sceneById('confluence');

  it('one name is mandatory and prints, the other is legend-only with a position', () => {
    const result = evaluate(scene.rivers, scene.labels);
    const visible = nativeQuery(result, 'confluence-visible-label')!;
    const alias = nativeQuery(result, 'confluence-alias-label')!;

    expect(visible.visible).toBe(true);
    expect(visible.printHeightPx).toBeGreaterThan(0);
    expect(visible.printHeightPx).toBeLessThanOrEqual(visible.requestedSizePx);
    for (const g of visible.glyphs) expect(g.visible).toBe(true);

    expect(alias.visible).toBe(false);
    expect(alias.blockedReason).toBe('collision');
    expect(alias.blockedBy).toBe(visible.labelId);
    expect(alias.glyphs.every((g) => g.visible === false)).toBe(true);
    expect(Number.isFinite(alias.center.x) && Number.isFinite(alias.center.y)).toBe(true);

    const blocked = blockedPositions(result);
    expect(blocked.map((b) => b.labelId)).toContain('confluence-alias-label');
  });

  it('shared geometry is real: both rivers coincide along the shared stretch', () => {
    const main = prepareRiver(scene.rivers[0].points);
    const old = prepareRiver(scene.rivers[1].points);
    // Sample the old channel and require near-zero distance to the main line.
    for (let s = 0; s <= old.length; s += old.length / 12) {
      const p = refPoint(old, s);
      expect(distanceToPolyline(p, main.points)).toBeLessThan(0.01);
    }
  });

  it('reversal keeps the visible/blocked split', () => {
    const forward = evaluate(scene.rivers, scene.labels);
    const reversedRivers = scene.rivers.map((r) => ({ ...r, points: reversedPoints(r.points) }));
    const reversed = evaluate(reversedRivers, scene.labels);
    for (const id of ['confluence-visible-label', 'confluence-alias-label']) {
      const a = nativeQuery(forward, id)!;
      const b = nativeQuery(reversed, id)!;
      expect(b.visible).toBe(a.visible);
      expect(b.blockedBy).toBe(a.blockedBy);
      for (let i = 0; i < a.glyphs.length; i++) {
        expect(Math.abs(a.glyphs[i].anchor.x - b.glyphs[i].anchor.x)).toBeLessThan(1e-6);
        expect(Math.abs(a.glyphs[i].anchor.y - b.glyphs[i].anchor.y)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('crossing scene clearance', () => {
  const scene = sceneById('crossing');

  it('mandatory name shrinks to printable height; the other name is blocked', () => {
    const result = evaluate(scene.rivers, scene.labels);
    const must = nativeQuery(result, 'crossing-mandatory-label')!;
    const hidden = nativeQuery(result, 'crossing-hidden-label')!;
    expect(must.visible).toBe(true);
    expect(must.printHeightPx).toBeGreaterThan(0);
    expect(must.printHeightPx).toBeLessThan(must.requestedSizePx);
    expect(hidden.visible).toBe(false);
    expect(hidden.blockedReason).toBeTruthy();
    expect(Number.isFinite(hidden.center.x) && Number.isFinite(hidden.center.y)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Independent segment-by-segment arc-length cross-check.             */
/* ------------------------------------------------------------------ */

function refPoint(river: ReturnType<typeof prepareRiver>, s: number) {
  let acc = 0;
  for (let i = 0; i < river.segmentCount; i++) {
    if (s <= acc + river.segLen[i] || i === river.segmentCount - 1) {
      const t = Math.max(0, Math.min(1, (s - acc) / (river.segLen[i] || 1)));
      return {
        x: river.points[2 * i] + (river.points[2 * i + 2] - river.points[2 * i]) * t,
        y: river.points[2 * i + 1] + (river.points[2 * i + 3] - river.points[2 * i + 1]) * t,
      };
    }
    acc += river.segLen[i];
  }
  return { x: river.points[0], y: river.points[1] };
}

describe('native query vs independent arc-length walker (40 segments, both orders)', () => {
  const riverScenes = fixtures.scenes.filter((s) => s.kind === 'river');
  expect(riverScenes.length).toBe(40);
  for (const scene of riverScenes) {
    it(`${scene.id}: spans, arc intervals and anchors match exactly`, () => {
      const label = scene.labels[0];
      for (const points of [scene.rivers[0].points, scene.reversed[scene.rivers[0].id]]) {
        const result = evaluate([{ ...scene.rivers[0], points }], [label]);
        const q = nativeQuery(result, label.id)!;
        const river = prepareRiver(points);
        const sign = refReadingSign(river);
        const chars = Array.from(label.text);
        const advances = chars.map((ch) => glyphAsset.glyphs[ch].advance * label.sizePx);
        const ref = refLayout({
          points,
          chars,
          advances,
          lateralPx: label.lateralPx,
          startStation: label.startStation,
        });
        expect(q.sign).toBe(sign);
        expect(q.glyphs.length).toBe(ref.length);
        for (let i = 0; i < ref.length; i++) {
          const g = q.glyphs[i];
          const r = ref[i];
          expect(Math.abs(g.stationFrom - r.stationFrom)).toBeLessThan(1e-6);
          expect(Math.abs(g.stationTo - r.stationTo)).toBeLessThan(1e-6);
          expect(Math.abs(g.arcFrom - r.arcFrom)).toBeLessThan(1e-6);
          expect(Math.abs(g.arcTo - r.arcTo)).toBeLessThan(1e-6);
          expect(Math.abs(g.anchor.x - r.anchor.x)).toBeLessThan(1e-6);
          expect(Math.abs(g.anchor.y - r.anchor.y)).toBeLessThan(1e-6);
          expect(Math.abs(g.baselineDeviationPx - r.baselineDeviationPx)).toBeLessThan(1e-6);

          const engineSpans = [...g.spans].sort((a, b) => a.segment - b.segment);
          const refSpans = [...r.spans].sort((a, b) => a.segment - b.segment);
          expect(engineSpans.length).toBe(refSpans.length);
          for (let k = 0; k < refSpans.length; k++) {
            expect(engineSpans[k].segment).toBe(refSpans[k].segment);
            expect(Math.abs(engineSpans[k].tFrom - refSpans[k].tFrom)).toBeLessThan(1e-6);
            expect(Math.abs(engineSpans[k].tTo - refSpans[k].tTo)).toBeLessThan(1e-6);
            expect(Math.abs(engineSpans[k].stationFrom - refSpans[k].stationFrom)).toBeLessThan(1e-6);
            expect(Math.abs(engineSpans[k].stationTo - refSpans[k].stationTo)).toBeLessThan(1e-6);
          }
          // Sum of walked span arcs equals the glyph's own arc interval.
          const walked = g.spans.reduce((acc, sp) => {
            return acc + Math.abs(sp.stationTo - sp.stationFrom);
          }, 0);
          expect(Math.abs(walked - (g.stationTo - g.stationFrom))).toBeLessThan(1e-6);
        }
      }
    });
  }
});
