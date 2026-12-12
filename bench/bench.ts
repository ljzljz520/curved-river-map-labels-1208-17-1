/**
 * Performance harness CLI.
 *
 * Builds the worker bundle once, then runs bench/bench-main.ts. The heavy
 * esbuild call is a plain instruction, not a dynamic import, so the script is
 * robust to per-directory package type settings.
 *
 * Run: npm run bench  (wraps this with taskset -c 0-3)
 */
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const dist = resolve(root, 'dist-bench');
mkdirSync(dist, { recursive: true });

const esbuild = resolve(root, 'node_modules/.bin/esbuild');
const build = spawnSync(
  esbuild,
  [
    resolve(root, 'bench/bench-main.ts'),
    '--bundle',
    '--platform=node',
    '--format=esm',
    `--outfile=${resolve(dist, 'bench-main.mjs')}`,
    '--external:node:*',
    '--external:esbuild',
    '--banner:js=import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
  ],
  { stdio: 'inherit', cwd: root },
);
if (build.status !== 0) process.exit(build.status ?? 1);

const run = spawnSync(process.execPath, [resolve(dist, 'bench-main.mjs')], {
  stdio: 'inherit',
  cwd: root,
});
process.exit(run.status ?? 0);
