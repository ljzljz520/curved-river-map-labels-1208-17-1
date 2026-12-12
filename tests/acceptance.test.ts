import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { RiverLine } from '../src/engine/polyline.ts';
import { buildScene } from '../src/engine/placement.ts';
import { evaluateScene, nativeQuery, type NativeLabelQuery } from '../src/engine/evaluate.ts';
import type { RawGlyphAsset } from '../src/reference/reference.ts';

const root = resolve(import.meta.dirname, '..');
const glyphAsset = JSON.parse(
  readFileSync(resolve(root, 'src/generated/glyphs.json'), 'utf8'),
) as RawGlyphAsset;
const glyphs = new GlyphSet(glyphAsset);

interface ExpectedGlyph {
  index: number;
  char: string;
  stationFrom: number;
  stationTo: number;
  centerStation: number;
  anchor: { x: number; y: number };
  baselineStart: { x: number; y: number };
  baselineEnd: { x: number; y: number };
  rotationDeg: number;
  baselineDeviationPx: number;
  upright: boolean;
  arcFrom: number;
  arcTo: number;
  spans: Array<{
    segment: number;
    tFrom: number;
    tTo: number;
    stationFrom: number;
    stationTo: number;
    arcFrom: number;
    arcTo: number;
  }>;
}

interface FixtureScene {
  id: string;
  title: string;
  kind: 'river' | 'tributary' | 'confluence' | 'crossing';
  viewport: { width: number; height: number };
  rivers: Array<{ id: string; name: string; points: number[] }>;
  labels: Array<{
    id: string;
    riverId: string;
    text: string;
    sizePx: number;
    lateralPx: number;
    startStation: number;
    mandatory?: boolean;
    minSizePx?: number;
  }>;
  expected: Record<string, { sign: 1 | -1; printHeightPx: number; glyphs: ExpectedGlyph[] }>;
  reversed: Record<string, number[]>;
  notes?: string[];
}

const fixtures = JSON.parse(readFileSync(resolve(root, 'src/generated/fixtures.json'), 'utf8')) as {
  scenes: FixtureScene[];
};

function runScene(scene: FixtureScene, pointsOverride?: Record<string, number[]>) {
  const rivers = scene.rivers.map((r) => ({
    id: r.id,
    name: r.name,
    points: pointsOverride?.[r.id] ?? r.points,
  }));
  const s = buildScene(rivers, scene.labels);
  return evaluateScene(s, glyphs);
}

/**
 * Within-tolerance comparison between an engine native query and the frozen
 * human baseline. `pointTol` is sub-pixel (0.5px) so the <1px requirement is
 * enforced with headroom.
 */
function compareGlyphs(query: NativeLabelQuery, expected: ExpectedGlyph[], tol = 0.5) {
  expect(query.glyphs.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const g = query.glyphs[i];
    const e = expected[i];
    expect(g.char).toBe(e.char);
    expect(Math.abs(g.stationFrom - e.stationFrom)).toBeLessThan(tol);
    expect(Math.abs(g.stationTo - e.stationTo)).toBeLessThan(tol);
    expect(Math.abs(g.anchor.x - e.anchor.x)).toBeLessThan(tol);
    expect(Math.abs(g.anchor.y - e.anchor.y)).toBeLessThan(tol);
    expect(Math.abs(g.baselineStart.x - e.baselineStart.x)).toBeLessThan(tol);
    expect(Math.abs(g.baselineStart.y - e.baselineStart.y)).toBeLessThan(tol);
    expect(Math.abs(g.baselineEnd.x - e.baselineEnd.x)).toBeLessThan(tol);
    expect(Math.abs(g.baselineEnd.y - e.baselineEnd.y)).toBeLessThan(tol);
    expect(g.upright).toBe(true);
    expect(Math.abs(g.baselineDeviationPx - e.baselineDeviationPx)).toBeLessThan(tol);
    // Every glyph must report a non-empty set of covered segments.
    expect(g.spans.length).toBeGreaterThan(0);
    const spanTotal = g.spans.reduce((acc, sp) => acc + (sp.stationTo - sp.stationFrom), 0);
    expect(Math.abs(spanTotal - (g.stationTo - g.stationFrom))).toBeLessThan(0.01);
  }
}

describe('acceptance corpus', () => {
  it('has 40 river segments', () => {
    const riverScenes = fixtures.scenes.filter((s) => s.kind === 'river');
    expect(riverScenes.length).toBe(40);
  });

  it('every scene has a human baseline for each label', () => {
    for (const scene of fixtures.scenes) {
      for (const label of scene.labels) {
        expect(scene.expected[label.id], `${scene.id}/${label.id}`).toBeTruthy();
        expect(scene.expected[label.id].glyphs.length).toBeGreaterThan(0);
      }
    }
  });

  const riverScenes = fixtures.scenes.filter((s) => s.kind === 'river');
  for (const scene of riverScenes) {
    it(`${scene.id}: matches human baseline within 0.5px and never reads backwards`, () => {
      const result = runScene(scene);
      const label = scene.labels[0];
      const q = nativeQuery(result, label.id)!;
      expect(q.visible).toBe(true);
      expect(q.sign).toBe(scene.expected[label.id].sign);
      compareGlyphs(q, scene.expected[label.id].glyphs);

      // Text order: stations strictly increase, and the laid-out string is the
      // source string in order (never mirrored/reversed).
      for (let i = 1; i < q.glyphs.length; i++) {
        expect(q.glyphs[i].stationFrom).toBeGreaterThan(q.glyphs[i - 1].stationTo - 1e-6);
      }
      expect(q.glyphs.map((g) => g.char).join('')).toBe(label.text);
      // Anchor must sit on the requested side of the local tangent.
      for (const g of q.glyphs) {
        expect(g.upright).toBe(true);
        expect(Math.abs(g.rotationDeg)).toBeLessThanOrEqual(90.0001);
      }
    });
  }

  for (const scene of riverScenes) {
    it(`${scene.id}: one-click reversal is lossless`, () => {
      const forward = runScene(scene);
      const reversed = runScene(scene, scene.reversed);
      const label = scene.labels[0];
      const a = nativeQuery(forward, label.id)!;
      const b = nativeQuery(reversed, label.id)!;
      expect(a.glyphs.length).toBe(b.glyphs.length);
      expect(b.visible).toBe(a.visible);
      for (let i = 0; i < a.glyphs.length; i++) {
        expect(Math.abs(a.glyphs[i].stationFrom - b.glyphs[i].stationFrom)).toBeLessThan(1e-6);
        expect(Math.abs(a.glyphs[i].stationTo - b.glyphs[i].stationTo)).toBeLessThan(1e-6);
        expect(Math.abs(a.glyphs[i].anchor.x - b.glyphs[i].anchor.x)).toBeLessThan(1e-6);
        expect(Math.abs(a.glyphs[i].anchor.y - b.glyphs[i].anchor.y)).toBeLessThan(1e-6);
        expect(a.glyphs[i].char).toBe(b.glyphs[i].char);
        // sign flips, but the physical layout does not.
        expect(b.sign).toBe(-a.sign);
      }
    });
  }
});
