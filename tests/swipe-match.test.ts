import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { DELETE as undoSwipe, POST as swipe } from '@/app/api/discover/swipe/route';
import { recordSwipe } from '@/lib/discover';
import { body, cleanup, makeUser, request, tokenFor } from './helpers';

afterAll(cleanup);

const like = async (token: string, targetUserId: string, note?: string) =>
  body<any>(await swipe(request('POST', '/api/discover/swipe', { token, body: { targetUserId, action: 'LIKE', note } })));

describe('likes and matches', () => {
  it('a one-sided like is not a match; the reciprocal like is', async () => {
    const [a, b] = [await makeUser({ gender: 'MALE' }), await makeUser({ gender: 'FEMALE' })];

    expect(await recordSwipe(a.id, b.id, 'LIKE')).toMatchObject({ matched: false });
    const second = await recordSwipe(b.id, a.id, 'LIKE');
    expect(second.matched).toBe(true);

    const [userAId, userBId] = [a.id, b.id].sort();
    const match = await db.match.findUniqueOrThrow({ where: { userAId_userBId: { userAId: userAId!, userBId: userBId! } } });
    expect(match.status).toBe('ACCEPTED');
    expect(second.matchId).toBe(match.id);
  });

  it('a pass never matches, even against a like', async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    await recordSwipe(a.id, b.id, 'LIKE');
    expect(await recordSwipe(b.id, a.id, 'PASS')).toEqual({ matched: false });
    expect(await db.match.count({ where: { status: 'ACCEPTED', OR: [{ userAId: a.id }, { userBId: a.id }] } })).toBe(0);
  });

  it('cannot swipe on yourself', async () => {
    const a = await makeUser();
    await expect(recordSwipe(a.id, a.id, 'LIKE')).rejects.toMatchObject({ status: 422 });
  });

  it('swiping twice on the same person keeps one row, with the latest action', async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    await recordSwipe(a.id, b.id, 'PASS');
    await recordSwipe(a.id, b.id, 'LIKE');
    const rows = await db.swipe.findMany({ where: { fromUserId: a.id, toUserId: b.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe('LIKE');
  });
});

describe('blocking', () => {
  it.each([
    ['blocker', true],
    ['blocked', false],
  ])('stops a like from the %s side', async (_label, blockerSwipes) => {
    const [a, b] = [await makeUser(), await makeUser()];
    await db.userBlock.create({ data: { blockerId: a.id, blockedId: b.id } });

    const [from, to] = blockerSwipes ? [a, b] : [b, a];
    const res = await like(await tokenFor(from), to.id);
    expect(res.status).toBe(403);
    expect(await db.swipe.count({ where: { fromUserId: from.id, toUserId: to.id } })).toBe(0);
  });
});

describe('daily swipe limit', () => {
  it('stops a free user at the limit with a 403', async () => {
    const user = await makeUser();
    const token = await tokenFor(user);
    const targets = await Promise.all(Array.from({ length: 21 }, () => makeUser()));

    for (const target of targets.slice(0, 20)) {
      expect((await like(token, target.id)).status).toBe(200);
    }
    const over = await like(token, targets[20]!.id);
    expect(over.status).toBe(403);
    expect(over.json.error.message).toMatch(/Daily swipe limit/);
  });

  it('does not limit a paying user', async () => {
    const user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'GOLD', status: 'ACTIVE', expiresAt: new Date(Date.now() + 864e5) } });
    const token = await tokenFor(user);
    const targets = await Promise.all(Array.from({ length: 22 }, () => makeUser()));

    const statuses = [];
    for (const target of targets) statuses.push((await like(token, target.id)).status);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('gives the swipe back when it is undone', async () => {
    const user = await makeUser();
    const target = await makeUser();
    const token = await tokenFor(user);
    await like(token, target.id);

    const undone = await body(await undoSwipe(request('DELETE', '/api/discover/swipe', { token, body: { targetUserId: target.id } })));
    expect(undone.status).toBe(200);
    expect(await db.swipe.count({ where: { fromUserId: user.id, toUserId: target.id } })).toBe(0);
  });
});
