/**
 * Canvas renderer for the typesetting desk.
 *
 * Rivers are drawn from their stored vertex order (so reversal is visible),
 * glyphs are filled from the same real outlines the engine measured, and each
 * printable glyph carries its advance quad. The reading arrow shows which way
 * the text runs, which is invariant under one-click reversal.
 */
import type { GlyphSet } from '../src/engine/glyph-set.ts';
import type { SceneResult, LabelPlacement } from '../src/engine/placement.ts';
import { readingStart, readingEnd } from '../src/engine/reading.ts';

export interface Viewport {
  width: number;
  height: number;
  dpr: number;
}

export interface RenderOptions {
  showQuads?: boolean;
  showGhosts?: boolean;
  showReadingArrow?: boolean;
  selectedLabelId?: string | null;
  hoverLabelId?: string | null;
}

export function drawScene(
  ctx: CanvasRenderingContext2D,
  result: SceneResult,
  glyphs: GlyphSet,
  viewport: Viewport,
  options: RenderOptions = {},
): void {
  const { width, height, dpr } = viewport;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  // Background grid.
  ctx.fillStyle = '#0d1b24';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 0; x < width; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 0; y < height; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Rivers.
  for (const river of result.scene.rivers) {
    drawRiver(ctx, river.id, river.line.points, options.showReadingArrow ?? true);
  }

  // Ghosts for hidden labels.
  if (options.showGhosts ?? true) {
    for (const label of result.labels) {
      if (!label.visible) drawGhost(ctx, label, glyphs);
    }
  }

  // Glyphs.
  for (const label of result.labels) {
    if (!label.visible) continue;
    const selected =
      options.selectedLabelId === label.labelId || options.hoverLabelId === label.labelId;
    for (const g of label.glyphs) {
      drawGlyph(ctx, glyphs, g, selected ? '#ffe08a' : '#f5f7fa');
      if (options.showQuads) {
        ctx.beginPath();
        ctx.strokeStyle = selected ? 'rgba(255,224,138,0.9)' : 'rgba(94,234,212,0.45)';
        ctx.lineWidth = 1;
        ctx.moveTo(g.quad[0].x, g.quad[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(g.quad[i].x, g.quad[i].y);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.fillStyle = 'rgba(255,224,138,0.9)';
        ctx.arc(g.anchor.x, g.anchor.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Reading-direction arrows per river.
  if (options.showReadingArrow ?? true) {
    for (const river of result.scene.rivers) {
      const a = readingStart(river.line);
      const b = readingEnd(river.line);
      drawArrow(ctx, a, b);
    }
  }
  ctx.restore();
}

function drawRiver(
  ctx: CanvasRenderingContext2D,
  id: string,
  points: Float64Array,
  _arrow: boolean,
): void {
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.strokeStyle = id.includes('shared') || id.includes('old') ? '#f59e0b' : '#5eead4';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  // Vertex order markers: first vertex solid, last hollow.
  const n = points.length / 2;
  ctx.fillStyle = '#5eead4';
  ctx.beginPath();
  ctx.arc(points[0], points[1], 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.strokeStyle = '#5eead4';
  ctx.lineWidth = 1.5;
  ctx.arc(points[2 * (n - 1)], points[2 * (n - 1) + 1], 3.2, 0, Math.PI * 2);
  ctx.stroke();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number },
  b: { x: number; y: number },
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const size = 9;
  const tipX = midX + ux * size;
  const tipY = midY + uy * size;
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(245, 247, 250, 0.55)';
  ctx.fillStyle = 'rgba(245, 247, 250, 0.55)';
  ctx.lineWidth = 1.2;
  ctx.moveTo(midX - ux * size, midY - uy * size);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - ux * size * 0.6 - uy * size * 0.4, tipY - uy * size * 0.6 + ux * size * 0.4);
  ctx.lineTo(tipX - ux * size * 0.6 + uy * size * 0.4, tipY - uy * size * 0.6 - ux * size * 0.4);
  ctx.closePath();
  ctx.fill();
}

function drawGlyph(
  ctx: CanvasRenderingContext2D,
  glyphs: GlyphSet,
  g: LabelPlacement['glyphs'][number],
  color: string,
): void {
  const outline = glyphs.get(g.char);
  const cos = Math.cos(g.rotationRad);
  const sin = Math.sin(g.rotationRad);
  const scale = g.sizePx;
  const half = (outline.advance * scale) / 2;
  const transform = (x: number, y: number): [number, number] => {
    // Anchor is the advance midpoint; shift the pen origin back by half an
    // advance so the glyph's advance box is centred on the anchor.
    const lx = x * scale - half;
    const ly = -y * scale;
    return [g.anchor.x + lx * cos - ly * sin, g.anchor.y + lx * sin + ly * cos];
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
      const [px, py] = transform(cx, cy);
      ctx.moveTo(px, py);
    } else if (cmd.command === 'lineTo') {
      [cx, cy] = cmd.args;
      const [px, py] = transform(cx, cy);
      ctx.lineTo(px, py);
    } else if (cmd.command === 'quadraticCurveTo') {
      const [x1, y1, x2, y2] = cmd.args;
      // Affine maps preserve quadratic Béziers, so transforming the control
      // point is exact: the drawn curve equals the measured outline.
      const [bx, by] = transform(x1, y1);
      const [dx, dy] = transform(x2, y2);
      ctx.quadraticCurveTo(bx, by, dx, dy);
      [cx, cy] = [x2, y2];
    } else if (cmd.command === 'bezierCurveTo') {
      const [x1, y1, x2, y2, x3, y3] = cmd.args;
      const [bx, by] = transform(x1, y1);
      const [cx2, cy2] = transform(x2, y2);
      const [dx, dy] = transform(x3, y3);
      ctx.bezierCurveTo(bx, by, cx2, cy2, dx, dy);
      [cx, cy] = [x3, y3];
    } else {
      const [px, py] = transform(sx, sy);
      ctx.lineTo(px, py);
      ctx.closePath();
      cx = sx;
      cy = sy;
    }
  }
  ctx.fillStyle = color;
  ctx.fill();
}

function drawGhost(
  ctx: CanvasRenderingContext2D,
  label: LabelPlacement,
  glyphs: GlyphSet,
): void {
  // Dashed boxes at the blocked position, never filled glyphs.
  ctx.save();
  ctx.setLineDash([4, 4]);
  for (const g of label.glyphs) {
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.moveTo(g.quad[0].x, g.quad[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(g.quad[i].x, g.quad[i].y);
    ctx.closePath();
    ctx.stroke();
  }
  const c = label.center;
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(248, 113, 113, 0.9)';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(`被挡：${label.text}`, c.x + 8, c.y - 8);
  void glyphs;
  ctx.restore();
}

/** Nearest label id to a world point, or null. */
export function pickLabel(
  result: SceneResult,
  x: number,
  y: number,
  radius = 14,
): LabelPlacement | null {
  let best: LabelPlacement | null = null;
  let bestD = radius;
  for (const label of result.labels) {
    for (const g of label.glyphs) {
      const d = Math.hypot(g.anchor.x - x, g.anchor.y - y);
      if (d < bestD) {
        bestD = d;
        best = label;
      }
    }
  }
  return best;
}
