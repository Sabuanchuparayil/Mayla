import { AppError, ErrorCodes } from '@/lib/api/errors';
import { ensureRedisConnected } from '@/lib/redis';
import type { Tier } from '@/lib/subscription';

export const NOTE_MAX_LENGTH = 200;

/** Trimmed note, or null when there is nothing to send. */
export function normalizeNote(raw: string | null | undefined): string | null {
  const note = raw?.trim();
  if (!note) return null;
  if (note.length > NOTE_MAX_LENGTH) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Notes are limited to ${NOTE_MAX_LENGTH} characters`,
      422,
    );
  }
  return note;
}

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** Free notes per day; paid tiers get more, and anything beyond costs a credit. */
export function freeNotesPerDay(tier: Tier): number {
  return tier === 'FREE' ? envInt('FREE_NOTES_PER_DAY', 1) : envInt('PAID_NOTES_PER_DAY', 5);
}

/** Takes one of today's free notes; false when the allowance is used up. */
export async function takeFreeNote(userId: string, tier: Tier): Promise<boolean> {
  const limit = freeNotesPerDay(tier);
  if (limit === 0) return false;

  const redis = await ensureRedisConnected();
  const key = `notes:free:${userId}:${new Date().toISOString().slice(0, 10)}`;
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, 86400);
  if (used <= limit) return true;

  await redis.decr(key);
  return false;
}

/** Puts a free note back after the like that used it is undone. */
export async function restoreFreeNote(userId: string): Promise<void> {
  const redis = await ensureRedisConnected();
  const key = `notes:free:${userId}:${new Date().toISOString().slice(0, 10)}`;
  const used = await redis.decr(key);
  if (used < 0) await redis.set(key, '0', 'EX', 86400);
}
