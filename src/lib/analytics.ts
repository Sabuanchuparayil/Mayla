import type { PostHog } from 'posthog-node';
import { logger } from '@/lib/logger';

/**
 * The funnel, as the moments that matter. Names are a closed list so a typo
 * cannot silently start a second, unmatched event.
 */
export type AnalyticsEvent =
  | 'signed_up'
  | 'onboarding_completed'
  | 'verified'
  | 'waitlisted'
  | 'match_created'
  | 'message_sent'
  | 'purchase_completed'
  | 'ticket_purchased';

let client: Promise<PostHog | null> | null = null;

function getClient(): Promise<PostHog | null> {
  const key = process.env.POSTHOG_KEY;
  if (!key) return Promise.resolve(null);

  client ??= import('posthog-node').then(
    ({ PostHog: PostHogClient }) =>
      new PostHogClient(key, { host: process.env.POSTHOG_HOST ?? 'https://eu.i.posthog.com', flushAt: 20, flushInterval: 10_000 }),
  );
  return client;
}

/**
 * Fire-and-forget. Analytics failing must never fail the thing being measured,
 * and with no POSTHOG_KEY it is a no-op. `referralCode` and `source` are the
 * attribution that lets D7 retention be split by how someone arrived.
 */
export function track(
  userId: string,
  event: AnalyticsEvent,
  properties: Record<string, string | number | boolean | null | undefined> = {},
): void {
  void getClient()
    .then((posthog) => posthog?.capture({ distinctId: userId, event, properties }))
    .catch((error) => logger.warn({ err: error, event }, 'analytics capture failed'));
}

export async function flushAnalytics(): Promise<void> {
  const posthog = await getClient().catch(() => null);
  await posthog?.shutdown().catch(() => undefined);
}
