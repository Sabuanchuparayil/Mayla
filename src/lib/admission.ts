import { captureException } from '@/lib/monitoring';
import { track } from '@/lib/analytics';
import { db } from '@/lib/db';
import { createAuditLog, AuditActions } from '@/lib/auth/audit';
import { awardFoundingMember } from '@/lib/founding';
import { applyReferralCode, completeReferralForUser, ensureReferralCode } from '@/lib/referral';
import { joinSquadByCode } from '@/lib/squad';
import { lockCityGate, minVerifiedWomenPerCity, openMaleSeats } from '@/lib/city-gate';
import { ensureRedisConnected } from '@/lib/redis';

export type Admission = {
  userId: string;
  /**
   * Decides who they are shown. Absent only for a caller with no gender yet —
   * the legacy single-name onboarding, which then keeps any existing preference.
   */
  gender?: string;
  /** Only whoever just filled the form has these; the sweep has neither. */
  referralCode?: string;
  squadCode?: string;
};

export type AdmissionContext = {
  origin: 'onboarding' | 'waitlist-sweep';
  /** Kept on the audit row: a submit carries the request's, a sweep has none. */
  ip?: string;
  userAgent?: string;
};

function preferredGender(gender: string | undefined): string[] {
  if (gender === 'MALE') return ['FEMALE'];
  if (gender === 'FEMALE') return ['MALE'];
  return [];
}

/**
 * Everything entering the app requires, in one place so the waitlist sweep and
 * a normal finish cannot drift. A man let in by the queue gets what a man who
 * submitted gets: his discovery rows, an invite code of his own, the founding
 * cohort if there is room, and a record of how he got in.
 */
export async function admitUsers(
  people: Admission[],
  { origin, ip, userAgent }: AdmissionContext,
): Promise<void> {
  if (people.length === 0) return;

  const ids = people.map((person) => person.userId);

  await db.$transaction([
    db.user.updateMany({ where: { id: { in: ids } }, data: { onboardingCompleted: true } }),
    // The saved place has done its job, and leaving it would count against the
    // people still waiting behind them.
    db.waitlistEntry.deleteMany({ where: { userId: { in: ids } } }),
    // Discovery reads both rows, and finishing the form while waitlisted never
    // reached the branch that creates them.
    db.subscription.createMany({
      data: ids.map((userId) => ({ userId, tier: 'FREE' as const, status: 'ACTIVE' as const })),
      skipDuplicates: true,
    }),
    // Without a gender there is nothing to store, and an empty preference would
    // erase whatever the person had.
    ...people.flatMap((person) => {
      const genderPref = preferredGender(person.gender);
      if (genderPref.length === 0) return [];
      return [
        db.userPreference.upsert({
          where: { userId: person.userId },
          create: { userId: person.userId, genderPref },
          update: { genderPref },
        }),
      ];
    }),
  ]);

  for (const person of people) {
    if (person.referralCode) {
      try {
        await applyReferralCode(person.userId, person.referralCode);
      } catch {
        // An invalid or already-used code must never keep anyone out.
      }
    }

    // A code entered after verification — by a man waiting on a city, or by
    // anyone who verified first — would otherwise sit PENDING forever. The
    // completion path checks verification itself, so this is safe to fire here.
    try {
      await completeReferralForUser(person.userId);
    } catch {
      // Invite rewards are best-effort, like the code that created them.
    }

    try {
      await ensureReferralCode(person.userId);
    } catch {
      // A share code is not access; if it cannot be made they are still in.
    }

    try {
      await awardFoundingMember(person.userId);
    } catch {
      // Status reward only; never block admission.
    }

    if (person.squadCode) {
      try {
        await joinSquadByCode(person.userId, person.squadCode);
      } catch {
        // An invalid squad code must never keep anyone out.
      }
    }

    track(person.userId, 'onboarding_completed', {
      origin,
      referralCode: person.referralCode,
      squad: Boolean(person.squadCode),
    });

    await createAuditLog({
      userId: person.userId,
      action: AuditActions.ONBOARDING_COMPLETE,
      resource: origin,
      ip,
      userAgent,
    });
  }
}

/**
 * Admits everyone still waiting on a city once it holds the verified women the
 * gate asks for. Without this a place only moves when the man submits the form
 * again, so the position the waitlist card shows is one he cannot act on.
 *
 * The caller is whoever just made their city more balanced — a woman getting
 * verified, being verified by an admin, or finishing onboarding there. Returns
 * how many places were cleared; 0 means the city is still short or empty.
 */
export async function admitWaitlistedMenInUserCity(userId: string): Promise<number> {
  try {
    const threshold = minVerifiedWomenPerCity();
    if (threshold === 0) return 0;

    const profile = await db.profile.findUnique({ where: { userId }, select: { city: true } });
    const city = profile?.city?.trim();
    if (!city) return 0;

    // One sweep per city at a time: two triggers at once would both read the same
    // queue and admit, and audit, the same men twice. The other trigger's
    // balance change is covered by the sweep already running.
    const redis = await ensureRedisConnected();
    const lockKey = `city-gate:sweep:${city.toLowerCase()}`;
    if ((await redis.set(lockKey, '1', 'EX', 60, 'NX')) !== 'OK') return 0;

    try {
      // The same capacity the onboarding gate uses, so the two cannot disagree
      // about whether this city is open. Oldest first, as many as it can hold.
      const waiting = await db.$transaction(async (tx) => {
        await lockCityGate(tx, city);
        const seats = await openMaleSeats(city, tx);
        if (seats === 0) return [];

        const queued = await tx.waitlistEntry.findMany({
          where: { city: { equals: city, mode: 'insensitive' }, gender: { not: 'FEMALE' } },
          orderBy: { createdAt: 'asc' },
          ...(seats === null ? {} : { take: seats }),
          select: { userId: true, gender: true },
        });
        if (queued.length === 0) return [];

        const ids = queued.map((entry) => entry.userId);
        await tx.user.updateMany({
          where: { id: { in: ids } },
          data: { onboardingCompleted: true },
        });
        await tx.waitlistEntry.deleteMany({ where: { userId: { in: ids } } });
        return queued;
      });
      if (waiting.length === 0) return 0;

      await admitUsers(
        waiting.map((entry) => ({ userId: entry.userId, gender: entry.gender })),
        { origin: 'waitlist-sweep' },
      );

      return waiting.length;
    } finally {
      await redis.del(lockKey);
    }
  } catch (error) {
    // Nobody's verification or finish may fail because the queue behind them
    // could not be swept; the next balance change tries again. Logged so a
    // failing sweep is a visible 500 in the logs rather than a quiet 0.
    captureException(error, { where: 'waitlist sweep', userId });
    return 0;
  }
}
