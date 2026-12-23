import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { getDiscoverFeed } from '@/lib/discover';
import { findNearbyProfiles } from '@/lib/geo';
import { hashPhone } from '@/lib/contacts';
import { cleanup, makeUser, type MakeUserOptions } from './helpers';

afterAll(cleanup);
afterEach(() => {
  delete process.env.RAMADAN_START;
  delete process.env.RAMADAN_END;
});

// Downtown Dubai. Each test uses its own patch of the map so tests cannot see one another.
const BASE: [number, number] = [55.27, 25.2];
let patch = 0;
function area() {
  patch += 1;
  const lng = 10 + patch * 3; // ~300 km from every other test, beyond the default 100 km search radius
  return { origin: [lng, 25] as [number, number], at: (offsetMeters = 0): [number, number] => [lng + offsetMeters / 100_000, 25] };
}
void BASE;

const ids = (list: { userId: string }[]) => list.map((p) => p.userId);
const near = (origin: [number, number], viewerId: string, limit = 50, excludeSwiped = true) =>
  findNearbyProfiles(origin[1], origin[0], 50_000, viewerId, limit, { excludeSwiped });

describe('who may be shown', () => {
  it('returns nearby people nearest first', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    const [far, close, mid] = [await makeUser({ at: at(900) }), await makeUser({ at: at(100) }), await makeUser({ at: at(400) })];

    expect(ids(await near(origin, viewer.id))).toEqual([close.id, mid.id, far.id]);
  });

  it('respects the search radius', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    const inside = await makeUser({ at: at(1_000) });
    await makeUser({ at: at(80_000) });
    expect(ids(await near(origin, viewer.id))).toEqual([inside.id]);
  });

  it.each<[string, (candidate: string, viewer: string) => Promise<unknown>, Partial<MakeUserOptions>?]>([
    ['unverified', (c) => db.user.update({ where: { id: c }, data: { verified: false } })],
    ['not yet onboarded', (c) => db.user.update({ where: { id: c }, data: { onboardingCompleted: false } })],
    ['suspended', (c) => db.user.update({ where: { id: c }, data: { suspendedAt: new Date() } })],
    ['paused', (c) => db.profile.update({ where: { userId: c }, data: { profilePaused: true } })],
    ['blocked by the viewer', (c, v) => db.userBlock.create({ data: { blockerId: v, blockedId: c } })],
    ['has blocked the viewer', (c, v) => db.userBlock.create({ data: { blockerId: c, blockedId: v } })],
    ['already swiped on', (c, v) => db.swipe.create({ data: { fromUserId: v, toUserId: c, action: 'PASS' } })],
    [
      'shares a contact with the viewer',
      async (c, v) => {
        await db.contactHash.createMany({ data: [{ userId: v, phoneHash: 'shared-hash' }, { userId: c, phoneHash: 'shared-hash' }] });
      },
    ],
  ])('leaves out someone who is %s', async (_label, exclude) => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    const shown = await makeUser({ at: at(100) });
    const hidden = await makeUser({ at: at(200) });
    await exclude(hidden.id, viewer.id);

    expect(ids(await near(origin, viewer.id))).toEqual([shown.id]);
  });

  it('leaves out someone who holds the viewer\'s number in their contacts', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    await db.user.update({ where: { id: viewer.id }, data: { phone: '+971 50 123 4567' } });
    const hidden = await makeUser({ at: at(100) });
    await db.contactHash.create({ data: { userId: hidden.id, phoneHash: hashPhone('971501234567') } });
    expect(ids(await near(origin, viewer.id))).toEqual([]);
  });

  it('places someone who is travelling at their travel point, not at home', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    const traveller = await makeUser({ at: [-70, 10] }); // home is on another continent
    await db.$executeRaw`UPDATE profiles SET "travelModeEnabled" = true,
      "travelLocation" = ST_SetSRID(ST_MakePoint(${at(150)[0]}, ${at(150)[1]}), 4326)::geography WHERE "userId" = ${traveller.id}`;
    expect(ids(await near(origin, viewer.id))).toEqual([traveller.id]);
  });

  it('keeps people already swiped on from eating the result limit', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    // The five nearest are all swiped; the next three are fresh.
    for (let i = 1; i <= 5; i++) {
      const seen = await makeUser({ at: at(i * 10) });
      await db.swipe.create({ data: { fromUserId: viewer.id, toUserId: seen.id, action: 'PASS' } });
    }
    const fresh = await Promise.all([6, 7, 8].map((i) => makeUser({ at: at(i * 10) })));

    expect(ids(await near(origin, viewer.id, 3))).toEqual(fresh.map((u) => u.id));
  });

  it('shows swiped people in the Nearby list, which is not a deck', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0) });
    const seen = await makeUser({ at: at(100) });
    await db.swipe.create({ data: { fromUserId: viewer.id, toUserId: seen.id, action: 'PASS' } });
    expect(ids(await near(origin, viewer.id, 50, false))).toEqual([seen.id]);
  });
});

describe('the Discover feed', () => {
  const feed = async (viewerId: string, origin: [number, number]) =>
    (await getDiscoverFeed(viewerId, { latitude: origin[1], longitude: origin[0], limit: 20 })).profiles.map((p) => p.userId).sort();

  it('applies the viewer\'s preferences', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0), gender: 'MALE' });
    await db.userPreference.create({ data: { userId: viewer.id, genderPref: ['FEMALE'] } });
    const woman = await makeUser({ at: at(100), gender: 'FEMALE' });
    await makeUser({ at: at(200), gender: 'MALE' });
    expect(await feed(viewer.id, origin)).toEqual([woman.id]);
  });

  it('ranks by shared language but only excludes when it is a dealbreaker', async () => {
    const { origin, at } = area();
    const viewer = await makeUser({ at: at(0), languages: ['en'] });
    await db.userPreference.create({ data: { userId: viewer.id, languages: ['en'] } });
    const shared = await makeUser({ at: at(100), languages: ['en'] });
    const different = await makeUser({ at: at(200), languages: ['ml'] });

    expect(await feed(viewer.id, origin)).toEqual([shared.id, different.id].sort());

    await db.userPreference.update({ where: { userId: viewer.id }, data: { dealbreakers: { language: '1' } } });
    expect(await feed(viewer.id, origin)).toEqual([shared.id]);
  });

  describe('during Ramadan', () => {
    const duringRamadan = () => {
      const now = new Date();
      process.env.RAMADAN_START = new Date(now.getTime() - 864e5).toISOString().slice(0, 10);
      process.env.RAMADAN_END = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
    };

    it('hides someone on a break and gives them no deck', async () => {
      duringRamadan();
      const { origin, at } = area();
      const viewer = await makeUser({ at: at(0), goal: 'RELATIONSHIP' });
      const resting = await makeUser({ at: at(100), goal: 'RELATIONSHIP' });
      await db.profile.update({ where: { userId: resting.id }, data: { ramadanMode: 'PAUSE' } });

      expect(ids(await near(origin, viewer.id))).toEqual([]);

      await db.profile.update({ where: { userId: viewer.id }, data: { ramadanMode: 'PAUSE' } });
      const result = await getDiscoverFeed(viewer.id, { latitude: origin[1], longitude: origin[0] });
      expect(result).toMatchObject({ profiles: [], onRamadanBreak: true });
    });

    it('shows marriage-minded-only people to each other and to no one else', async () => {
      duringRamadan();
      const { origin, at } = area();
      const casual = await makeUser({ at: at(0), goal: 'CASUAL_DATING' });
      const serious = await makeUser({ at: at(100), goal: 'MARRIAGE' });
      const strict = await makeUser({ at: at(200), goal: 'LIFE_PARTNER' });
      await db.profile.update({ where: { userId: strict.id }, data: { ramadanMode: 'MARRIAGE_ONLY' } });

      expect(ids(await near(origin, casual.id))).toEqual([serious.id]);
      expect(ids(await near(origin, serious.id)).sort()).toEqual([casual.id, strict.id].sort());
      expect(ids(await near(origin, strict.id))).toEqual([serious.id]);
    });

    it('changes nothing outside Ramadan', async () => {
      process.env.RAMADAN_START = '2020-01-01';
      process.env.RAMADAN_END = '2020-01-30';
      const { origin, at } = area();
      const viewer = await makeUser({ at: at(0) });
      const resting = await makeUser({ at: at(100) });
      await db.profile.update({ where: { userId: resting.id }, data: { ramadanMode: 'PAUSE' } });
      expect(ids(await near(origin, viewer.id))).toEqual([resting.id]);
    });
  });
});
