import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { RiverLine } from '../src/engine/polyline.ts';
import { layoutAtSize } from '../src/engine/placement.ts';
import { positionLabel } from '../src/engine/position.ts';
import type { RawGlyphAsset } from '../src/reference/reference.ts';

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
    labels: Array<{ id: string; riverId: string; text: string; sizePx: number; lateralPx: number; startStation: number }>;
  }>;
};

describe('bulk positioning kernel matches the object layout path', () => {
  const scenes = fixtures.scenes.filter((s) => s.kind === 'river' || s.kind === 'crossing' || s.kind === 'tributary');
  for (const scene of scenes) {
    it(`${scene.id}: anchors, stations, arcs and spans agree`, () => {
      for (const river of scene.rivers) {
        const line = new RiverLine(river.id, river.name, river.points);
        for (const label of scene.labels.filter((l) => l.riverId === river.id)) {
          const obj = layoutAtSize(line, label, glyphs, label.sizePx);
          const buf = positionLabel(line, label, glyphs);
          if (!obj) {
            expect(buf).toBeNull();
            continue;
          }
          expect(buf).not.toBeNull();
          const b = buf!;
          expect(b.count).toBe(obj.placement.glyphs.length);
          expect(b.sign).toBe(obj.placement.sign);
          for (let i = 0; i < b.count; i++) {
            const g = obj.placement.glyphs[i];
            expect(Math.abs(b.anchors[2 * i] - g.anchor.x)).toBeLessThan(1e-6);
            expect(Math.abs(b.anchors[2 * i + 1] - g.anchor.y)).toBeLessThan(1e-6);
            expect(Math.abs(b.stationFrom[i] - g.stationFrom)).toBeLessThan(1e-6);
            expect(Math.abs(b.stationTo[i] - g.stationTo)).toBeLessThan(1e-6);
            expect(Math.abs(b.arcFrom[i] - g.arcFrom)).toBeLessThan(1e-6);
            expect(Math.abs(b.arcTo[i] - g.arcTo)).toBeLessThan(1e-6);
            expect(Math.abs(b.rotationRad[i] - g.rotationRad)).toBeLessThan(1e-9);
            expect(Math.abs(b.baselineDeviationPx[i] - g.baselineDeviationPx)).toBeLessThan(1e-6);
            expect(b.upright[i]).toBe(g.upright ? 1 : 0);
            const kernelSegs = Array.from(
              b.spanSegment.subarray(b.spanOffset[i], b.spanOffset[i + 1]),
            ).sort((x, y) => x - y);
            const objSegs = g.spans.map((s) => s.segment).sort((x, y) => x - y);
            expect(kernelSegs).toEqual(objSegs);
          }
        }
      }
    });
  }
});
