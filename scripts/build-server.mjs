#!/usr/bin/env node
/**
 * Bundles server.ts (and the app code it loads) into dist/server.cjs so the
 * production image does not need tsx, TypeScript or the source tree.
 *
 * Run after `next build`. Development still uses tsx and never touches this.
 */
import { existsSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const standaloneModules = path.join(root, '.next', 'standalone', 'node_modules');

const standalone = existsSync(standaloneModules);

// What must stay a single shared copy: `next` itself, and mongoose, whose models
// bind to the instance that created them (a second copy would have models whose
// connection is never opened). sharp is native. Everything else is bundled in:
// Next's tracer copies only the files the route handlers reached, so most
// packages in the standalone node_modules are partial and cannot be required
// from here (ioredis and dotenv, for instance, are present as a package.json
// and nothing else).
const SHARED = ['next', 'mongoose', 'sharp'];
const OPTIONAL_NATIVE = ['bufferutil', 'utf-8-validate', 'pg-native'];

const result = await build({
  entryPoints: ['server.ts'],
  outfile: 'dist/server.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  // CommonJS keeps every `require` of an external inside the lazy wrapper of the
  // module that needs it. In ESM they would be hoisted to the top of the file
  // and run before `app.prepare()`, which is exactly the load order that breaks
  // Next (see the note in server.ts).
  format: 'cjs',
  tsconfig: 'tsconfig.json',
  external: [...SHARED, ...OPTIONAL_NATIVE].flatMap((name) => [name, `${name}/*`]),
  banner: { js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;" },
  define: { 'import.meta.url': '__importMetaUrl' },
  metafile: true,
  logLevel: 'warning',
});

console.log(`dist/server.cjs built (${(statSync('dist/server.cjs').size / 1e6).toFixed(1)} MB)`);

// Fail the build, not the container start: every external the bundle will
// require must resolve from where it will actually run.
if (standalone) {
  const fromStandalone = createRequire(path.join(root, '.next', 'standalone', 'server.js'));
  const missing = [];
  for (const output of Object.values(result.metafile.outputs)) {
    for (const entry of output.imports) {
      if (!entry.external || entry.path.startsWith('node:') || OPTIONAL_NATIVE.includes(entry.path)) continue;
      try {
        fromStandalone.resolve(entry.path);
      } catch {
        if (!isBuiltin(entry.path)) missing.push(entry.path);
      }
    }
  }
  if (missing.length > 0) {
    console.error(`These are required by dist/server.cjs but missing from the standalone build:\n  ${[...new Set(missing)].join('\n  ')}`);
    process.exit(1);
  }
  console.log('every external resolves from the standalone build');
}
