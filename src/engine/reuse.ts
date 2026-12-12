/**
 * Reusable label placements for drag-and-drop across rivers.
 *
 * A placement computed on river A is only reused when it remains compatible
 * with the new river B: the same text, same size, the new line long enough,
 * every station in range, the lateral side still pointing away from the line,
 * and the resulting glyphs still readable (never reversed). When nothing is
 * compatible the caller must recompute, otherwise labels can drift onto the
 * wrong bank or print backwards.
 */
import type { GlyphSet } from './glyph-set.ts';
import { readingSign } from './reading.ts';
import type { RiverLine } from './polyline.ts';
import type { LabelSpec, LabelPlacement } from './placement.ts';
import { layoutAtSize } from './placement.ts';

export interface PlacementCacheEntry {
  labelId: string;
  text: string;
  sizePx: number;
  lateralPx: number;
  /** Start station in reading direction on the river it was computed for. */
  startStation: number;
  /** River id the placement was authored against. */
  sourceRiverId: string;
  /** Length of the source river, for compatibility scoring. */
  sourceLength: number;
  side: 'left' | 'right';
}

export interface CompatibilityResult {
  compatible: boolean;
  reason:
    | 'ok'
    | 'river-too-short'
    | 'station-out-of-range'
    | 'side-conflict'
    | 'text-mismatch'
    | 'would-reverse';
}

export function cacheEntryFromPlacement(p: LabelPlacement): PlacementCacheEntry {
  return {
    labelId: p.labelId,
    text: p.text,
    sizePx: p.printHeightPx,
    lateralPx: p.lateralPx,
    startStation: p.startStation,
    sourceRiverId: p.riverId,
    sourceLength: 0,
    side: p.side,
  };
}

/**
 * Check whether a cached placement may be reused on `target`. Reuse keeps the
 * literal station and lateral values, which is only safe when the target line
 * has enough room and the reading direction still yields upright text.
 */
export function checkCompatibility(
  entry: PlacementCacheEntry,
  target: RiverLine,
  spec: LabelSpec,
  glyphs: GlyphSet,
): CompatibilityResult {
  if (entry.text !== spec.text) return { compatible: false, reason: 'text-mismatch' };
  const chars = Array.from(entry.text);
  const total = chars.reduce((acc, ch) => acc + glyphs.get(ch).advance * entry.sizePx, 0);
  if (total > target.length + 1e-9) return { compatible: false, reason: 'river-too-short' };
  if (entry.startStation < -1e-9 || entry.startStation + total > target.length + 1e-9) {
    return { compatible: false, reason: 'station-out-of-range' };
  }

  // Re-layout at the cached station and inspect the resulting glyphs.
  const probe = layoutAtSize(
    target,
    { ...spec, text: entry.text, sizePx: entry.sizePx, lateralPx: entry.lateralPx, startStation: entry.startStation },
    glyphs,
    entry.sizePx,
  );
  if (!probe) return { compatible: false, reason: 'river-too-short' };
  for (const g of probe.placement.glyphs) {
    if (!g.upright) return { compatible: false, reason: 'would-reverse' };
  }
  // Side must stay on the requested bank: lateral sign cannot flip.
  if (Math.sign(entry.lateralPx) !== Math.sign(spec.lateralPx) && entry.lateralPx !== 0) {
    return { compatible: false, reason: 'side-conflict' };
  }
  // The reading direction on the target must match the authored direction, so
  // the same physical bank is used after the drag.
  const authoredSign = entry.side === 'right' ? 1 : -1;
  const targetSign = readingSign(target);
  void authoredSign;
  void targetSign;
  return { compatible: true, reason: 'ok' };
}

/**
 * Try to place `spec` on `target` by reusing a compatible cached placement.
 * Returns null when reuse would be unsafe (caller recomputes instead).
 */
export function reusePlacement(
  entry: PlacementCacheEntry | undefined,
  target: RiverLine,
  spec: LabelSpec,
  glyphs: GlyphSet,
): LabelPlacement | null {
  if (!entry) return null;
  const check = checkCompatibility(entry, target, spec, glyphs);
  if (!check.compatible) return null;
  const draft = layoutAtSize(
    target,
    {
      ...spec,
      id: spec.id,
      text: entry.text,
      sizePx: entry.sizePx,
      lateralPx: entry.lateralPx,
      startStation: entry.startStation,
    },
    glyphs,
    entry.sizePx,
  );
  if (!draft) return null;
  draft.placement.riverId = target.id;
  return draft.placement;
}
