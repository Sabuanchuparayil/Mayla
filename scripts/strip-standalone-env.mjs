#!/usr/bin/env node
/**
 * Next's standalone output can copy the developer's `.env` into
 * `.next/standalone`. Production must not ship that file: `server.ts` would
 * otherwise be one dotenv load away from booting with local mock flags.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const standalone = path.join(process.cwd(), '.next', 'standalone');
if (!existsSync(standalone)) {
  console.error('No standalone build at .next/standalone. Run `next build` first.');
  process.exit(1);
}

const removed = [];
for (const name of readdirSync(standalone)) {
  if (name === '.env' || name.startsWith('.env.')) {
    rmSync(path.join(standalone, name), { force: true });
    removed.push(name);
  }
}

if (removed.length > 0) {
  console.log(`Removed ${removed.join(', ')} from .next/standalone`);
}
