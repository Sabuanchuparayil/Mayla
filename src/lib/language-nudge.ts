import { canonicalLanguages, detectLanguageFromScript, languageLabel } from '@/lib/constants/languages';
import { db } from '@/lib/db';
import { ensureRedisConnected } from '@/lib/redis';

const REMIND_AFTER_SECONDS = 30 * 24 * 3600;

/**
 * Self-reported languages are the weakest signal on the profile — people tick
 * everything for reach. What someone actually writes is better, so when a
 * message is in a script their profile doesn't list, offer to add it. Offered
 * once per language per month; it never changes the profile by itself.
 */
export async function suggestLanguageFor(
  userId: string,
  content: string,
): Promise<{ code: string; label: string } | null> {
  const detected = detectLanguageFromScript(content);
  if (!detected) return null;

  const profile = await db.profile.findUnique({ where: { userId }, select: { languages: true } });
  const listed = canonicalLanguages(Array.isArray(profile?.languages) ? (profile.languages as string[]) : []);
  if (listed.includes(detected)) return null;

  const redis = await ensureRedisConnected();
  const first = await redis.set(`lang-nudge:${userId}:${detected}`, '1', 'EX', REMIND_AFTER_SECONDS, 'NX');
  if (first !== 'OK') return null;

  return { code: detected, label: languageLabel(detected) };
}
