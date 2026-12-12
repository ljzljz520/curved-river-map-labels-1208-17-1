export interface Vec2 {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type GlyphCommand =
  | { command: 'moveTo'; args: [number, number] }
  | { command: 'lineTo'; args: [number, number] }
  | { command: 'quadraticCurveTo'; args: [number, number, number, number] }
  | { command: 'bezierCurveTo'; args: [number, number, number, number, number, number] }
  | { command: 'closePath'; args: [] };

/**
 * A glyph outline in font units (y up, origin at advance baseline).
 * Consumers scale by pointsPerUnit / unitsPerEm into screen space.
 */
export interface GlyphOutline {
  cp: number;
  char: string;
  commands: GlyphCommand[];
  bbox: Bounds;
  advance: number;
}

export interface FontMetrics {
  family: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
}
