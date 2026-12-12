/**
 * Performance workload and baselines.
 *
 * Workload: 60,000 rivers × 96 segments, one 4-glyph label per river
 * (240,000 glyphs). The fast path calls the production kernel
 * (src/engine/position.ts) on real RiverLine objects — the same code the map
 * worker uses. The baseline is the literal "walk the river once per glyph"
 * approach: rebuild the length table and walk segments for every glyph, then
 * walk again for its spans. Both emit identical anchors, stations, arcs and
 * covered segment indices.
 */
import { RiverLine } from '../src/engine/polyline.ts';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { positionLabel } from '../src/engine/position.ts';
import type { LabelSpec } from '../src/engine/placement.ts';
import type { RawGlyphAsset } from '../src/reference/reference.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const RIVER_COUNT = 60_000;
export const RIVER_SEGMENTS = 96;
export const LABEL_TEXT = '清溪河';
export const LABEL_SIZE = 16;
const LATERAL = 18;

const asset = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/generated/glyphs.json'), 'utf8'),
) as RawGlyphAsset;
export const glyphSet = new GlyphSet(asset);
const ADV = Array.from(LABEL_TEXT).map((c) => asset.glyphs[c].advance * LABEL_SIZE);
const LABEL_WIDTH = ADV.reduce((a, b) => a + b, 0);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorkloadShard {
  from: number;
  to: number;
  rivers: RiverLine[];
  labels: LabelSpec[];
}

export function generateShard(from: number, to: number): WorkloadShard {
  const rivers: RiverLine[] = new Array(to - from);
  const labels: LabelSpec[] = new Array(to - from);
  for (let i = from; i < to; i++) {
    const r = mulberry32(0xbeef + i * 2654435761);
    const pts = new Float64Array((RIVER_SEGMENTS + 1) * 2);
    let x = 0;
    let y = 0;
    let h = 0;
    for (let k = 1; k <= RIVER_SEGMENTS; k++) {
      h += (k % 12 < 6 ? 1 : -1) * (0.35 + r() * 0.1);
      x += Math.cos(h) * 8;
      y += Math.sin(h) * 5;
      pts[2 * k] = x;
      pts[2 * k + 1] = y;
    }
    const line = new RiverLine(`r${i}`, LABEL_TEXT, pts);
    const target = (0.15 + ((i * 37) % 50) / 100) * line.length;
    const start = Math.max(0, Math.min(line.length - LABEL_WIDTH, target));
    rivers[i - from] = line;
    labels[i - from] = {
      id: `r${i}-label`,
      riverId: `r${i}`,
      text: LABEL_TEXT,
      sizePx: LABEL_SIZE,
      lateralPx: (i % 2 === 0 ? 1 : -1) * LATERAL,
      startStation: start,
    };
  }
  return { from, to, rivers, labels };
}

export interface PassResult {
  checksum: number;
  glyphs: number;
  spans: number;
  spanChecksum: number;
}

/* ------------------------------------------------------------------ */
/* Fast path: production kernel.                                      */
/* ------------------------------------------------------------------ */

export function fastPass(shard: WorkloadShard): PassResult {
  let checksum = 0;
  let glyphs = 0;
  let spans = 0;
  let spanChecksum = 0;
  const { rivers, labels } = shard;
  for (let i = 0; i < rivers.length; i++) {
    const buf = positionLabel(rivers[i], labels[i], glyphSet);
    if (!buf) continue;
    for (let g = 0; g < buf.count; g++) {
      checksum += buf.anchors[2 * g] + buf.anchors[2 * g + 1];
      glyphs++;
      for (let k = buf.spanOffset[g]; k < buf.spanOffset[g + 1]; k++) {
        spans++;
        spanChecksum += buf.spanSegment[k];
      }
    }
  }
  return { checksum, glyphs, spans, spanChecksum };
}

/* ------------------------------------------------------------------ */
/* Naive per-glyph baseline.                                          */
/* ------------------------------------------------------------------ */

export function naiveBaseline(shard: WorkloadShard): PassResult {
  let checksum = 0;
  let glyphs = 0;
  let spans = 0;
  let spanChecksum = 0;
  const { rivers, labels } = shard;

  for (let ri = 0; ri < rivers.length; ri++) {
    const line = rivers[ri];
    const pts = line.points;
    const nPoints = pts.length / 2;
    const spec = labels[ri];
    const lat = spec.lateralPx;

    for (let g = 0; g < ADV.length; g++) {
      // 1. Recompute the river length from scratch for this glyph.
      let L = 0;
      for (let k = 0; k < nPoints - 1; k++) {
        L += Math.hypot(pts[2 * k + 2] - pts[2 * k], pts[2 * k + 3] - pts[2 * k + 1]);
      }
      const start = Math.min(L - LABEL_WIDTH, spec.startStation);
      const a = start + g * LABEL_SIZE;
      const b = a + ADV[g];
      const mid = (a + b) / 2;
      const sign = pts[2 * (nPoints - 1)] - pts[0] >= 0 ? 1 : -1;
      const geomMid = sign > 0 ? mid : L - mid;

      // 2. Walk every segment to reach the glyph centre.
      let rem = geomMid;
      let i = 0;
      let seg = 0;
      let t = 0;
      for (let k = 0; k < nPoints - 1; k++) {
        const dx = pts[2 * k + 2] - pts[2 * k];
        const dy = pts[2 * k + 3] - pts[2 * k + 1];
        const len = Math.hypot(dx, dy);
        if (rem <= len) {
          i = k;
          seg = len;
          t = len > 0 ? rem / len : 0;
          break;
        }
        rem -= len;
        if (k === nPoints - 2) {
          i = k;
          seg = len;
          t = 1;
        }
      }
      const dx = pts[2 * i + 2] - pts[2 * i];
      const dy = pts[2 * i + 3] - pts[2 * i + 1];
      const inv = seg > 0 ? 1 / seg : 0;
      const tx = dx * inv * sign;
      const ty = dy * inv * sign;
      const x = pts[2 * i] + dx * t;
      const y = pts[2 * i + 1] + dy * t;
      checksum += x - ty * lat + (y + tx * lat);
      glyphs++;

      // 3. Walk every segment again for covered spans.
      const gFrom = sign > 0 ? a : L - a;
      const gTo = sign > 0 ? b : L - b;
      const lo = Math.min(gFrom, gTo);
      const hi = Math.max(gFrom, gTo);
      let cum = 0;
      for (let k = 0; k < nPoints - 1; k++) {
        const len = Math.hypot(pts[2 * k + 2] - pts[2 * k], pts[2 * k + 3] - pts[2 * k + 1]);
        const next = cum + len;
        if (next <= lo) {
          cum = next;
          continue;
        }
        if (cum >= hi) break;
        if (len > 0) {
          spans++;
          spanChecksum += k;
        }
        cum = next;
      }
    }
  }
  return { checksum, glyphs, spans, spanChecksum };
}

export interface BenchResult {
  rivers: number;
  glyphs: number;
  spans: number;
  poolMs: number;
  poolColdStartMs: number;
  poolWithGenMs: number;
  singleThreadMs: number;
  naiveMs: number;
  parallelSpeedup: number;
  speedup: number;
  speedupAlgorithm: number;
  speedupWithGen: number;
  workers: number;
  checksumMatch: boolean;
  passed900ms: boolean;
  passed4x: boolean;
}
