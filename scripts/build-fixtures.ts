/**
 * Deterministic acceptance-corpus generator.
 *
 * Produces 40 river segments (each with ≥3 bends), a tributary pair on
 * opposite banks sharing a name, a confluence scene and a set of interaction
 * scenes. Every label's human baseline glyph slots are computed by the
 * independent reference walker (src/reference/reference.ts), NOT by the
 * engine, and frozen into src/generated/fixtures.json.
 *
 * Run: node --experimental-strip-types scripts/build-fixtures.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RIVER_NAMES, TRIBUTARY_NAMES, CONFLUENCE_NAME, CONFLUENCE_ALIAS } from './name-corpus.ts';
import {
  glyphContours,
  prepareRiver,
  refLayout,
  refReadingSign,
  refSampleAt,
  type RawGlyphAsset,
} from '../src/reference/reference.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const glyphAsset = JSON.parse(
  readFileSync(resolve(root, 'src/generated/glyphs.json'), 'utf8'),
) as RawGlyphAsset;

/* Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface BendSpec {
  x0: number;
  y0: number;
  heading: number;
  length: number;
  bends: number;
  amplitude: number;
  seed: number;
}

/**
 * Build a river that genuinely meanders: headings are perturbed alternately
 * so the polyline has the requested number of inflection points, each strong
 * enough to change direction noticeably.
 */
function meander(spec: BendSpec): number[] {
  const rand = rng(spec.seed);
  const points: number[] = [];
  let x = spec.x0;
  let y = spec.y0;
  let heading = spec.heading;
  points.push(x, y);
  const per = spec.length / spec.bends;
  for (let b = 0; b < spec.bends; b++) {
    const sign = b % 2 === 0 ? 1 : -1;
    const swing = spec.amplitude * (0.6 + 0.8 * rand());
    heading += sign * swing;
    // Each bend is made of two vertices for a smooth crest.
    for (let k = 1; k <= 2; k++) {
      const seg = per / 2;
      heading += sign * swing * 0.35;
      x += Math.cos(heading) * seg;
      y += Math.sin(heading) * seg;
      points.push(x, y);
    }
  }
  return points;
}

interface FixtureLabel {
  id: string;
  riverId: string;
  text: string;
  sizePx: number;
  lateralPx: number;
  startStation: number;
  mandatory?: boolean;
  minSizePx?: number;
}

interface FixtureRiver {
  id: string;
  name: string;
  points: number[];
}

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
  spans: Array<{ segment: number; tFrom: number; tTo: number; stationFrom: number; stationTo: number; arcFrom: number; arcTo: number }>;
}

interface FixtureScene {
  id: string;
  title: string;
  kind: 'river' | 'tributary' | 'confluence' | 'crossing';
  viewport: { width: number; height: number };
  rivers: FixtureRiver[];
  labels: FixtureLabel[];
  expected: Record<string, { sign: 1 | -1; printHeightPx: number; glyphs: ExpectedGlyph[] }>;
  /** Reverse-order river point arrays, for the reversal check. */
  reversed: Record<string, number[]>;
  notes?: string[];
}

const FIXED_SIZES = [18, 20, 22, 24, 26, 28, 30, 32];
const LATERALS = [-34, -30, -26, 26, 30, 34];

function expectedFor(
  points: number[],
  text: string,
  sizePx: number,
  lateralPx: number,
  startStation: number,
): { sign: 1 | -1; printHeightPx: number; glyphs: ExpectedGlyph[] } {
  const chars = Array.from(text);
  const advances = chars.map((ch) => glyphAsset.glyphs[ch].advance * sizePx);
  const ref = refLayout({ points, chars, advances, lateralPx, startStation });
  return {
    sign: refReadingSign(prepareRiver(points)),
    printHeightPx: sizePx,
    glyphs: ref.map((g) => ({
      index: g.index,
      char: g.char,
      stationFrom: g.stationFrom,
      stationTo: g.stationTo,
      centerStation: g.centerStation,
      anchor: g.anchor,
      baselineStart: g.baselineStart,
      baselineEnd: g.baselineEnd,
      rotationDeg: g.rotationDeg,
      baselineDeviationPx: g.baselineDeviationPx,
      upright: g.upright,
      arcFrom: g.arcFrom,
      arcTo: g.arcTo,
      spans: g.spans,
    })),
  };
}

const scenes: FixtureScene[] = [];

/* ---- 40 single-river scenes with human baselines. ---- */
for (let i = 0; i < 40; i++) {
  const id = `river-${String(i + 1).padStart(2, '0')}`;
  const name = RIVER_NAMES[i % RIVER_NAMES.length];
  const seed = 1000 + i * 37;
  const rand = rng(seed);
  const width = 980;
  const height = 420;
  const points = meander({
    x0: 60,
    y0: 80 + rand() * 60,
    heading: (rand() - 0.5) * 0.12,
    length: width - 140,
    bends: 3 + (i % 4),
    amplitude: 0.32 + 0.25 * rand(),
    seed,
  });
  // Vertically re-centre so labels fit inside the viewport.
  const ys = points.filter((_, k) => k % 2 === 1);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const shift = (height - (maxY - minY)) / 2 - minY;
  for (let k = 1; k < points.length; k += 2) points[k] += shift;

  const line = prepareRiver(points);
  const text = name;
  const sizePx = FIXED_SIZES[i % FIXED_SIZES.length];
  const chars = Array.from(text);
  const advances = chars.map((ch) => glyphAsset.glyphs[ch].advance * sizePx);
  const total = advances.reduce((a, b) => a + b, 0);
  const margin = (line.length - total) * (0.25 + 0.4 * rand());
  const startStation = Math.max(0, Math.min(line.length - total, margin));
  const lateralPx = LATERALS[i % LATERALS.length];

  const label: FixtureLabel = {
    id: `${id}-label`,
    riverId: id,
    text,
    sizePx,
    lateralPx,
    startStation: Math.round(startStation * 1000) / 1000,
  };

  scenes.push({
    id,
    title: `河段 ${i + 1} · ${text}`,
    kind: 'river',
    viewport: { width, height },
    rivers: [{ id, name, points }],
    labels: [label],
    expected: {
      [label.id]: expectedFor(points, text, sizePx, lateralPx, label.startStation),
    },
    reversed: { [id]: reverseArray(points) },
  });
}

/* ---- Two tributaries on opposite banks sharing one name. ---- */
{
  const width = 980;
  const height = 660;
  const mainPoints = meander({
    x0: 60,
    y0: 330,
    heading: 0,
    length: width - 140,
    bends: 4,
    amplitude: 0.12,
    seed: 4242,
  });
  const mainLine = prepareRiver(mainPoints);

  const northJunction = refSampleAt(mainLine, mainLine.length * 0.28);
  const southJunction = refSampleAt(mainLine, mainLine.length * 0.66);

  const northPoints = meander({
    x0: northJunction.x,
    y0: northJunction.y,
    heading: -Math.PI * 0.72,
    length: 220,
    bends: 2,
    amplitude: 0.16,
    seed: 4247,
  });
  const southPoints = meander({
    x0: southJunction.x,
    y0: southJunction.y,
    heading: Math.PI * 0.24,
    length: 220,
    bends: 2,
    amplitude: 0.16,
    seed: 4251,
  });

  const northLine = prepareRiver(northPoints);
  const southLine = prepareRiver(southPoints);

  const mainLabel: FixtureLabel = {
    id: 'tributary-main-label',
    riverId: 'tributary-main',
    text: '望江溪',
    sizePx: 22,
    lateralPx: -26,
    startStation: Math.round(mainLine.length * 0.42 * 1000) / 1000,
  };
  // Both tributaries carry the same name. The north branch reads leftwards
  // (its far tip is the leftmost point) and the south branch rightwards, so
  // the same name is anchored from opposite ends of each line.
  const northLabel: FixtureLabel = {
    id: 'tributary-north-label',
    riverId: 'tributary-north',
    text: CONFLUENCE_NAME,
    sizePx: 20,
    lateralPx: -20,
    startStation: 14,
  };
  const southTotal = 3 * 20;
  const southLabel: FixtureLabel = {
    id: 'tributary-south-label',
    riverId: 'tributary-south',
    text: CONFLUENCE_NAME,
    sizePx: 20,
    lateralPx: -20,
    startStation: Math.round((southLine.length - southTotal - 14) * 1000) / 1000,
  };
  scenes.push({
    id: 'tributary-pair',
    title: '同名支流 · 两岸各贴各线',
    kind: 'tributary',
    viewport: { width, height },
    rivers: [
      { id: 'tributary-main', name: '望江溪', points: mainPoints },
      { id: 'tributary-north', name: CONFLUENCE_NAME, points: northPoints },
      { id: 'tributary-south', name: CONFLUENCE_NAME, points: southPoints },
    ],
    labels: [mainLabel, northLabel, southLabel],
    expected: {
      [mainLabel.id]: expectedFor(mainPoints, mainLabel.text, mainLabel.sizePx, mainLabel.lateralPx, mainLabel.startStation),
      [northLabel.id]: expectedFor(northPoints, northLabel.text, northLabel.sizePx, northLabel.lateralPx, northLabel.startStation),
      [southLabel.id]: expectedFor(southPoints, southLabel.text, southLabel.sizePx, southLabel.lateralPx, southLabel.startStation),
    },
    reversed: {
      'tributary-main': reverseArray(mainPoints),
      'tributary-north': reverseArray(northPoints),
      'tributary-south': reverseArray(southPoints),
    },
    notes: ['the two tributaries carry the same name but must not swap banks'],
  });
}

/* ---- Confluence scene: two names share one coincident stretch. ---- */
{
  const width = 980;
  const height = 660;
  const mainPoints = meander({
    x0: 60,
    y0: 300,
    heading: 0.02,
    length: width - 140,
    bends: 4,
    amplitude: 0.2,
    seed: 777,
  });
  const mainLine = prepareRiver(mainPoints);
  const sharedStartS = mainLine.length * 0.6;

  // Old channel: the final 40% of the main river, sampled at distinct
  // vertices but in exactly the same positions, so the two names share the
  // channel geometrically.
  const sharedPoints: number[] = [];
  for (let s = sharedStartS; s <= mainLine.length + 1e-9; s += 5) {
    const p = refSampleAt(mainLine, Math.min(s, mainLine.length));
    sharedPoints.push(p.x, p.y);
  }
  const sharedEnd = refSampleAt(mainLine, mainLine.length);
  sharedPoints.push(sharedEnd.x, sharedEnd.y);

  const mainLabel: FixtureLabel = {
    id: 'confluence-visible-label',
    riverId: 'confluence-main',
    text: CONFLUENCE_NAME,
    sizePx: 26,
    lateralPx: -24,
    startStation: Math.round((sharedStartS + 30) * 1000) / 1000,
    mandatory: true,
    priority: 10,
    minSizePx: 9,
  };
  const aliasLabel: FixtureLabel = {
    id: 'confluence-alias-label',
    riverId: 'confluence-old',
    text: CONFLUENCE_ALIAS,
    sizePx: 26,
    lateralPx: -24,
    startStation: 30,
    mandatory: false,
    priority: 0,
  };
  scenes.push({
    id: 'confluence',
    title: '汇流口 · 共享河段的两名互斥',
    kind: 'confluence',
    viewport: { width, height },
    rivers: [
      { id: 'confluence-main', name: CONFLUENCE_NAME, points: mainPoints },
      { id: 'confluence-old', name: CONFLUENCE_NAME, points: sharedPoints },
    ],
    labels: [mainLabel, aliasLabel],
    expected: {
      [mainLabel.id]: expectedFor(mainPoints, mainLabel.text, mainLabel.sizePx, mainLabel.lateralPx, mainLabel.startStation),
      [aliasLabel.id]: expectedFor(sharedPoints, aliasLabel.text, aliasLabel.sizePx, aliasLabel.lateralPx, aliasLabel.startStation),
    },
    reversed: {
      'confluence-main': reverseArray(mainPoints),
      'confluence-old': reverseArray(sharedPoints),
    },
    notes: ['the two names share one coincident stretch; only the mandatory one prints'],
  });
}

/* ---- Crossing scene: mandatory label limited by a nearby river. ---- */
{
  const width = 980;
  const height = 560;
  const a: number[] = [
    60, 190, 200, 176, 340, 210, 480, 186, 620, 214, 760, 182, 900, 206,
  ];
  const b: number[] = [
    60, 232, 200, 246, 340, 226, 480, 252, 620, 228, 760, 250, 900, 230,
  ];
  const labelA: FixtureLabel = {
    id: 'crossing-mandatory-label',
    riverId: 'crossing-a',
    text: '清溪河',
    sizePx: 34,
    lateralPx: 20,
    startStation: 300,
    mandatory: true,
    priority: 10,
    minSizePx: 8,
  };
  const labelB: FixtureLabel = {
    id: 'crossing-hidden-label',
    riverId: 'crossing-b',
    text: '青石河',
    sizePx: 24,
    lateralPx: -14,
    startStation: 310,
    priority: 0,
  };
  scenes.push({
    id: 'crossing',
    title: '跨区掠线 · 必显名与被挡名',
    kind: 'crossing',
    viewport: { width, height },
    rivers: [
      { id: 'crossing-a', name: '清溪河', points: a },
      { id: 'crossing-b', name: '青石河', points: b },
    ],
    labels: [labelA, labelB],
    expected: {
      [labelA.id]: expectedFor(a, labelA.text, labelA.sizePx, labelA.lateralPx, labelA.startStation),
      [labelB.id]: expectedFor(b, labelB.text, labelB.sizePx, labelB.lateralPx, labelB.startStation),
    },
    reversed: { 'crossing-a': reverseArray(a), 'crossing-b': reverseArray(b) },
    notes: ['mandatory label reports a clearance-limited print height and a blocked name'],
  });
}

/* ---- Interactive scene: drag the alias across rivers. ---- */
{
  const width = 980;
  const height = 640;
  const seed = 31337;
  const a = meander({ x0: 80, y0: 180, heading: 0.03, length: 800, bends: 4, amplitude: 0.27, seed });
  const b = meander({ x0: 110, y0: 430, heading: -0.02, length: 800, bends: 4, amplitude: 0.24, seed: seed + 9 });
  const dragLabel: FixtureLabel = {
    id: 'drag-label',
    riverId: 'drag-a',
    text: '望江溪',
    sizePx: 24,
    lateralPx: 28,
    startStation: 120,
  };
  scenes.push({
    id: 'interactive',
    title: '跨区拖动 · 仅复用相容摆位',
    kind: 'crossing',
    viewport: { width, height },
    rivers: [
      { id: 'drag-a', name: '望江溪', points: a },
      { id: 'drag-b', name: '月牙湾', points: b },
    ],
    labels: [dragLabel],
    expected: {
      [dragLabel.id]: expectedFor(a, dragLabel.text, dragLabel.sizePx, dragLabel.lateralPx, dragLabel.startStation),
    },
    reversed: { 'drag-a': reverseArray(a), 'drag-b': reverseArray(b) },
    notes: ['drop target prompts reuse only when geometry still matches the new river'],
  });
}

function reverseArray(points: number[]): number[] {
  const out: number[] = [];
  for (let i = points.length / 2 - 1; i >= 0; i--) out.push(points[2 * i], points[2 * i + 1]);
  return out;
}

const outDir = resolve(root, 'src/generated');
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, 'fixtures.json');
writeFileSync(outFile, JSON.stringify({ glyphAsset: 'glyphs.json', scenes }, null, 0));
console.log(`wrote ${scenes.length} scenes -> ${outFile}`);
console.log(
  `sizes: ${scenes.map((s) => `${s.id}:${Object.keys(s.expected).length}L/${s.rivers.length}R`).join(' ')}`,
);

// Reference sanity: contour distance for the first scene's first glyph.
{
  const scene = scenes[0];
  const river = prepareRiver(scene.rivers[0].points);
  const label = scene.labels[0];
  const exp = scene.expected[label.id];
  const g = exp.glyphs[0];
  const contours = glyphContours(glyphAsset, g.char, g.anchor, label.sizePx, (g.rotationDeg * Math.PI) / 180, glyphAsset.glyphs[g.char].advance * label.sizePx);
  let nearest = Infinity;
  for (const c of contours) for (const p of c) {
    for (let i = 0; i < river.segmentCount; i++) {
      const ax = river.points[2 * i];
      const ay = river.points[2 * i + 1];
      const bx = river.points[2 * i + 2];
      const by = river.points[2 * i + 3];
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((p.x - ax) * dx + (p.y - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(p.x - (ax + dx * t), p.y - (ay + dy * t));
      if (d < nearest) nearest = d;
    }
  }
  console.log(`reference contour-to-river distance (scene 1 glyph 1): ${nearest.toFixed(3)} px`);
}
