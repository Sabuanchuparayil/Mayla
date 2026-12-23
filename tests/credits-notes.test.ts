import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { activateBoost } from '@/lib/boost';
import { getBalances, grantCredits, spendCredits } from '@/lib/credits';
import { recordSwipe, undoLastSwipe } from '@/lib/discover';
import { getLikesYou, revealLike } from '@/lib/likes-you';
import { cleanup, makeUser } from './helpers';

afterAll(cleanup);

describe('credit ledger', () => {
  it('credits once per idempotency key', async () => {
    const user = await makeUser();
    expect(await grantCredits(user.id, 'NOTE', 3, 'test', `k-${user.id}`)).toBe(true);
    expect(await grantCredits(user.id, 'NOTE', 3, 'test', `k-${user.id}`)).toBe(false);
    expect((await getBalances(user.id)).NOTE).toBe(3);
  });

  it('spends once per key and refuses to go below zero, leaving nothing behind', async () => {
    const user = await makeUser();
    await grantCredits(user.id, 'NOTE', 1, 'test', `g-${user.id}`);

    let ran = 0;
    expect(await spendCredits(user.id, 'NOTE', `s1-${user.id}`, { reason: 't' }, async () => { ran += 1; })).toBe(true);
    // A retry of the same request is a no-op, not a second charge or a second effect.
    expect(await spendCredits(user.id, 'NOTE', `s1-${user.id}`, { reason: 't' }, async () => { ran += 1; })).toBe(false);
    expect(ran).toBe(1);

    await expect(
      spendCredits(user.id, 'NOTE', `s2-${user.id}`, { reason: 't' }, async () => { ran += 1; }),
    ).rejects.toMatchObject({ status: 402 });
    expect(ran).toBe(1);
    expect((await getBalances(user.id)).NOTE).toBe(0);
    // The failed spend left no ledger row, so it can be retried after a top-up.
    expect(await db.creditLedger.count({ where: { idempotencyKey: `s2-${user.id}` } })).toBe(0);
  });

  it('lets concurrent spends take only what is there', async () => {
    const user = await makeUser();
    await grantCredits(user.id, 'BOOST', 2, 'test', `c-${user.id}`);
    const results = await Promise.allSettled(
      [1, 2, 3, 4].map((i) => spendCredits(user.id, 'BOOST', `p${i}-${user.id}`, { reason: 't' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect((await getBalances(user.id)).BOOST).toBe(0);
  });
});

describe('notes on a like', () => {
  const noteTo = (from: string, to: string, text: string) => recordSwipe(from, to, 'LIKE', text);

  it('gives one free note a day, then charges a credit', async () => {
    const [from, a, b] = [await makeUser(), await makeUser(), await makeUser()];
    await grantCredits(from.id, 'NOTE', 1, 'test', `n-${from.id}`);

    await noteTo(from.id, a.id, 'first is free');
    expect((await getBalances(from.id)).NOTE).toBe(1);
    await noteTo(from.id, b.id, 'second costs one');
    expect((await getBalances(from.id)).NOTE).toBe(0);
  });

  it('does not charge twice for editing a note to the same person', async () => {
    const [from, a, b] = [await makeUser(), await makeUser(), await makeUser()];
    await grantCredits(from.id, 'NOTE', 2, 'test', `e-${from.id}`);
    await noteTo(from.id, a.id, 'uses the free one');
    await noteTo(from.id, b.id, 'paid');
    const before = (await getBalances(from.id)).NOTE;
    await noteTo(from.id, b.id, 'edited');
    expect((await getBalances(from.id)).NOTE).toBe(before);
    expect((await db.swipe.findFirstOrThrow({ where: { fromUserId: from.id, toUserId: b.id } })).note).toBe('edited');
  });

  it('refuses without credits and saves no swipe at all', async () => {
    const [from, a, b] = [await makeUser(), await makeUser(), await makeUser()];
    await noteTo(from.id, a.id, 'free one used');
    await expect(noteTo(from.id, b.id, 'nothing left')).rejects.toMatchObject({ status: 402 });
    expect(await db.swipe.count({ where: { fromUserId: from.id, toUserId: b.id } })).toBe(0);
  });

  it('rejects a note over 200 characters before charging anything', async () => {
    const [from, a] = [await makeUser(), await makeUser()];
    await expect(noteTo(from.id, a.id, 'x'.repeat(201))).rejects.toMatchObject({ status: 422 });
    expect(await db.swipe.count({ where: { fromUserId: from.id } })).toBe(0);
  });

  it('keeps a note off a pass', async () => {
    const [from, a] = [await makeUser(), await makeUser()];
    await recordSwipe(from.id, a.id, 'PASS', 'ignored');
    expect((await db.swipe.findFirstOrThrow({ where: { fromUserId: from.id } })).note).toBeNull();
  });

  it('stores a paid note again after the like is undone', async () => {
    const [from, a, b] = [await makeUser(), await makeUser(), await makeUser()];
    await grantCredits(from.id, 'NOTE', 1, 'test', `u-${from.id}`);
    await noteTo(from.id, a.id, 'uses the free one');
    await noteTo(from.id, b.id, 'paid');
    expect((await getBalances(from.id)).NOTE).toBe(0);

    await undoLastSwipe(from.id, b.id);
    expect((await getBalances(from.id)).NOTE).toBe(1);
    expect(await db.swipe.count({ where: { fromUserId: from.id, toUserId: b.id } })).toBe(0);

    await noteTo(from.id, b.id, 'paid again');
    expect((await db.swipe.findFirstOrThrow({ where: { fromUserId: from.id, toUserId: b.id } })).note).toBe(
      'paid again',
    );
    expect((await getBalances(from.id)).NOTE).toBe(0);
  });
});

describe('reveal', () => {
  it('unblurs one like for one credit, once', async () => {
    const [admirer, viewer] = [await makeUser({ name: 'Admirer' }), await makeUser()];
    await recordSwipe(admirer.id, viewer.id, 'LIKE', 'hello you');
    await grantCredits(viewer.id, 'REVEAL', 1, 'test', `r-${viewer.id}`);

    const before = (await getLikesYou(viewer.id)).likes[0]!;
    expect(before).toMatchObject({ blurred: true, note: null, hasNote: true });

    expect(await revealLike(viewer.id, admirer.id, 'reveal-key-1')).toEqual({ revealed: true, charged: true });
    expect(await revealLike(viewer.id, admirer.id, 'reveal-key-2')).toEqual({ revealed: true, charged: false });
    expect((await getBalances(viewer.id)).REVEAL).toBe(0);

    const after = (await getLikesYou(viewer.id)).likes[0]!;
    expect(after).toMatchObject({ blurred: false, note: 'hello you', displayName: 'Admirer' });
  });

  it('cannot reveal a like that does not exist', async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    await grantCredits(a.id, 'REVEAL', 1, 'test', `x-${a.id}`);
    await expect(revealLike(a.id, b.id, 'reveal-key-x')).rejects.toMatchObject({ status: 404 });
    expect((await getBalances(a.id)).REVEAL).toBe(1);
  });
});

describe('boost', () => {
  it('spends one credit for an hour, stacking and idempotent', async () => {
    const user = await makeUser();
    await grantCredits(user.id, 'BOOST', 2, 'test', `b-${user.id}`);

    const first = await activateBoost(user.id, 'boost-key-1');
    expect(first.charged).toBe(true);
    expect(first.boostedUntil.getTime() - Date.now()).toBeGreaterThan(55 * 60_000);

    expect((await activateBoost(user.id, 'boost-key-1')).charged).toBe(false);

    const second = await activateBoost(user.id, 'boost-key-2');
    expect(second.boostedUntil.getTime() - first.boostedUntil.getTime()).toBeGreaterThanOrEqual(59 * 60_000);
    expect((await getBalances(user.id)).BOOST).toBe(0);
  });

  it('does not spend a credit for someone who already holds long-term priority', async () => {
    const user = await makeUser();
    await db.user.update({ where: { id: user.id }, data: { priorityBoostUntil: new Date(Date.now() + 365 * 864e5) } });
    await grantCredits(user.id, 'BOOST', 1, 'test', `f-${user.id}`);
    await expect(activateBoost(user.id, 'boost-key-f')).rejects.toMatchObject({ status: 409 });
    expect((await getBalances(user.id)).BOOST).toBe(1);
  });
});
