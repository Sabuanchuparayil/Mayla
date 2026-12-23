import { db } from '@/lib/db';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { sendPushToUser } from '@/lib/push';
import type { Tier } from '@/lib/subscription';

export type ReferralBadge =
  | 'Connector'
  | 'Social Butterfly'
  | 'Inner Circle'
  | 'Mayla Ambassador'
  | 'Founding Member';

export type ReferralMilestone = {
  count: number;
  badge: ReferralBadge;
  priorityBoostHours: number | null;
  permanentPriority: boolean;
};

/**
 * Rewards are attention, not subscription days. The referrer is usually the
 * scarce side of the market (women), for whom Gold/Platinum time is worth little
 * — what they value is being seen, and seeing who already liked them.
 */
export const REFERRAL_MILESTONES: ReferralMilestone[] = [
  { count: 1, badge: 'Connector', priorityBoostHours: 48, permanentPriority: false },
  { count: 3, badge: 'Social Butterfly', priorityBoostHours: 7 * 24, permanentPriority: false },
  { count: 5, badge: 'Inner Circle', priorityBoostHours: 30 * 24, permanentPriority: false },
  { count: 10, badge: 'Mayla Ambassador', priorityBoostHours: null, permanentPriority: true },
];

const REFERRAL_STREAK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const REFERRAL_STREAK_COUNT = 3;
const REFERRED_REWARD_GOLD_DAYS = 1;

export function parseBadges(value: unknown): ReferralBadge[] {
  if (!Array.isArray(value)) return [];
  return value.filter((b): b is ReferralBadge =>
    typeof b === 'string' &&
    ['Connector', 'Social Butterfly', 'Inner Circle', 'Mayla Ambassador', 'Founding Member'].includes(b),
  );
}

function randomSuffix(length = 4): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function sanitizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

import { getAppBaseUrl } from '@/lib/app-url';

export { getAppBaseUrl } from '@/lib/app-url';

export function buildInviteLink(code: string): string {
  return `${getAppBaseUrl()}/join/${encodeURIComponent(code)}`;
}

export function buildWhatsAppShareText(code: string, referrerName?: string | null): string {
  const link = buildInviteLink(code);
  const who = referrerName?.trim() ? `${referrerName.split(' ')[0]} invited you` : 'A friend invited you';
  return `${who} to Mayla — verified social discovery for expats in the Middle East. Join with code ${code}: ${link}`;
}

export async function generateUniqueReferralCode(seedName?: string | null): Promise<string> {
  const base = sanitizeCode((seedName ?? 'MAYLA').split(' ')[0] ?? 'MAYLA') || 'MAYLA';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = `${base}${randomSuffix(4)}`;
    const existing = await db.user.findUnique({ where: { referralCode: code } });
    if (!existing) return code;
  }
  return `MAYLA${randomSuffix(6)}`;
}

export async function ensureReferralCode(userId: string): Promise<string> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { referralCode: true, name: true, profile: { select: { displayName: true } } },
  });
  if (!user) throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404);
  if (user.referralCode) return user.referralCode;

  const code = await generateUniqueReferralCode(user.profile?.displayName ?? user.name);
  await db.user.update({ where: { id: userId }, data: { referralCode: code } });
  return code;
}

export async function customizeReferralCode(userId: string, rawCode: string): Promise<string> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { referralCodeCustomized: true },
  });
  if (!user) throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404);
  if (user.referralCodeCustomized) {
    throw new AppError(ErrorCodes.CONFLICT, 'You can only customize your invite code once', 409);
  }

  const code = sanitizeCode(rawCode);
  if (code.length < 4 || code.length > 16) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Code must be 4–16 letters or numbers', 400);
  }

  const taken = await db.user.findFirst({ where: { referralCode: code, id: { not: userId } } });
  if (taken) throw new AppError(ErrorCodes.CONFLICT, 'That invite code is already taken', 409);

  await db.user.update({
    where: { id: userId },
    data: { referralCode: code, referralCodeCustomized: true },
  });
  return code;
}

export async function resolveReferrerByCode(code: string) {
  const normalized = sanitizeCode(code);
  if (!normalized) return null;
  return db.user.findUnique({
    where: { referralCode: normalized },
    select: {
      id: true,
      name: true,
      shareNameInInvites: true,
      profile: { select: { displayName: true } },
    },
  });
}

export async function applyReferralCode(referredUserId: string, rawCode: string) {
  const code = sanitizeCode(rawCode);
  if (!code) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid invite code', 400);

  const existing = await db.referral.findUnique({ where: { referredId: referredUserId } });
  if (existing) {
    throw new AppError(ErrorCodes.CONFLICT, 'You already used an invite code', 409);
  }

  const referrer = await resolveReferrerByCode(code);
  if (!referrer) throw new AppError(ErrorCodes.NOT_FOUND, 'Invite code not found', 404);
  if (referrer.id === referredUserId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'You cannot use your own invite code', 400);
  }

  return db.referral.create({
    data: {
      referrerId: referrer.id,
      referredId: referredUserId,
      code,
      status: 'PENDING',
    },
  });
}

async function extendSubscription(userId: string, tier: Tier, days: number) {
  const sub = await db.subscription.findUnique({ where: { userId } });
  const now = new Date();
  const base =
    sub?.expiresAt && sub.expiresAt > now && (sub.tier === tier || sub.tier === 'PLATINUM')
      ? sub.expiresAt
      : now;
  const expiresAt = new Date(base);
  expiresAt.setDate(expiresAt.getDate() + days);

  const nextTier =
    tier === 'PLATINUM'
      ? 'PLATINUM'
      : sub?.tier === 'PLATINUM'
        ? 'PLATINUM'
        : 'GOLD';

  await db.subscription.upsert({
    where: { userId },
    create: { userId, tier: nextTier, status: 'ACTIVE', expiresAt },
    update: { tier: nextTier, status: 'ACTIVE', expiresAt },
  });
}

function milestoneForCount(count: number): ReferralMilestone | null {
  let current: ReferralMilestone | null = null;
  for (const m of REFERRAL_MILESTONES) {
    if (count >= m.count) current = m;
  }
  return current;
}

function nextMilestone(count: number): ReferralMilestone | null {
  return REFERRAL_MILESTONES.find((m) => m.count > count) ?? null;
}

async function grantReferrerRewards(referrerId: string, completedCount: number) {
  const milestone = milestoneForCount(completedCount);
  if (!milestone) return null;

  const user = await db.user.findUnique({
    where: { id: referrerId },
    select: { referralBadges: true, priorityBoostUntil: true },
  });
  if (!user) return null;

  const badges = parseBadges(user.referralBadges);
  const newBadges = badges.includes(milestone.badge) ? badges : [...badges, milestone.badge];

  let priorityBoostUntil = user.priorityBoostUntil;
  if (milestone.priorityBoostHours) {
    const boost = new Date(Date.now() + milestone.priorityBoostHours * 60 * 60 * 1000);
    priorityBoostUntil = !priorityBoostUntil || boost > priorityBoostUntil ? boost : priorityBoostUntil;
  }
  if (milestone.permanentPriority) {
    const far = new Date();
    far.setFullYear(far.getFullYear() + 10);
    priorityBoostUntil = far;
  }

  await db.user.update({
    where: { id: referrerId },
    data: { referralBadges: newBadges, priorityBoostUntil },
  });

  await sendPushToUser(referrerId, {
    title: 'Referral milestone unlocked!',
    body: milestone.permanentPriority
      ? `You earned "${milestone.badge}" — permanent priority placement in Discover.`
      : `You earned "${milestone.badge}" — ${milestone.priorityBoostHours}h of priority placement in Discover.`,
    url: '/settings#invite',
  });

  return milestone;
}

async function checkReferralStreak(referrerId: string) {
  const since = new Date(Date.now() - REFERRAL_STREAK_WINDOW_MS);
  const recent = await db.referral.count({
    where: { referrerId, status: 'COMPLETED', completedAt: { gte: since } },
  });
  if (recent === REFERRAL_STREAK_COUNT) {
    const boost = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const user = await db.user.findUnique({
      where: { id: referrerId },
      select: { priorityBoostUntil: true },
    });
    const priorityBoostUntil =
      user?.priorityBoostUntil && user.priorityBoostUntil > boost
        ? user.priorityBoostUntil
        : boost;

    await db.user.update({ where: { id: referrerId }, data: { priorityBoostUntil } });
    await sendPushToUser(referrerId, {
      title: 'Referral streak bonus!',
      body: '3 friends joined in 7 days — 7 bonus days of priority placement.',
      url: '/settings#invite',
    });
  }
}

export async function completeReferralForUser(referredUserId: string) {
  const referral = await db.referral.findUnique({
    where: { referredId: referredUserId },
    include: { referred: { select: { verified: true } } },
  });
  if (!referral || referral.status === 'COMPLETED') return null;

  // The invite counts only once the invited person is verified: finishing the
  // form is free to fake. Checked here rather than at each call site, so
  // verification and admission can both trigger completion and neither can
  // hand out rewards for an unverified profile.
  if (!referral.referred.verified) return null;

  // Compare-and-swap: verification and admission can both see PENDING. Only the
  // update that still finds PENDING pays the reward.
  const { count } = await db.referral.updateMany({
    where: { id: referral.id, status: 'PENDING' },
    data: { status: 'COMPLETED', completedAt: new Date() },
  });
  if (count === 0) return null;

  await extendSubscription(referredUserId, 'GOLD', REFERRED_REWARD_GOLD_DAYS);

  const completedCount = await db.referral.count({
    where: { referrerId: referral.referrerId, status: 'COMPLETED' },
  });

  const milestone = await grantReferrerRewards(referral.referrerId, completedCount);
  await checkReferralStreak(referral.referrerId);

  return { referral, completedCount, milestone };
}

export async function getReferralStats(userId: string) {
  const code = await ensureReferralCode(userId);
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      referralBadges: true,
      priorityBoostUntil: true,
      name: true,
      shareNameInInvites: true,
      profile: { select: { displayName: true } },
    },
  });

  const [pending, completed] = await Promise.all([
    db.referral.count({ where: { referrerId: userId, status: 'PENDING' } }),
    db.referral.count({ where: { referrerId: userId, status: 'COMPLETED' } }),
  ]);

  const current = milestoneForCount(completed);
  const next = nextMilestone(completed);
  const displayName = user?.profile?.displayName ?? user?.name ?? 'Friend';

  return {
    code,
    inviteLink: buildInviteLink(code),
    // The inviter's name is opt-in: by default a link dropped in a group chat
    // does not reveal who sent it.
    whatsAppText: buildWhatsAppShareText(code, user?.shareNameInInvites ? displayName : null),
    pending,
    completed,
    badges: parseBadges(user?.referralBadges),
    shareNameInInvites: Boolean(user?.shareNameInInvites),
    currentMilestone: current,
    nextMilestone: next,
    progressToNext: next ? { current: completed, target: next.count } : null,
    priorityBoostActive: Boolean(user?.priorityBoostUntil && user.priorityBoostUntil > new Date()),
    canRevealFirstLike: completed >= 1,
  };
}

export async function hasReferralReveal(userId: string): Promise<boolean> {
  const completed = await db.referral.count({
    where: { referrerId: userId, status: 'COMPLETED' },
  });
  return completed >= 1;
}

export function userHasPriorityBoost(priorityBoostUntil: Date | null | undefined): boolean {
  return Boolean(priorityBoostUntil && priorityBoostUntil > new Date());
}
