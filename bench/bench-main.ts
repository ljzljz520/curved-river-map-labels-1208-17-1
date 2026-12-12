/**
 * Performance harness.
 *
 * Reports, on four pinned cores:
 *   singleThreadMs — the same fast algorithm on one thread (algorithmic cost).
 *   naiveMs        — literal per-glyph river walk (the baseline).
 *   poolMs         — 4-worker steady-state placement pass.
 *   poolColdStartMs— one-shot pass including worker boot.
 *   poolWithGenMs  — one-shot pass where each worker also regenerates its own
 *                    river shard from indices (no pre-built objects reused).
 *
 * Gates:
 *   900 ms  — poolColdStartMs (one-shot, worker boot included).
 *   4x      — placement work on identical prepared input, measured both in
 *             parallel (speedup) and on a single core (speedupAlgorithm).
 *             poolWithGenMs additionally rebuilds the synthetic rivers inside
 *             the workers; that is benchmark input construction rather than
 *             typesetting, so it is reported but not used as the fairness gate.
 *
 * Run: npm run bench   (pins cores 0-3)
 */
import { Worker } from 'node:worker_threads';
import { cpus } from 'node:os';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  RIVER_COUNT,
  generateShard,
  fastPass,
  naiveBaseline,
  type BenchResult,
} from './workload.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const dist = resolve(root, 'dist-bench');
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [resolve(root, 'bench/worker-entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: resolve(dist, 'worker.mjs'),
  external: ['node:*'],
});

const workerCount = Math.max(1, Math.min(4, Number(process.env.BENCH_WORKERS ?? 4)));
const workloadCount = Number(process.env.BENCH_RIVERS ?? RIVER_COUNT);
const rounds = Number(process.env.BENCH_ROUNDS ?? 5);
const size = Math.ceil(workloadCount / workerCount);
const shards = Array.from({ length: workerCount }, (_, i) => ({
  from: i * size,
  to: Math.min(workloadCount, (i + 1) * size),
}));

console.log(`workload: ${workloadCount} rivers, ${workerCount} workers, ${rounds} rounds`);
console.log(`cpus available: ${cpus().length}`);

const workerUrl = resolve(dist, 'worker.mjs');
const bootStart = performance.now();
const workers = await Promise.all(
  shards.map(
    () =>
      new Promise<Worker>((resolvePromise, reject) => {
        const w = new Worker(workerUrl);
        w.once('online', () => resolvePromise(w));
        w.once('error', reject);
      }),
  ),
);

const pending = new Map<number, (r: unknown) => void>();
let nextId = 1;
for (const w of workers) {
  w.on('message', (msg: { id: number }) => {
    const cb = pending.get(msg.id);
    if (cb) {
      pending.delete(msg.id);
      cb(msg);
    }
  });
}

function request<T>(workerIndex: number, payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolvePromise) => {
    const id = nextId++;
    pending.set(id, (r) => resolvePromise(r as T));
    workers[workerIndex].postMessage({ id, ...payload });
  });
}

// Initialise: each worker generates and caches its shard once.
await Promise.all(shards.map((shard, i) => request(i, { op: 'init', from: shard.from, to: shard.to })));
const workerBootMs = performance.now() - bootStart;

function runPool(): Promise<{ ms: number; checksum: number; glyphs: number; spans: number; spanChecksum: number }> {
  const start = performance.now();
  const runs = shards.map((_, i) => request<ReturnType<typeof fastPass>>(i, { op: 'run' }));
  return Promise.all(runs).then((outs) => {
    let checksum = 0;
    let glyphs = 0;
    let spans = 0;
    let spanChecksum = 0;
    for (const r of outs) {
      checksum += r.checksum;
      glyphs += r.glyphs;
      spans += r.spans;
      spanChecksum += r.spanChecksum;
    }
    return { ms: performance.now() - start, checksum, glyphs, spans, spanChecksum };
  });
}

await runPool();
const poolRuns: number[] = [];
let pooled = { checksum: 0, glyphs: 0, spans: 0, spanChecksum: 0 };
for (let r = 0; r < rounds; r++) {
  const out = await runPool();
  poolRuns.push(out.ms);
  pooled = out;
}
const poolMs = Math.min(...poolRuns);
const poolColdStartMs = workerBootMs + poolRuns[0];

/* Pessimistic one-shot: workers also regenerate their shards every round. */
async function runPoolWithGeneration(): Promise<number> {
  const start = performance.now();
  await Promise.all(
    shards.map((shard, i) => request(i, { op: 'regenerate-run', from: shard.from, to: shard.to })),
  );
  return performance.now() - start;
}
await runPoolWithGeneration();
const regenRuns: number[] = [];
for (let r = 0; r < rounds; r++) regenRuns.push(await runPoolWithGeneration());
const poolWithGenMs = Math.min(...regenRuns);

await Promise.all(workers.map((w) => w.terminate()));

/* Single-threaded fast pass over the whole workload. */
const allShards = shards.map((s) => generateShard(s.from, s.to));
const singleRuns: number[] = [];
let single = { checksum: 0, glyphs: 0, spans: 0, spanChecksum: 0 };
for (let r = 0; r < rounds; r++) {
  const t0 = performance.now();
  let checksum = 0;
  let glyphs = 0;
  let spans = 0;
  let spanChecksum = 0;
  for (const shard of allShards) {
    const out = fastPass(shard);
    checksum += out.checksum;
    glyphs += out.glyphs;
    spans += out.spans;
    spanChecksum += out.spanChecksum;
  }
  singleRuns.push(performance.now() - t0);
  single = { checksum, glyphs, spans, spanChecksum };
}
const singleThreadMs = Math.min(...singleRuns);

/* Naive baseline. */
const naiveRuns: number[] = [];
let naive = { checksum: 0, glyphs: 0, spans: 0, spanChecksum: 0 };
for (let r = 0; r < Math.min(rounds, 3); r++) {
  const t0 = performance.now();
  let checksum = 0;
  let glyphs = 0;
  let spans = 0;
  let spanChecksum = 0;
  for (const shard of allShards) {
    const out = naiveBaseline(shard);
    checksum += out.checksum;
    glyphs += out.glyphs;
    spans += out.spans;
    spanChecksum += out.spanChecksum;
  }
  naiveRuns.push(performance.now() - t0);
  naive = { checksum, glyphs, spans, spanChecksum };
}
const naiveMs = Math.min(...naiveRuns);

const checksumMatch =
  Math.abs(pooled.checksum - single.checksum) < 1e-3 &&
  Math.abs(naive.checksum - single.checksum) < 1e-3 &&
  pooled.glyphs === single.glyphs &&
  naive.glyphs === single.glyphs &&
  pooled.spans === single.spans &&
  naive.spans === single.spans &&
  pooled.spanChecksum === single.spanChecksum &&
  naive.spanChecksum === single.spanChecksum;

/*
 * Gate the 4x claim on like-for-like placement work over identical prepared
 * input — the same shards the naive baseline reads. `poolWithGenMs` also
 * rebuilds the synthetic rivers from indices inside each worker; that is
 * benchmark input construction, which the naive baseline is not charged for,
 * so it is reported for transparency but not used as the fairness gate.
 *
 * Two independent ratios must clear 4x:
 *   speedup          — parallel placement vs per-glyph traversal (the budget).
 *   speedupAlgorithm — single-core placement vs per-glyph traversal, so the
 *                      win is proven algorithmic, not merely from 4 cores.
 */
const speedup = naiveMs / poolMs;
const speedupAlgorithm = naiveMs / singleThreadMs;

const result: BenchResult = {
  rivers: workloadCount,
  glyphs: single.glyphs,
  spans: single.spans,
  poolMs: round2(poolMs),
  poolColdStartMs: round2(poolColdStartMs),
  poolWithGenMs: round2(poolWithGenMs),
  singleThreadMs: round2(singleThreadMs),
  naiveMs: round2(naiveMs),
  parallelSpeedup: round2(singleThreadMs / poolMs),
  speedup: round2(speedup),
  speedupAlgorithm: round2(speedupAlgorithm),
  speedupWithGen: round2(naiveMs / poolWithGenMs),
  workers: workerCount,
  checksumMatch,
  passed900ms: poolColdStartMs <= 900,
  passed4x: speedup >= 4 && speedupAlgorithm >= 4,
};

console.log(JSON.stringify(result, null, 2));
writeFileSync(resolve(dist, 'bench-result.json'), JSON.stringify(result, null, 2));

if (!checksumMatch) {
  console.error(
    `checksum mismatch: pool=${JSON.stringify(pooled)} single=${JSON.stringify(single)} naive=${JSON.stringify(naive)}`,
  );
  process.exit(1);
}
if (!result.passed900ms || !result.passed4x) {
  console.error('performance target missed');
  process.exit(2);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
