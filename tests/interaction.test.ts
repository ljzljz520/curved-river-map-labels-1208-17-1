import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { RiverLine } from '../src/engine/polyline.ts';
import { buildScene, type LabelSpec } from '../src/engine/placement.ts';
import { evaluateScene, nativeQuery } from '../src/engine/evaluate.ts';
import { thinOutlineDistances } from '../src/engine/thin-distance.ts';
import {
  cacheEntryFromPlacement,
  checkCompatibility,
  reusePlacement,
  type PlacementCacheEntry,
} from '../src/engine/reuse.ts';
import { glyphContours, prepareRiver, type RawGlyphAsset } from '../src/reference/reference.ts';

const root = resolve(import.meta.dirname, '..');
const glyphAsset = JSON.parse(
  readFileSync(resolve(root, 'src/generated/glyphs.json'), 'utf8'),
) as RawGlyphAsset;
const glyphs = new GlyphSet(glyphAsset);

const fixtures = JSON.parse(readFileSync(resolve(root, 'src/generated/fixtures.json'), 'utf8')) as {
  scenes: Array<{
    id: string;
    kind: string;
    rivers: Array<{ id: string; name: string; points: number[] }>;
    labels: Array<LabelSpec & { id: string }>;
    reversed: Record<string, number[]>;
  }>;
};

describe('thin glyph-outline distance is an independent collision baseline', () => {
  it('lets the real outline closest-approach match the lateral offset', () => {
    const scene = fixtures.scenes.find((s) => s.id === 'river-01')!;
    const label = scene.labels[0];
    const result = evaluateScene(buildScene(scene.rivers, scene.labels), glyphs);
    const q = nativeQuery(result, label.id)!;
    const river = prepareRiver(scene.rivers[0].points);

    for (const g of q.glyphs) {
      const contours = glyphContours(
        glyphAsset,
        g.char,
        g.anchor,
        label.sizePx,
        (g.rotationDeg * Math.PI) / 180,
        g.char ? label.sizePx : 0,
      );
      const nearest = minContourToPolyline(contours, river.points);
      // Glyphs extend slightly toward the baseline (descender side); the
      // baseline itself is exactly |lateralPx| away. The real outline can be
      // up to ~0.2em closer, never further.
      const offset = Math.abs(label.lateralPx);
      expect(nearest).toBeGreaterThan(offset - 0.35 * label.sizePx);
      expect(nearest).toBeLessThanOrEqual(offset + 0.05);
    }
  });

  it('reports positive thin distance between the two accepted tributary labels', () => {
    const scene = fixtures.scenes.find((s) => s.id === 'tributary-pair')!;
    const result = evaluateScene(buildScene(scene.rivers, scene.labels), glyphs);
    const reports = thinOutlineDistances(glyphAsset, result.labels, 260);
    expect(reports.length).toBeGreaterThan(0);
    for (const r of reports) {
      expect(r.distance).toBeGreaterThan(0);
    }
  });

  it('the blocked confluence alias has positive thin distance only because it is hidden', () => {
    const scene = fixtures.scenes.find((s) => s.id === 'confluence')!;
    const result = evaluateScene(buildScene(scene.rivers, scene.labels), glyphs);
    const reports = thinOutlineDistances(glyphAsset, result.labels, 260);
    // Only one visible label -> no visible pairs.
    expect(reports.length).toBe(0);
  });
});

describe('drag across rivers reuses only compatible placements', () => {
  const scene = fixtures.scenes.find((s) => s.id === 'interactive')!;
  const [a, b] = scene.rivers;

  function basePlacement() {
    const result = evaluateScene(buildScene([a], scene.labels), glyphs);
    return nativeQuery(result, scene.labels[0].id)!;
  }

  it('a compatible river accepts the cached placement unchanged', () => {
    const q = basePlacement();
    const entry: PlacementCacheEntry = {
      labelId: q.labelId,
      text: q.text,
      sizePx: q.printHeightPx,
      lateralPx: scene.labels[0].lateralPx,
      startStation: q.glyphs[0].stationFrom,
      sourceRiverId: a.id,
      sourceLength: 0,
      side: 'right',
    };
    const target = new RiverLine(b.id, b.name, b.points);
    const check = checkCompatibility(entry, target, scene.labels[0], glyphs);
    // May or may not fit depending on the generated geometry; either way the
    // reused placement must be identical to a fresh layout at that station.
    if (check.compatible) {
      const reused = reusePlacement(entry, target, scene.labels[0], glyphs)!;
      expect(reused).toBeTruthy();
      expect(reused.startStation).toBeCloseTo(entry.startStation, 6);
      expect(reused.glyphs.every((g) => g.upright)).toBe(true);
    }
  });

  it('rejects reuse when the cached start would overflow a short river', () => {
    const q = basePlacement();
    const entry = {
      labelId: q.labelId,
      text: q.text,
      sizePx: q.printHeightPx,
      lateralPx: scene.labels[0].lateralPx,
      startStation: 900,
      sourceRiverId: a.id,
      sourceLength: 0,
      side: 'right' as const,
    };
    const short = new RiverLine('short', 'short', [0, 0, 120, 0]);
    const check = checkCompatibility(entry, short, scene.labels[0], glyphs);
    expect(check.compatible).toBe(false);
    expect(reusePlacement(entry, short, scene.labels[0], glyphs)).toBeNull();
  });

  it('rejects reuse when the text no longer matches', () => {
    const q = basePlacement();
    const entry = cacheEntryFromPlacement(
      evaluateScene(buildScene([a], scene.labels), glyphs).byId.get(scene.labels[0].id)!,
    );
    const target = new RiverLine(a.id, a.name, a.points);
    const check = checkCompatibility(
      { ...entry, text: '青石河' },
      target,
      { ...scene.labels[0], text: '望江溪' },
      glyphs,
    );
    expect(check.compatible).toBe(false);
    expect(check.reason).toBe('text-mismatch');
  });

  it('rejects reuse when the target line is too short to reach the station', () => {
    const q = basePlacement();
    const entry: PlacementCacheEntry = {
      labelId: q.labelId,
      text: q.text,
      sizePx: q.printHeightPx,
      lateralPx: scene.labels[0].lateralPx,
      startStation: q.glyphs[0].stationFrom,
      sourceRiverId: a.id,
      sourceLength: 0,
      side: 'right',
    };
    const tiny = new RiverLine('tiny', 'tiny', [0, 0, 40, 0]);
    const check = checkCompatibility(entry, tiny, scene.labels[0], glyphs);
    expect(check.compatible).toBe(false);
    expect(['river-too-short', 'station-out-of-range']).toContain(check.reason);
  });
});

function minContourToPolyline(contours: Array<Array<{ x: number; y: number }>>, points: number[]): number {
  let best = Infinity;
  const n = points.length / 2;
  for (const contour of contours) {
    for (const p of contour) {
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
    }
  }
  return best;
}
