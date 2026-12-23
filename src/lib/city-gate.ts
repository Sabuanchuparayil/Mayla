import { db } from '@/lib/db';

/**
 * Men are only admitted to a city once it holds enough verified women. The gate
 * is inert unless CITY_GATE_MIN_WOMEN is set, so enabling it is an ops decision
 * per market rather than a code change.
 */
export function minVerifiedWomenPerCity(): number {
  const raw = Number(process.env.CITY_GATE_MIN_WOMEN ?? 0);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

/**
 * Optional cap on admitted men per verified woman in a city. A threshold alone
 * lets a whole queue in the moment it is met; this keeps the balance the gate
 * exists for. Unset or 0 means no cap beyond the threshold.
 */
export function menPerWoman(): number {
  const raw = Number(process.env.CITY_GATE_MEN_PER_WOMAN ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export type WaitlistStatus = {
  city: string;
  position: number;
};

export type CityGateResult =
  | { allowed: true }
  | ({ allowed: false; verifiedWomen: number; threshold: number } & WaitlistStatus);

/** The supply the gate is measured against: verified women living in the city. */
export async function verifiedWomenInCity(city: string): Promise<number> {
  return db.profile.count({
    where: {
      city: { equals: city, mode: 'insensitive' },
      gender: 'FEMALE',
      user: { verified: true, suspendedAt: null },
    },
  });
}

/**
 * How many more men the city can take: null when uncapped, 0 when short of the
 * threshold or full.
 */
export async function openMaleSeats(city: string): Promise<number | null> {
  const women = await verifiedWomenInCity(city);
  if (women < minVerifiedWomenPerCity()) return 0;

  const ratio = menPerWoman();
  if (ratio === 0) return null;

  const men = await db.profile.count({
    where: {
      city: { equals: city, mode: 'insensitive' },
      gender: 'MALE',
      user: { onboardingCompleted: true, suspendedAt: null },
    },
  });
  return Math.max(0, Math.floor(women * ratio) - men);
}

/**
 * Whether this user may enter discovery now, and if not, the place they hold.
 * The caller is excluded from the queue count so a resubmit reports the place
 * they already have rather than one behind it.
 */
export async function evaluateCityGate(
  city: string | null | undefined,
  gender: string | null | undefined,
  userId: string,
): Promise<CityGateResult> {
  const threshold = minVerifiedWomenPerCity();
  const normalizedCity = city?.trim();

  // The scarce side, and anyone without a city, is never gated.
  if (threshold === 0 || gender !== 'MALE' || !normalizedCity) {
    return { allowed: true };
  }

  const seats = await openMaleSeats(normalizedCity);
  if (seats === null || seats > 0) {
    return { allowed: true };
  }

  const verifiedWomen = await verifiedWomenInCity(normalizedCity);

  // A place is the number of people who joined before you. Someone resubmitting
  // already has a place, so only entries older than theirs count — counting
  // everyone else would put a man behind people who queued after him.
  const mine = await db.waitlistEntry.findUnique({
    where: { userId },
    select: { createdAt: true, city: true },
  });
  const ahead = await db.waitlistEntry.count({
    where: {
      city: { equals: normalizedCity, mode: 'insensitive' },
      userId: { not: userId },
      ...(mine && mine.city.toLowerCase() === normalizedCity.toLowerCase()
        ? { createdAt: { lt: mine.createdAt } }
        : {}),
    },
  });

  return {
    allowed: false,
    city: normalizedCity,
    verifiedWomen,
    threshold,
    position: ahead + 1,
  };
}

/**
 * A returning user's saved place in the queue. Recomputed on every visit so the
 * onboarding page can show where they stand instead of an empty form, and null
 * once the city has room (or they were never waitlisted).
 */
export async function getWaitlistStatus(userId: string): Promise<WaitlistStatus | null> {
  const entry = await db.waitlistEntry.findUnique({
    where: { userId },
    select: { city: true, gender: true },
  });
  if (!entry) return null;

  const gate = await evaluateCityGate(entry.city, entry.gender, userId);
  return gate.allowed ? null : { city: gate.city, position: gate.position };
}
