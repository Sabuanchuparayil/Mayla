#!/usr/bin/env node
/**
 * Boots the production artefact exactly as the Docker runner stage lays it out:
 * Next's standalone folder, its static assets, public/, and dist/server.cjs —
 * with no tsx, no src/, and none of the repo's own node_modules. It is the
 * guard for what only shows up in the image: a package the standalone tracer
 * left out, or a bundle that loads in the wrong order.
 *
 * Run after `npm run build && npm run build:server`.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = process.env.SMOKE_PORT ?? '3220';
const BASE = `http://127.0.0.1:${PORT}`;
const TIMEOUT_MS = 120_000;
const root = process.cwd();
const standalone = path.join(root, '.next', 'standalone');
if (!existsSync(standalone)) {
  console.error('No standalone build at .next/standalone. Run `npm run build` first.');
  process.exit(1);
}
const leakedEnv = readdirSync(standalone).filter((name) => name === '.env' || name.startsWith('.env.'));
if (leakedEnv.length > 0) {
  console.error(`Standalone build still contains env files: ${leakedEnv.join(', ')}`);
  process.exit(1);
}

const runner = mkdtempSync(path.join(tmpdir(), 'mayla-runner-'));
cpSync(path.join(root, '.next', 'standalone'), runner, { recursive: true });
cpSync(path.join(root, '.next', 'static'), path.join(runner, '.next', 'static'), { recursive: true });
cpSync(path.join(root, 'public'), path.join(runner, 'public'), { recursive: true });
cpSync(path.join(root, 'dist', 'server.cjs'), path.join(runner, 'server.cjs'));

const child = spawn('node', ['server.cjs'], {
  cwd: runner,
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  // Only what production would set; nothing inherited from this shell.
  env: {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    PORT,
    BIND_HOST: '127.0.0.1',
    NEXT_PUBLIC_APP_URL: BASE,
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://smoke:smoke@127.0.0.1:5432/smoke',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    JWT_SECRET: 'smoke_prod_jwt_secret_key_32_chars_minimum!',
    JWT_REFRESH_SECRET: 'smoke_prod_refresh_secret_key_32_chars_min!',
  },
});

let output = '';
let exited = false;
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => {
    output = (output + chunk).slice(-20_000);
  });
}
child.on('exit', () => {
  exited = true;
});

process.on('exit', () => {
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  rmSync(runner, { recursive: true, force: true });
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

function fail(message) {
  console.error(`\n${message}\n${output}`);
  process.exit(1);
}

async function get(pathname) {
  try {
    return await fetch(BASE + pathname, { signal: AbortSignal.timeout(5000) });
  } catch {
    return null;
  }
}

// 1. The server comes up and answers with the API envelope (503 is fine: the
//    databases are not the point here, the process is).
const deadline = Date.now() + TIMEOUT_MS;
let health = null;
while (Date.now() < deadline) {
  if (exited) fail('Production server exited before answering.');
  if (/Cannot find module|AsyncLocalStorage accessed in runtime/.test(output)) fail('Production server failed to load.');

  const response = await get('/api/health');
  const body = response ? await response.json().catch(() => null) : null;
  if (body && typeof body.success === 'boolean' && body.data?.checks) {
    health = { status: response.status, checks: body.data.checks };
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
if (!health) fail(`Production server did not answer ${BASE}/api/health within ${TIMEOUT_MS / 1000}s.`);

// 2. The rest of what the image has to serve.
const expectations = [
  ['/', 200],
  ['/login', 200],
  ['/privacy', 200],
  ['/robots.txt', 200],
  ['/socket.io/?EIO=4&transport=polling', 200],
  // The image route loads sharp (a native module the standalone build has to
  // carry); with no storage configured a well-formed key is a clean 404, and a
  // missing sharp would be a 500 instead.
  ['/img/card/uploads/someone/photos/00000000-0000-0000-0000-000000000000.jpg', 404],
];
for (const [pathname, status] of expectations) {
  const response = await get(pathname);
  if (!response || response.status !== status) {
    fail(`${pathname} answered ${response?.status ?? 'nothing'}, expected ${status}.`);
  }
}

const chunks = (await (await get('/')).text()).match(/\/_next\/static\/[^"']+\.js/);
if (chunks) {
  const asset = await get(chunks[0]);
  if (!asset || asset.status !== 200) fail(`Static asset ${chunks[0]} was not served.`);
}

console.log(`Production bundle answered ${health.status} at ${BASE}/api/health and served its pages and sockets.`);
console.log(JSON.stringify(health.checks));
process.exit(0);
