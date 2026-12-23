import { db } from '@/lib/db';
import { parseBadges } from '@/lib/referral';

/**
 * The Founding Member cohort is the first N people admitted. They get the
 * badge and permanent priority placement — status, not a free paid tier, so the
 * paid product still has something to sell.
 */
export function foundingMemberLimit(): number {
  const raw = Number(process.env.FOUNDING_MEMBER_LIMIT ?? 1000);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

export async function awardFoundingMember(userId: string): Promise<boolean> {
  const limit = foundingMemberLimit();
  if (limit === 0) return false;

  // Seats go in the order people are admitted, not the order they signed up: a
  // man let in from the waitlist months later must not inherit an early seat.
  // The lock serialises awards so concurrent admissions cannot overshoot.
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('founding-member'))`;

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { referralBadges: true, priorityBoostUntil: true },
    });
    if (!user) return false;

    const badges = parseBadges(user.referralBadges);
    if (badges.includes('Founding Member')) return false;

    const [row] = await tx.$queryRaw<{ taken: bigint }[]>`
      SELECT count(*) AS taken FROM users
      WHERE "referralBadges" @> '["Founding Member"]'::jsonb`;
    if (Number(row?.taken ?? 0) >= limit) return false;

    const priorityUntil = new Date();
    priorityUntil.setFullYear(priorityUntil.getFullYear() + 10);

    await tx.user.update({
      where: { id: userId },
      data: {
        referralBadges: [...badges, 'Founding Member'],
        priorityBoostUntil:
          user.priorityBoostUntil && user.priorityBoostUntil > priorityUntil
            ? user.priorityBoostUntil
            : priorityUntil,
      },
    });

    return true;
  });
}
