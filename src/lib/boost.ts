import { AppError, ErrorCodes } from '@/lib/api/errors';
import { spendCredits } from '@/lib/credits';
import { db } from '@/lib/db';

const BOOST_MS = 60 * 60 * 1000;
// Founding Members and ambassadors hold priority for years; a one-hour Boost on
// top of that would be taken from them for nothing.
const ALREADY_PRIORITISED_MS = 24 * BOOST_MS;

/** Spends a Boost credit for one hour of top placement, stacking after any boost still running. */
export async function activateBoost(userId: string, idempotencyKey: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { priorityBoostUntil: true } });
  const now = Date.now();
  const current = user?.priorityBoostUntil?.getTime() ?? 0;

  if (current - now > ALREADY_PRIORITISED_MS) {
    throw new AppError(ErrorCodes.CONFLICT, 'You already have priority placement', 409);
  }

  let until = new Date(Math.max(now, current) + BOOST_MS);
  const charged = await spendCredits(userId, 'BOOST', `boost:${userId}:${idempotencyKey}`, { reason: 'boost' }, async (tx) => {
    // Re-read under the spend so two requests cannot both extend from the same base.
    const fresh = await tx.user.findUnique({ where: { id: userId }, select: { priorityBoostUntil: true } });
    until = new Date(Math.max(Date.now(), fresh?.priorityBoostUntil?.getTime() ?? 0) + BOOST_MS);
    await tx.user.update({ where: { id: userId }, data: { priorityBoostUntil: until } });
  });

  if (!charged) {
    const settled = await db.user.findUnique({ where: { id: userId }, select: { priorityBoostUntil: true } });
    return { boostedUntil: settled?.priorityBoostUntil ?? until, charged: false };
  }
  return { boostedUntil: until, charged: true };
}
