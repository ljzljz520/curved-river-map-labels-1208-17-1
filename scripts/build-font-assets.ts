/**
 * Build-time asset generator: extracts the CJK glyph outlines used by the
 * built-in acceptance corpus from Noto Sans SC into a compact JSON asset.
 *
 * Font outline coordinates are normalised to em units (unitsPerEm = 1) and
 * kept in font space (y up). Runtime code flips/scales into screen space.
 *
 * Run: node --experimental-strip-types scripts/build-font-assets.ts
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME_CORPUS } from './name-corpus.ts';

const require = createRequire(import.meta.url);
const fontkit = require('fontkit') as typeof import('fontkit');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const srcFont = resolve(root, 'assets/fonts/NotoSansSC-subset-src.otf');
const outFile = resolve(root, 'src/generated/glyphs.json');

const font = fontkit.openSync(srcFont);
const upem = font.unitsPerEm;

const chars = Array.from(new Set(NAME_CORPUS.flatMap((name) => Array.from(name)))).sort((a, b) =>
  a.codePointAt(0)! - b.codePointAt(0)!,
);

type Cmd =
  | ['M', number, number]
  | ['L', number, number]
  | ['Q', number, number, number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

const round = (n: number) => Math.round(n * 1000) / 1000;
/** Normalise raw font-unit outline coordinates to em units (upem = 1). */
const em = (n: number) => round(n / upem);

const glyphs: Record<
  string,
  { cp: number; advance: number; bbox: { minX: number; minY: number; maxX: number; maxY: number }; commands: Cmd[] }
> = {};

for (const ch of chars) {
  const cp = ch.codePointAt(0)!;
  const g = font.glyphForCodePoint(cp);
  if (!g || g.id === 0) throw new Error(`missing glyph for ${ch} U+${cp.toString(16)}`);
  const path = g.path;
  const commands: Cmd[] = [];
  for (const cmd of path.commands) {
    if (cmd.command === 'moveTo') commands.push(['M', em(cmd.args[0]), em(cmd.args[1])]);
    else if (cmd.command === 'lineTo') commands.push(['L', em(cmd.args[0]), em(cmd.args[1])]);
    else if (cmd.command === 'quadraticCurveTo')
      commands.push(['Q', em(cmd.args[0]), em(cmd.args[1]), em(cmd.args[2]), em(cmd.args[3])]);
    else if (cmd.command === 'bezierCurveTo')
      commands.push([
        'C',
        em(cmd.args[0]),
        em(cmd.args[1]),
        em(cmd.args[2]),
        em(cmd.args[3]),
        em(cmd.args[4]),
        em(cmd.args[5]),
      ]);
    else if (cmd.command === 'closePath') commands.push(['Z']);
  }
  const bbox = path.bbox;
  glyphs[ch] = {
    cp,
    advance: round(g.advanceWidth / upem),
    bbox: {
      minX: round(bbox.minX / upem),
      minY: round(bbox.minY / upem),
      maxX: round(bbox.maxX / upem),
      maxY: round(bbox.maxY / upem),
    },
    commands,
  };
}

const payload = {
  family: font.familyName,
  unitsPerEm: upem,
  ascent: font.ascent / upem,
  descent: font.descent / upem,
  glyphs,
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(payload));
console.log(
  `wrote ${Object.keys(glyphs).length} glyphs (${(JSON.stringify(payload).length / 1024).toFixed(1)} KiB) -> ${outFile}`,
);
