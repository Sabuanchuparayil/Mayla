#!/usr/bin/env node
/**
 * Boots the documented dev command (`npm run dev`, i.e. the custom tsx
 * server.ts) and waits for /api/health. Type-check, lint and build all miss
 * startup crashes such as importing `next/server` before Next has prepared
 * (Next then caches a fake AsyncLocalStorage and every request throws); only
 * starting the real server catches them.
 *
 * /api/health may answer 503 when a dependency (Mongo, Redis) is absent. That
 * is fine: the server just has to answer with the API envelope.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

const PORT = process.env.SMOKE_PORT ?? '3210';
const URL = `http://127.0.0.1:${PORT}/api/health`;
const TIMEOUT_MS = 180_000;
const POLL_MS = 2000;

// Output that means the server is broken even if something else answers.
const FATAL = [
  'AsyncLocalStorage accessed in runtime where it is not available',
  'Another next dev server is already running',
];

// A leftover production build's manifest makes the dev server serve `/` but
// 404 every /api route, so never inherit a previous `npm run build`.
rmSync('.next', { recursive: true, force: true });

// `npm run dev` spawns a shell, then tsx, then the server. A detached child
// gets its own process group so the whole tree can be signalled together.
const child = spawn('npm', ['run', 'dev'], {
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT,
    BIND_HOST: '127.0.0.1',
    NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${PORT}`,
    // Placeholders; nothing here should reach a real service.
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://smoke:smoke@127.0.0.1:5432/smoke',
    JWT_SECRET: process.env.JWT_SECRET ?? 'smoke_test_jwt_secret_key_32_chars_min!!',
    JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET ?? 'smoke_test_refresh_secret_key_32_chars!',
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

// Runs on every exit path, including process.exit() and signals.
process.on('exit', () => {
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit(1));
}

function fail(message) {
  console.error(`\n${message}\n${output}`);
  process.exit(1);
}

async function probe() {
  try {
    const response = await fetch(URL, { signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    if (typeof body.success === 'boolean' && body.data?.checks) return { response, body };
  } catch {
    // Not listening yet, or not our envelope (e.g. a 404 while routes compile).
  }
  return null;
}

const deadline = Date.now() + TIMEOUT_MS;
while (Date.now() < deadline) {
  const fatal = FATAL.find((text) => output.includes(text));
  if (fatal) fail(`Dev server failed: ${fatal}`);
  if (exited) fail('Dev server exited before answering.');

  const result = await probe();
  if (result) {
    console.log(`Dev server answered ${result.response.status} at ${URL}`);
    console.log(JSON.stringify(result.body.data.checks));
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

fail(`Dev server did not answer ${URL} within ${TIMEOUT_MS / 1000}s.`);
