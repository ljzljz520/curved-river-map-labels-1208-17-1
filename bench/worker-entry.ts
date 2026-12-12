import { parentPort } from 'node:worker_threads';
import { generateShard, fastPass, type WorkloadShard } from './workload.ts';

/**
 * Persistent worker. Shards are regenerated once per worker from indices (no
 * coordinate transfer), cached, then re-placed on demand. Repeated rounds
 * therefore measure the placement pass only.
 */
let cached: WorkloadShard | null = null;

parentPort!.on('message', (msg: { id: number; op: 'init' | 'run' | 'regenerate-run'; from?: number; to?: number }) => {
  if (msg.op === 'init') {
    cached = generateShard(msg.from!, msg.to!);
    parentPort!.postMessage({ id: msg.id, ready: true });
  } else if (msg.op === 'regenerate-run') {
    // Fresh generation + placement: pessimistic one-shot cost.
    const shard = generateShard(msg.from!, msg.to!);
    parentPort!.postMessage({ id: msg.id, ...fastPass(shard) });
  } else {
    if (!cached) throw new Error('worker used before init');
    parentPort!.postMessage({ id: msg.id, ...fastPass(cached) });
  }
});
