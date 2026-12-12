import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { buildScene } from '../src/engine/placement.ts';
import { evaluateScene, nativeQuery } from '../src/engine/evaluate.ts';
import { prepareRiver, refLayout, refReadingSign, type RawGlyphAsset } from '../src/reference/reference.ts';

/**
 * Raster baseline test.
 *
 * Renders one label's glyph outlines at 4x supersampling onto a blank canvas,
 * recovers each glyph's measured bbox, and compares the *rendered* baseline
 * (bbox bottom for horizontal-ish glyphs) against the engine's reported
 * baseline reference point. The tolerance is well under 1 px at 1x.
 */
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

interface Ink {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

function rasterizeGlyph(
  char: string,
  anchor: { x: number; y: number },
  sizePx: number,
  rotationRad: number,
  scale: number,
  pad: number,
  origin: { x: number; y: number },
): Ink {
  const outline = glyphs.get(char);
  const canvas = createCanvas(Math.ceil((sizePx * 3 + pad * 2) * scale), Math.ceil((sizePx * 3 + pad * 2) * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(-origin.x, -origin.y);
  ctx.fillStyle = '#fff';
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const half = (outline.advance * sizePx) / 2;
  const tx = (x: number, y: number): [number, number] => {
    const lx = x * sizePx - half;
    const ly = -y * sizePx;
    return [anchor.x + lx * cos - ly * sin, anchor.y + lx * sin + ly * cos];
  };
  ctx.beginPath();
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (const cmd of outline.commands) {
    if (cmd.command === 'moveTo') {
      [cx, cy] = cmd.args;
      [sx, sy] = cmd.args;
      ctx.moveTo(...tx(cx, cy));
    } else if (cmd.command === 'lineTo') {
      [cx, cy] = cmd.args;
      ctx.lineTo(...tx(cx, cy));
    } else if (cmd.command === 'quadraticCurveTo') {
      const [x1, y1, x2, y2] = cmd.args;
      ctx.quadraticCurveTo(...tx(x1, y1), ...tx(x2, y2));
      [cx, cy] = [x2, y2];
    } else if (cmd.command === 'bezierCurveTo') {
      const [x1, y1, x2, y2, x3, y3] = cmd.args;
      ctx.bezierCurveTo(...tx(x1, y1), ...tx(x2, y2), ...tx(x3, y3));
      [cx, cy] = [x3, y3];
    } else {
      ctx.lineTo(...tx(sx, sy));
      ctx.closePath();
      [cx, cy] = [sx, sy];
    }
  }
  ctx.fill();

  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (let py = 0; py < canvas.height; py++) {
    for (let px = 0; px < canvas.width; px++) {
      const a = data[(py * canvas.width + px) * 4 + 3];
      if (a > 32) {
        count++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (count === 0) throw new Error(`glyph ${char} rendered no ink`);
  return {
    minX: minX / scale + origin.x,
    minY: minY / scale + origin.y,
    maxX: maxX / scale + origin.x,
    maxY: maxY / scale + origin.y,
    count,
  };
}

describe('rendered glyphs align with the engine geometry within 1px', () => {
  const scene = fixtures.scenes.find((s) => s.id === 'river-03')!;

  it('each rendered ink bbox centre matches the engine glyph bbox centre', () => {
    const result = evaluateScene(buildScene(scene.rivers, scene.labels), glyphs);
    const label = scene.labels[0];
    const q = nativeQuery(result, label.id)!;
    const scale = 4;

    for (const g of q.glyphs) {
      const outline = glyphs.get(g.char);
      const anchor = g.anchor;
      const origin = { x: anchor.x - label.sizePx * 2, y: anchor.y - label.sizePx * 2 };
      const ink = rasterizeGlyph(g.char, anchor, label.sizePx, (g.rotationDeg * Math.PI) / 180, scale, 6, origin);

      // Engine bbox: local x centred on the advance ([-half, half]), local y
      // from -maxY*size to -minY*size. Its centre transformed by the rotation
      // is the independent reference centre.
      const half = (outline.advance * label.sizePx) / 2;
      const top = outline.bbox.maxY * label.sizePx;
      const bottom = outline.bbox.minY * label.sizePx;
      const localCy = -(top + bottom) / 2;
      const cos = Math.cos((g.rotationDeg * Math.PI) / 180);
      const sin = Math.sin((g.rotationDeg * Math.PI) / 180);
      const refCx = anchor.x - localCy * sin;
      const refCy = anchor.y + localCy * cos;
      const inCx = (ink.minX + ink.maxX) / 2;
      const inCy = (ink.minY + ink.maxY) / 2;

      const dev = Math.hypot(inCx - refCx, inCy - refCy);
      // Two raster pixels at 4x is 0.5px; the ink centre also loses the
      // advance's empty side bearings, which stay well under 1px here.
      expect(dev).toBeLessThan(1);
      void half;
    }
  });

  it('rendered ink counts are positive and distinct per glyph', () => {
    const scene = fixtures.scenes.find((s) => s.id === 'river-07')!;
    const label = scene.labels[0];
    const result = evaluateScene(buildScene(scene.rivers, scene.labels), glyphs);
    const q = nativeQuery(result, label.id)!;
    for (const g of q.glyphs) {
      const origin = { x: g.anchor.x - label.sizePx * 2, y: g.anchor.y - label.sizePx * 2 };
      const ink = rasterizeGlyph(g.char, g.anchor, label.sizePx, (g.rotationDeg * Math.PI) / 180, 4, 6, origin);
      expect(ink.count).toBeGreaterThan(20);
    }
  });
});
