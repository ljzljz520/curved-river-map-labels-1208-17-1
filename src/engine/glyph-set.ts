import type { GlyphCommand, GlyphOutline, FontMetrics } from './geom.ts';
import type { RawGlyphAsset } from '../reference/reference.ts';

/**
 * Real CJK outlines (em-normalised, y-up) used both by the canvas renderer and
 * by the engine's clearance code, so geometry never disagrees between systems.
 */
export class GlyphSet {
  readonly metrics: FontMetrics;
  private readonly glyphs: Map<string, GlyphOutline>;

  constructor(asset: RawGlyphAsset) {
    this.metrics = {
      family: asset.family,
      unitsPerEm: asset.unitsPerEm,
      ascent: asset.ascent,
      descent: asset.descent,
    };
    this.glyphs = new Map();
    for (const [ch, g] of Object.entries(asset.glyphs)) {
      const commands: GlyphCommand[] = g.commands.map((c) => {
        switch (c[0]) {
          case 'M':
            return { command: 'moveTo', args: [c[1], c[2]] } as const;
          case 'L':
            return { command: 'lineTo', args: [c[1], c[2]] } as const;
          case 'Q':
            return { command: 'quadraticCurveTo', args: [c[1], c[2], c[3], c[4]] } as const;
          case 'C':
            return { command: 'bezierCurveTo', args: [c[1], c[2], c[3], c[4], c[5], c[6]] } as const;
          default:
            return { command: 'closePath', args: [] } as const;
        }
      });
      this.glyphs.set(ch, { cp: g.cp, char: ch, commands, bbox: g.bbox, advance: g.advance });
    }
  }

  static parse(json: string): GlyphSet {
    return new GlyphSet(JSON.parse(json) as RawGlyphAsset);
  }

  get(char: string): GlyphOutline {
    const g = this.glyphs.get(char);
    if (!g) throw new Error(`glyph not in asset: ${char}`);
    return g;
  }

  has(char: string): boolean {
    return this.glyphs.has(char);
  }

  get size(): number {
    return this.glyphs.size;
  }

  charList(): string[] {
    return [...this.glyphs.keys()];
  }
}
