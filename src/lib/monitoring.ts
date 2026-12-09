import type * as SentryNode from '@sentry/node';
import { logger } from '@/lib/logger';

type SentryModule = typeof SentryNode;

let sentry: Promise<SentryModule | null> | null = null;

/** Sentry is optional: with no SENTRY_DSN nothing is loaded and errors only reach the log. */
function loadSentry(): Promise<SentryModule | null> {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return Promise.resolve(null);

  sentry ??= import('@sentry/node').then((sdk) => {
    sdk.init({
      dsn,
      environment: process.env.NODE_ENV,
      release: process.env.APP_VERSION,
      // Errors only: no performance tracing, and no request bodies or cookies,
      // which in this app are other people's messages and photos.
      tracesSampleRate: 0,
    });
    return sdk;
  });
  return sentry;
}

/**
 * Records an unexpected error: always in the structured log, and in Sentry when
 * configured. Never throws, so reporting a failure cannot cause another.
 */
export function captureException(error: unknown, context: Record<string, unknown> = {}): void {
  logger.error({ err: error, ...context }, error instanceof Error ? error.message : 'Unexpected error');

  void loadSentry()
    .then((sdk) => sdk?.captureException(error, { extra: context }))
    .catch(() => undefined);
}

export async function flushMonitoring(timeoutMs = 2000): Promise<void> {
  const sdk = await loadSentry().catch(() => null);
  await sdk?.flush(timeoutMs).catch(() => undefined);
}
