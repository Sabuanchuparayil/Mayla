import { db } from '@/lib/db';
import { ramadanAround } from '@/lib/ramadan';
import { seatsLeft } from '@/lib/tickets';

export type TodayRow = { key: string; text: string; href: string; cta: string };

const MAX_ROWS = 3;

/**
 * What needs this person's attention right now, most important first. Status is
 * not a feature: when nothing needs doing this is empty and the deck speaks for
 * itself.
 */
export async function getTodayRows(userId: string, verified: boolean): Promise<TodayRow[]> {
  const rows: TodayRow[] = [];

  if (!verified) {
    rows.push({
      key: 'verify',
      text: 'Verify to be seen — unverified profiles stay out of Discover',
      href: '/verify/selfie',
      cta: 'Verify now',
    });
  }

  const [liked, profile] = await Promise.all([
    // Likes not yet answered: people who liked me, minus anyone I have swiped on.
    db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM swipes s
      JOIN users u ON u.id = s."fromUserId" AND u."suspendedAt" IS NULL
      WHERE s."toUserId" = ${userId} AND s.action = 'LIKE'
        AND NOT EXISTS (
          SELECT 1 FROM swipes m
          WHERE m."fromUserId" = ${userId} AND m."toUserId" = s."fromUserId"
        )`,
    db.profile.findUnique({ where: { userId }, select: { city: true, ramadanChoiceYear: true } }),
  ]);

  const likeCount = Number(liked[0]?.n ?? 0);
  if (likeCount > 0) {
    rows.push({
      key: 'likes',
      text: `${likeCount} ${likeCount === 1 ? 'person likes' : 'people like'} you`,
      href: '/likes',
      cta: 'See who',
    });
  }

  // A week before and throughout Ramadan, ask once how they want to use Mayla.
  // Taking a break is offered as an equal choice, never as giving up.
  const ramadan = ramadanAround(new Date(), 7);
  if (ramadan && profile?.ramadanChoiceYear !== ramadan.year) {
    rows.push({
      key: 'ramadan',
      text: 'Ramadan Mubarak — choose how you would like to use Mayla this month. A quiet break is always fine.',
      href: '/settings#ramadan',
      cta: 'Choose',
    });
  }

  if (profile?.city) {
    const events = await db.communityEvent.findMany({
      where: { startsAt: { gt: new Date() }, city: { equals: profile.city, mode: 'insensitive' } },
      orderBy: { startsAt: 'asc' },
      take: 10,
    });
    // In Ramadan the iftar gatherings are the event worth surfacing first.
    if (ramadan?.active) events.sort((a, b) => Number(b.category === 'Iftar') - Number(a.category === 'Iftar'));
    for (const event of events) {
      const left = await seatsLeft(event.id, event.maxAttendees);
      if (left === 0) continue;
      const day = event.startsAt.toLocaleDateString('en', { weekday: 'long' });
      rows.push({
        key: 'event',
        text: `${day}: ${event.title}${left !== null ? ` — ${left} spot${left === 1 ? '' : 's'} left` : ''}`,
        href: '/events',
        cta: 'View',
      });
      break;
    }
  }

  return rows.slice(0, MAX_ROWS);
}
