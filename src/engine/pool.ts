/**
 * Placement worker pool.
 *
 * Splits rivers into shards, runs the bulk positioning kernel in N workers,
 * and merges the flat buffers. In a browser these are Web Workers; under Node
 * (tests, benchmarks) the same message protocol runs on worker_threads.
 *
 * Shards are passed by index when the caller supplies a deterministic
 * generator, which avoids structured-cloning tens of megabytes of coordinates.
 */
import { positionLabel, type GlyphPositionBuffer } from './position.ts';
import type { GlyphSet } from './glyph-set.ts';
import type { LabelSpec } from './placement.ts';
import { RiverLine } from './polyline.ts';

export interface ShardInputRiver {
  id: string;
  name: string;
  points: ArrayLike<number>;
}

export interface ShardWork {
  rivers: ShardInputRiver[];
  labels: LabelSpec[];
}

export interface ShardPlacement {
  ids: string[];
  buffers: GlyphPositionBuffer[];
}

/** Run one shard. Shared by the in-process fallback and worker entry points. */
export function placeShard(work: ShardWork, glyphs: GlyphSet): ShardPlacement {
  const byRiver = new Map<string, LabelSpec[]>();
  for (const l of work.labels) {
    const list = byRiver.get(l.riverId);
    if (list) list.push(l);
    else byRiver.set(l.riverId, [l]);
  }
  const ids: string[] = [];
  const buffers: GlyphPositionBuffer[] = [];
  for (const r of work.rivers) {
    const specs = byRiver.get(r.id);
    if (!specs) continue;
    const line = new RiverLine(r.id, r.name, r.points);
    for (const spec of specs) {
      const buf = positionLabel(line, spec, glyphs);
      if (!buf) continue;
      ids.push(spec.id);
      buffers.push(buf);
    }
  }
  return { ids, buffers };
}

export function splitShards(riverCount: number, shardCount: number): Array<{ from: number; to: number }> {
  const size = Math.ceil(riverCount / shardCount);
  return Array.from({ length: shardCount }, (_, i) => ({
    from: i * size,
    to: Math.min(riverCount, (i + 1) * size),
  }));
}
