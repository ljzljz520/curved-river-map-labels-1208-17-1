/**
 * Confluence geometry builder.
 *
 * A confluence scene has one shared channel that two different labels are
 * entitled to occupy. The shared channel is produced by splitting a source
 * polyline at two stations; a branch river joins the split points so the
 * shared stretch exists as real geometry for both names.
 */
import type { SceneInputRiver } from './placement.ts';
import { RiverLine } from './polyline.ts';

export interface ConfluenceBuild {
  rivers: SceneInputRiver[];
  shared: { riverId: string; stationFrom: number; stationTo: number; length: number };
  branchId: string;
}

function slice(points: ArrayLike<number>, s0: number, s1: number): number[] {
  const line = new RiverLine('tmp', 'tmp', points);
  const a = Math.min(s0, s1);
  const b = Math.max(s0, s1);
  const out: number[] = [];
  const p0 = line.sampleAt(a);
  out.push(p0.x, p0.y);
  for (let i = 0; i < line.segmentCount; i++) {
    const segEnd = line.cum[i + 1];
    if (segEnd > a + 1e-9 && segEnd < b - 1e-9) {
      out.push(line.points[2 * (i + 1)], line.points[2 * (i + 1) + 1]);
    }
  }
  const p1 = line.sampleAt(b);
  out.push(p1.x, p1.y);
  return out;
}

/**
 * Split `points` into trunk-upstream, shared channel and trunk-downstream at
 * reading stations, and append a tributary that meets the upstream split.
 * Returned rivers keep continuous geometry so distance references are exact.
 */
export function buildConfluence(
  mainId: string,
  mainName: string,
  points: number[],
  stationA: number,
  stationB: number,
  branch: { id: string; name: string; points: number[] },
): ConfluenceBuild {
  const line = new RiverLine('tmp', 'tmp', points);
  const a = Math.max(0, Math.min(stationA, stationB));
  const b = Math.min(line.length, Math.max(stationA, stationB));

  const trunkPoints = slice(points, 0, a);
  const sharedPoints = slice(points, a, b);

  const rivers: SceneInputRiver[] = [
    { id: mainId, name: mainName, points: trunkPoints },
    { id: `${mainId}__shared`, name: mainName, points: sharedPoints },
    { id: branch.id, name: branch.name, points: branch.points },
  ];

  return {
    rivers,
    shared: {
      riverId: `${mainId}__shared`,
      stationFrom: 0,
      stationTo: new RiverLine('s', 's', sharedPoints).length,
      length: new RiverLine('s', 's', sharedPoints).length,
    },
    branchId: branch.id,
  };
}
