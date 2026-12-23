import { config as loadEnv } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'http';
import path from 'node:path';
import next from 'next';
import mongoose from 'mongoose';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';

const dev = process.env.NODE_ENV !== 'production';

// Production gets its environment from the runtime (Docker, Coolify, CI).
// Loading a local `.env` here would pick up Next's standalone copy of a
// developer's mock flags and refuse to start — or worse, boot with them.
if (dev) {
  loadEnv();
}
const hostname = process.env.BIND_HOST ?? '0.0.0.0';
const port = Number(process.env.PORT ?? 3000);

const DUMMY_SECRETS = [
  'build_time_dummy_secret_key_32chars!!',
  'build_time_dummy_refresh_key_32chars!',
  'change_me_change_me_change_me_32',
];

function assertProductionEnv() {
  if (dev) return;

  const jwtSecret = process.env.JWT_SECRET ?? '';
  const jwtRefresh = process.env.JWT_REFRESH_SECRET ?? '';

  if (!jwtSecret || DUMMY_SECRETS.includes(jwtSecret)) {
    console.error('[FATAL] JWT_SECRET is missing or set to a known dummy value. Refusing to start in production.');
    process.exit(1);
  }
  if (!jwtRefresh || DUMMY_SECRETS.includes(jwtRefresh)) {
    console.error('[FATAL] JWT_REFRESH_SECRET is missing or set to a known dummy value. Refusing to start in production.');
    process.exit(1);
  }
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    console.warn('[WARN] VAPID keys not set — push notifications will be disabled.');
  }
  // Fail closed: these switches are for local development only. A production
  // container that starts with them set is a misconfiguration, not a warning.
  if (process.env.MOCK_VERIFICATION === 'true') {
    console.error('[FATAL] MOCK_VERIFICATION=true is not allowed in production. Refusing to start.');
    process.exit(1);
  }
}

assertProductionEnv();

// The production image holds a standalone build (see next.config.ts), which has
// no next.config.ts to load. Its resolved configuration was written next to the
// build; hand it to Next the way Next's own generated standalone server does.
const requiredServerFiles = path.join(process.cwd(), '.next', 'required-server-files.json');
if (!dev && existsSync(requiredServerFiles) && !process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
  const { config } = JSON.parse(readFileSync(requiredServerFiles, 'utf8')) as { config: unknown };
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
}

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

async function start() {
  // Next installs globalThis.AsyncLocalStorage while preparing, and anything
  // that touches `next/server` before that makes Next cache a fake ALS whose
  // every use throws "Invariant: AsyncLocalStorage accessed in runtime where it
  // is not available". The shared libs no longer import `next/server` (see
  // src/lib/api/response.ts), and the rest still loads after prepare().
  await app.prepare();
  // Next's loadEnvConfig can read a cwd `.env` during prepare(), after the
  // first check. Re-run the production guards against whatever it loaded.
  assertProductionEnv();

  const [
    { registerSocketHandlers },
    { setSocketServer },
    { disconnectDb },
    { redis },
    { flushAnalytics },
    { flushMonitoring },
  ] = await Promise.all([
    import('./src/socket/handlers'),
    import('./src/lib/socket-io'),
    import('./src/lib/db'),
    import('./src/lib/redis'),
    import('./src/lib/analytics'),
    import('./src/lib/monitoring'),
  ]);

  const server = createServer((req, res) => {
    handle(req, res);
  });

  const io = new SocketIOServer(server, {
    cors: {
      origin: process.env.APP_ORIGIN ?? process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
      credentials: true,
    },
    path: '/socket.io',
  });

  // Every replica publishes room events through Redis, so a message sent on one
  // node reaches a user connected to another. Needed before running two replicas.
  const adapterPub = redis.duplicate();
  const adapterSub = redis.duplicate();
  for (const client of [adapterPub, adapterSub]) {
    client.on('error', (err) => console.error('[Redis adapter] Error:', err));
  }
  io.adapter(createAdapter(adapterPub, adapterSub));

  registerSocketHandlers(io);
  setSocketServer(io);

  server.listen(port, hostname, () => {
    console.log(`> Mayla ready on http://${hostname}:${port}`);
    console.log(`> Socket.IO on path /socket.io`);
  });

  async function shutdown(signal: string) {
    console.log(`\n[shutdown] Received ${signal}, shutting down gracefully...`);

    console.log('[shutdown] Closing HTTP server...');
    server.close();

    console.log('[shutdown] Closing Socket.IO...');
    io.close();

    console.log('[shutdown] Disconnecting Prisma...');
    await disconnectDb();

    console.log('[shutdown] Flushing analytics and error reports...');
    await Promise.all([flushAnalytics(), flushMonitoring()]);

    console.log('[shutdown] Disconnecting Redis...');
    await Promise.all([redis.quit(), adapterPub.quit(), adapterSub.quit()]);

    console.log('[shutdown] Disconnecting MongoDB...');
    await mongoose.disconnect();

    console.log('[shutdown] Done. Exiting.');
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((error) => {
  console.error('[FATAL] Server failed to start:', error);
  process.exit(1);
});
