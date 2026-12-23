import { db } from '@/lib/db';
import { isRamadan } from '@/lib/ramadan';
import { canonicalLanguages, sharedLanguages } from '@/lib/constants/languages';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { findNearbyProfiles, findUnlocatedCandidates, getEffectiveProfileCoords } from '@/lib/geo';
import { getSwipeLimit, getUserTier, tierFeatures } from '@/lib/subscription';
import { ensureRedisConnected } from '@/lib/redis';
import { grantCredits, spendCredits } from '@/lib/credits';
import { normalizeNote, restoreFreeNote, takeFreeNote } from '@/lib/notes';
import { getUserPreferences } from '@/lib/preferences';
import {
  computeCompatibility,
  ageFromBirthDate,
  type CompatibilityBreakdown,
  type CompatibilityProfile,
} from '@/lib/compatibility';
import { getCachedCompatibility } from '@/lib/compatibility-cache';
import {
  relationshipGoalLabel,
  relationshipGoalIcon,
  nationalityLabel,
} from '@/lib/constants/profile-options';
import { clearExpiredAvailability, isAvailabilityActive, availabilityLabel } from '@/lib/availability';
import { computeProfileCompleteness } from '@/lib/profile/completeness';
import { gentlemanStars } from '@/lib/gentleman-score';
import { resolveBlurredPhotoIndices } from '@/lib/photo-privacy';

export type DiscoverProfile = {
  userId: string;
  displayName: string;
  bio: string | null;
  city: string | null;
  country: string;
  verified: boolean;
  photos: string[];
  interests: string[];
  lifestyle: string[];
  languages: string[];
  nationality: string | null;
  relationshipGoal: string | null;
  relationshipGoalLabel: string;
  relationshipGoalIcon: string;
  personalityPrompts: { prompt: string; answer: string }[];
  distanceMeters: number | null;
  age: number | null;
  compatibilityScore: number;
  matchReasons: string[];
  goalMatch: boolean;
  availabilityLabel: string | null;
  isAvailable: boolean;
  gentlemanStars: number;
  dreamDates: string[];
  blurredPhotoIndices: number[];
  scoreBreakdown?: CompatibilityBreakdown;
};

function parseJsonArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string');
}

function parsePrompts(value: unknown): { prompt: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is { prompt: string; answer: string } =>
      typeof v === 'object' &&
      v !== null &&
      typeof (v as { prompt?: unknown }).prompt === 'string' &&
      typeof (v as { answer?: unknown }).answer === 'string',
  );
}

function passesPreferenceFilters(
  profile: {
    gender: string | null;
    birthDate: Date | null;
    nationality: string | null;
    languages: unknown;
    relationshipGoal: string | null;
    smoking: string | null;
    drinking: string | null;
    ramadanMode: string;
  },
  prefs: Awaited<ReturnType<typeof getUserPreferences>>,
  distanceMeters: number | null,
  ramadan: { active: boolean; viewerMode: string; viewerGoal: string | null },
): boolean {
  // During Ramadan, someone who chose the marriage-minded mode sees only people
  // looking for the same, and is shown only to them. Outside Ramadan this does nothing.
  if (ramadan.active) {
    const serious = (goal: string | null) => goal === 'MARRIAGE' || goal === 'LIFE_PARTNER';
    if (ramadan.viewerMode === 'MARRIAGE_ONLY' && !serious(profile.relationshipGoal)) return false;
    if (profile.ramadanMode === 'MARRIAGE_ONLY' && !serious(ramadan.viewerGoal)) return false;
  }

  if (prefs.genderPref.length > 0 && profile.gender) {
    if (!prefs.genderPref.includes(profile.gender)) return false;
  }

  const age = ageFromBirthDate(profile.birthDate);
  if (age != null) {
    if (prefs.ageMin != null && age < prefs.ageMin) return false;
    if (prefs.ageMax != null && age > prefs.ageMax) return false;
  }

  if (prefs.nationalities.length > 0 && profile.nationality) {
    if (!prefs.nationalities.includes(profile.nationality)) return false;
  }

  // Language ranks profiles rather than hiding them: a shared language lifts a
  // profile, and two people with no common language can still be a good match.
  // It only excludes when the person has explicitly made it a dealbreaker.
  if (
    prefs.dealbreakers.language === '1' &&
    prefs.languages.length > 0 &&
    sharedLanguages(parseJsonArray(profile.languages), prefs.languages).length === 0
  ) {
    return false;
  }

  if (prefs.relationshipGoals.length > 0 && profile.relationshipGoal) {
    if (!prefs.relationshipGoals.includes(profile.relationshipGoal as never)) return false;
  }

  if (distanceMeters != null && prefs.maxDistanceKm) {
    if (distanceMeters / 1000 > prefs.maxDistanceKm) return false;
  }

  const dealbreakers = prefs.dealbreakers;
  if (dealbreakers.smoking && profile.smoking && profile.smoking !== dealbreakers.smoking) {
    return false;
  }
  if (dealbreakers.drinking && profile.drinking && profile.drinking !== dealbreakers.drinking) {
    return false;
  }

  return true;
}

export async function getDiscoverFeed(
  userId: string,
  options: { latitude?: number; longitude?: number; limit?: number } = {},
): Promise<{ profiles: DiscoverProfile[]; onRamadanBreak: boolean; swipeLimit: number | null; swipesUsedToday: number; canSeeAvailability: boolean; canSendDateRequests: boolean; canSendGifts: boolean }> {
  await clearExpiredAvailability();
  const tier = await getUserTier(userId);
  const features = tierFeatures(tier);
  const swipeLimit = getSwipeLimit(tier);
  const swipesUsedToday = await countSwipesToday(userId);
  const prefs = await getUserPreferences(userId);

  const viewerProfile = await db.profile.findUnique({ where: { userId } });
  const viewerIsFemale = viewerProfile?.gender === 'FEMALE';

  // A break is a break: no deck, and no pressure to come back before they want to.
  if (isRamadan() && viewerProfile?.ramadanMode === 'PAUSE') {
    return {
      profiles: [],
      onRamadanBreak: true,
      swipeLimit,
      swipesUsedToday,
      canSeeAvailability: features.canSeeAvailability,
      canSendDateRequests: features.dateRequestsPerWeek !== 0,
      canSendGifts: features.canSendGifts,
    };
  }

  const coords =
    options.latitude != null && options.longitude != null
      ? { lat: options.latitude, lng: options.longitude }
      : await getEffectiveProfileCoords(userId);

  const radiusMeters = (prefs.maxDistanceKm ?? 100) * 1000;
  const wanted = (options.limit ?? 20) * 3;

  // Blocks, hidden contacts, suspensions, pauses and everyone already swiped on
  // are excluded inside the query (see geo.ts), so the limit is spent on people
  // who can actually be shown rather than on rows discarded afterwards.
  let nearby: Awaited<ReturnType<typeof findNearbyProfiles>> = [];
  let candidateIds: string[] = [];

  if (coords) {
    nearby = await findNearbyProfiles(coords.lat, coords.lng, radiusMeters, userId, wanted, {
      excludeSwiped: true,
    });
    candidateIds = nearby.map((p) => p.userId);
  }
  if (candidateIds.length === 0) {
    candidateIds = await findUnlocatedCandidates(userId, wanted, { excludeSwiped: true });
  }

  const profiles = await db.profile.findMany({
    where: { userId: { in: candidateIds } },
    include: { user: { select: { verified: true, lastLoginAt: true } } },
  });

  const platinumUserIds = new Set(
    (
      await db.subscription.findMany({
        where: {
          userId: { in: profiles.map((p) => p.userId) },
          tier: 'PLATINUM',
          status: 'ACTIVE',
        },
        select: { userId: true },
      })
    ).map((s) => s.userId),
  );

  const priorityBoostUsers = new Set(
    (
      await db.user.findMany({
        where: {
          id: { in: profiles.map((p) => p.userId) },
          priorityBoostUntil: { gt: new Date() },
        },
        select: { id: true },
      })
    ).map((u) => u.id),
  );

  const distanceMap = new Map(nearby.map((p) => [p.userId, p.distanceMeters]));

  const incognitoIds = profiles.filter((p) => p.incognitoMode).map((p) => p.userId);
  const visibleIncognito =
    incognitoIds.length > 0
      ? await db.swipe.findMany({
          where: { fromUserId: { in: incognitoIds }, toUserId: userId, action: 'LIKE' },
          select: { fromUserId: true },
        })
      : [];
  const visibleIncognitoSet = new Set(visibleIncognito.map((s) => s.fromUserId));

  const candidatePrefs = await db.userPreference.findMany({
    where: { userId: { in: profiles.map((p) => p.userId) } },
  });
  const prefsMap = new Map(candidatePrefs.map((p) => [p.userId, p]));

  const viewerCompat: CompatibilityProfile = {
    userId,
    birthDate: viewerProfile?.birthDate,
    gender: viewerProfile?.gender,
    nationality: viewerProfile?.nationality,
    languages: canonicalLanguages(parseJsonArray(viewerProfile?.languages)),
    interests: parseJsonArray(viewerProfile?.interests),
    lifestyle: parseJsonArray(viewerProfile?.lifestyle),
    dreamDates: parseJsonArray(viewerProfile?.dreamDates),
    relationshipGoal: viewerProfile?.relationshipGoal,
    personalityPrompts: parsePrompts(viewerProfile?.personalityPrompts),
    nationalitiesPref: prefs.nationalities,
    openToDifferentCultures: viewerProfile?.openToDifferentCultures,
    relocateWillingness: viewerProfile?.relocateWillingness,
    lifestyleExpectations: viewerProfile?.lifestyleExpectations,
  };

  const ramadanFilter = {
    active: isRamadan(),
    viewerMode: viewerProfile?.ramadanMode ?? 'OFF',
    viewerGoal: viewerProfile?.relationshipGoal ?? null,
  };

  const filteredProfiles = profiles.filter((p) => {
      const dist = distanceMap.get(p.userId) ?? null;
      if (!passesPreferenceFilters(p, prefs, dist, ramadanFilter)) return false;

      if (p.incognitoMode && !visibleIncognitoSet.has(p.userId)) return false;

      const theirPrefs = prefsMap.get(p.userId);
      if (theirPrefs && viewerProfile?.nationality) {
        const hideNats = parseJsonArray(theirPrefs.hideFromNationalities);
        if (hideNats.includes(viewerProfile.nationality)) return false;
      }
      if (theirPrefs && viewerProfile?.city) {
        const hideCities = parseJsonArray(theirPrefs.hideFromCities);
        if (hideCities.some((c) => viewerProfile.city?.toLowerCase().includes(c.toLowerCase()))) {
          return false;
        }
      }

      if (viewerIsFemale && p.gender === 'MALE') {
        const completeness = computeProfileCompleteness(p);
        if (completeness < 70) return false;
      }

      return true;
    });

  const feed: DiscoverProfile[] = (
    await Promise.all(
      filteredProfiles.map(async (p) => {
      const distanceMeters = distanceMap.get(p.userId) ?? null;
      const candidateCompat: CompatibilityProfile = {
        userId: p.userId,
        birthDate: p.birthDate,
        gender: p.gender,
        nationality: p.nationality,
        languages: canonicalLanguages(parseJsonArray(p.languages)),
        interests: parseJsonArray(p.interests),
        lifestyle: parseJsonArray(p.lifestyle),
        dreamDates: parseJsonArray(p.dreamDates),
        relationshipGoal: p.relationshipGoal,
        city: p.city,
        distanceMeters,
        personalityPrompts: parsePrompts(p.personalityPrompts),
        openToDifferentCultures: p.openToDifferentCultures,
        relocateWillingness: p.relocateWillingness,
        lifestyleExpectations: p.lifestyleExpectations,
      };

      const { score, reasons, breakdown } = await getCachedCompatibility(userId, p.userId, () =>
        computeCompatibility(viewerCompat, candidateCompat, {
          viewerPrefs: prefs,
          candidateLastActive: p.user.lastLoginAt,
          distanceMeters,
        }),
      );

      const goalMatch =
        !!viewerProfile?.relationshipGoal &&
        viewerProfile.relationshipGoal === p.relationshipGoal;

      if (goalMatch && !reasons.includes('Same relationship goal')) {
        reasons.unshift('Same relationship goal');
      }

      const proximityScore =
        distanceMeters != null ? Math.max(0, 100 - distanceMeters / 1000) : 50;
      let blendedScore = Math.round(0.6 * score + 0.4 * proximityScore);
      if (
        features.priorityPlacement &&
        goalMatch &&
        platinumUserIds.has(p.userId)
      ) {
        blendedScore += 12;
      }
      if (priorityBoostUsers.has(p.userId)) {
        blendedScore += 8;
      }

      const available = isAvailabilityActive(p.availableExpiry);

      return {
        userId: p.userId,
        displayName: p.displayName,
        bio: p.bio,
        city: p.travelModeEnabled ? p.travelCity ?? p.city : p.city,
        country: p.country,
        verified: p.user.verified,
        photos: parseJsonArray(p.photos),
        interests: parseJsonArray(p.interests),
        lifestyle: parseJsonArray(p.lifestyle),
        languages: canonicalLanguages(parseJsonArray(p.languages)),
        nationality: p.nationality,
        relationshipGoal: p.relationshipGoal,
        relationshipGoalLabel: relationshipGoalLabel(p.relationshipGoal),
        relationshipGoalIcon: relationshipGoalIcon(p.relationshipGoal),
        personalityPrompts: parsePrompts(p.personalityPrompts),
        distanceMeters,
        age: ageFromBirthDate(p.birthDate),
        compatibilityScore: blendedScore,
        matchReasons: reasons.slice(0, 3),
        scoreBreakdown: breakdown,
        goalMatch,
        availabilityLabel: available ? availabilityLabel(p.availableDay, p.availableTime) : null,
        isAvailable: available,
        gentlemanStars: p.gender === 'MALE' ? gentlemanStars(p.gentlemanScore) : 0,
        dreamDates: parseJsonArray(p.dreamDates).slice(0, 3),
        blurredPhotoIndices: resolveBlurredPhotoIndices(
          parseJsonArray(p.photos).length,
          p.blurredPhotoIndices,
          p.photoBlurUntilMatch,
        ),
      };
    }),
    )
  )
    .sort((a, b) => b.compatibilityScore - a.compatibilityScore)
    .slice(0, options.limit ?? 20);

  return {
    profiles: feed,
    onRamadanBreak: false,
    swipeLimit,
    swipesUsedToday,
    canSeeAvailability: features.canSeeAvailability,
    canSendDateRequests: features.dateRequestsPerWeek !== 0,
    canSendGifts: features.canSendGifts,
  };
}

export async function countSwipesToday(userId: string): Promise<number> {
  const redis = await ensureRedisConnected();
  const key = `swipes:${userId}:${new Date().toISOString().slice(0, 10)}`;
  const count = await redis.get(key);
  return count ? Number(count) : 0;
}

async function incrementSwipeCount(userId: string): Promise<number> {
  const redis = await ensureRedisConnected();
  const key = `swipes:${userId}:${new Date().toISOString().slice(0, 10)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 86400);
  return count;
}

async function decrementSwipeCount(userId: string): Promise<void> {
  const redis = await ensureRedisConnected();
  const key = `swipes:${userId}:${new Date().toISOString().slice(0, 10)}`;
  const count = await redis.decr(key);
  if (count < 0) await redis.set(key, '0', 'EX', 86400);
}

function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export async function recordSwipe(
  fromUserId: string,
  toUserId: string,
  action: 'LIKE' | 'PASS',
  noteInput?: string | null,
): Promise<{
  matched: boolean;
  matchId?: string;
  compatibilityScore?: number;
  matchReasons?: string[];
  scoreBreakdown?: CompatibilityBreakdown;
}> {
  if (fromUserId === toUserId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Cannot swipe on yourself', 422);
  }

  const blockExists = await db.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: fromUserId, blockedId: toUserId },
        { blockerId: toUserId, blockedId: fromUserId },
      ],
    },
    select: { id: true },
  });
  if (blockExists) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'Cannot interact with this user', 403);
  }

  const tier = await getUserTier(fromUserId);
  const limit = getSwipeLimit(tier);
  if (limit !== null) {
    const used = await countSwipesToday(fromUserId);
    if (used >= limit) {
      throw new Error('Daily swipe limit reached. Upgrade to Gold for unlimited swipes.');
    }
  }

  // A note rides on a like only. Validated before anything is charged.
  const note = action === 'LIKE' ? normalizeNote(noteInput) : null;
  const saveSwipe = (client: Pick<typeof db, 'swipe'>) =>
    client.swipe.upsert({
      where: { fromUserId_toUserId: { fromUserId, toUserId } },
      create: { fromUserId, toUserId, action, note },
      update: { action, ...(note ? { note } : {}) },
    });

  let saved = false;
  if (note) {
    const existing = await db.swipe.findUnique({
      where: { fromUserId_toUserId: { fromUserId, toUserId } },
      select: { note: true },
    });
    // Editing a note already sent to this person is not a second note.
    if (!existing?.note && !(await takeFreeNote(fromUserId, tier))) {
      // Each paid note gets its own ledger key so an undo can refund it and a
      // later like can charge again. A retry of the same in-flight like still
      // hits the unique swipe and is not charged twice.
      const priorSpends = await db.creditLedger.count({
        where: {
          userId: fromUserId,
          type: 'NOTE',
          OR: [
            { idempotencyKey: `note:${fromUserId}:${toUserId}` },
            { idempotencyKey: { startsWith: `note:${fromUserId}:${toUserId}:` } },
          ],
        },
      });
      const charged = await spendCredits(
        fromUserId,
        'NOTE',
        `note:${fromUserId}:${toUserId}:${priorSpends + 1}`,
        { reason: 'note' },
        async (tx) => {
          await saveSwipe(tx);
        },
      );
      if (charged) {
        saved = true;
      } else {
        const again = await db.swipe.findUnique({
          where: { fromUserId_toUserId: { fromUserId, toUserId } },
          select: { id: true },
        });
        if (again) saved = true;
      }
    }
  }
  if (!saved) await saveSwipe(db);

  await incrementSwipeCount(fromUserId);

  if (action === 'PASS') {
    return { matched: false };
  }

  const reciprocal = await db.swipe.findUnique({
    where: { fromUserId_toUserId: { fromUserId: toUserId, toUserId: fromUserId } },
  });

  if (!reciprocal || reciprocal.action !== 'LIKE') {
    const [userAId, userBId] = orderedPair(fromUserId, toUserId);
    await db.match.upsert({
      where: { userAId_userBId: { userAId, userBId } },
      create: { userAId, userBId, status: 'PENDING' },
      update: {},
    });
    return { matched: false };
  }

  const [userAId, userBId] = orderedPair(fromUserId, toUserId);
  const match = await db.match.upsert({
    where: { userAId_userBId: { userAId, userBId } },
    create: { userAId, userBId, status: 'ACCEPTED' },
    update: { status: 'ACCEPTED' },
  });

  const prefs = await getUserPreferences(fromUserId);

  const [viewerProfile, targetProfile, targetUser] = await Promise.all([
    db.profile.findUnique({ where: { userId: fromUserId } }),
    db.profile.findUnique({ where: { userId: toUserId } }),
    db.user.findUnique({ where: { id: toUserId }, select: { lastLoginAt: true } }),
  ]);

  const viewerCompat: CompatibilityProfile = {
    userId: fromUserId,
    birthDate: viewerProfile?.birthDate,
    nationality: viewerProfile?.nationality,
    languages: canonicalLanguages(parseJsonArray(viewerProfile?.languages)),
    interests: parseJsonArray(viewerProfile?.interests),
    lifestyle: parseJsonArray(viewerProfile?.lifestyle),
    relationshipGoal: viewerProfile?.relationshipGoal,
    personalityPrompts: parsePrompts(viewerProfile?.personalityPrompts),
    openToDifferentCultures: viewerProfile?.openToDifferentCultures,
    relocateWillingness: viewerProfile?.relocateWillingness,
    lifestyleExpectations: viewerProfile?.lifestyleExpectations,
  };

  const targetCompat: CompatibilityProfile = {
    userId: toUserId,
    birthDate: targetProfile?.birthDate,
    nationality: targetProfile?.nationality,
    languages: canonicalLanguages(parseJsonArray(targetProfile?.languages)),
    interests: parseJsonArray(targetProfile?.interests),
    lifestyle: parseJsonArray(targetProfile?.lifestyle),
    relationshipGoal: targetProfile?.relationshipGoal,
    personalityPrompts: parsePrompts(targetProfile?.personalityPrompts),
    openToDifferentCultures: targetProfile?.openToDifferentCultures,
    relocateWillingness: targetProfile?.relocateWillingness,
    lifestyleExpectations: targetProfile?.lifestyleExpectations,
  };

  const { score, reasons, breakdown } = computeCompatibility(viewerCompat, targetCompat, {
    viewerPrefs: prefs,
    candidateLastActive: targetUser?.lastLoginAt,
  });

  return {
    matched: true,
    matchId: match.id,
    compatibilityScore: score,
    matchReasons: reasons,
    scoreBreakdown: breakdown,
  };
}

export async function getDailyPicks(userId: string, limit = 10): Promise<DiscoverProfile[]> {
  const feed = await getDiscoverFeed(userId, { limit: limit * 2 });
  return feed.profiles.slice(0, limit);
}

export async function undoLastSwipe(fromUserId: string, toUserId: string): Promise<void> {
  const swipe = await db.swipe.findUnique({
    where: { fromUserId_toUserId: { fromUserId, toUserId } },
  });
  if (!swipe) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'No swipe to undo', 404);
  }

  const ageMs = Date.now() - swipe.createdAt.getTime();
  if (ageMs > 60_000) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Undo window expired', 400);
  }

  const [userAId, userBId] = orderedPair(fromUserId, toUserId);
  const match = await db.match.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
  });
  if (match?.status === 'ACCEPTED') {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Cannot undo — you already matched', 400);
  }

  await db.swipe.delete({ where: { id: swipe.id } });
  await decrementSwipeCount(fromUserId);

  if (swipe.note) {
    const spends = await db.creditLedger.findMany({
      where: {
        userId: fromUserId,
        type: 'NOTE',
        delta: { lt: 0 },
        OR: [
          { idempotencyKey: `note:${fromUserId}:${toUserId}` },
          { idempotencyKey: { startsWith: `note:${fromUserId}:${toUserId}:` } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
    let refunded = false;
    for (const spend of spends) {
      const refundKey = `note-refund:${fromUserId}:${toUserId}:${spend.id}`;
      const already = await db.creditLedger.findUnique({ where: { idempotencyKey: refundKey } });
      if (!already) {
        await grantCredits(fromUserId, 'NOTE', 1, 'note-undo', refundKey);
        refunded = true;
        break;
      }
    }
    if (!refunded) await restoreFreeNote(fromUserId);
  }

  if (match?.status === 'PENDING') {
    await db.match.delete({ where: { id: match.id } });
  }
}

export { nationalityLabel };
