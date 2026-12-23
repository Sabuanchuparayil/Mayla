import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { PUT as finishOnboarding } from '@/app/api/users/me/route';
import { PATCH as patchProfile } from '@/app/api/users/me/profile/route';
import { admitUsers, admitWaitlistedMenInUserCity } from '@/lib/admission';
import { evaluateCityGate, getWaitlistStatus } from '@/lib/city-gate';
import { awardFoundingMember } from '@/lib/founding';
import { applyReferralCode, completeReferralForUser, ensureReferralCode } from '@/lib/referral';
import { body, cleanup, makeUser, request, tokenFor } from './helpers';

afterAll(cleanup);
afterEach(() => {
  delete process.env.CITY_GATE_MIN_WOMEN;
  delete process.env.CITY_GATE_MEN_PER_WOMAN;
  delete process.env.FOUNDING_MEMBER_LIMIT;
});

let cityCounter = 0;
const newCity = () => `TestCity-${Date.now()}-${++cityCounter}`;

const form = (overrides: Record<string, unknown> = {}) => ({
  name: 'Sam',
  birthDate: '1994-05-05T00:00:00.000Z',
  gender: 'FEMALE',
  relationshipGoal: 'RELATIONSHIP',
  photos: ['uploads/x/photos/a.jpg'],
  ...overrides,
});

const submit = async (user: Awaited<ReturnType<typeof makeUser>>, payload: unknown) =>
  body<any>(await finishOnboarding(request('PUT', '/api/users/me', { token: await tokenFor(user), body: payload })));

const fresh = (options: Parameters<typeof makeUser>[0] = {}) =>
  makeUser({ onboardingCompleted: false, profile: false, ...options });

describe('finishing signup', () => {
  it('takes the short form: photo, name, birthday, gender and intent', async () => {
    const user = await fresh();
    const res = await submit(user, form());
    expect(res.status).toBe(200);

    expect(await db.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ onboardingCompleted: true });
    expect(await db.profile.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
      relationshipGoal: 'RELATIONSHIP',
      nationality: null,
    });
    // Admission gives them everything the app expects of an admitted person.
    expect(await db.subscription.findUnique({ where: { userId: user.id } })).toMatchObject({ tier: 'FREE' });
    expect(await db.userPreference.findUnique({ where: { userId: user.id } })).toMatchObject({ genderPref: ['MALE'] });
  });

  it('needs a photo', async () => {
    const res = await submit(await fresh(), form({ photos: [] }));
    expect(res.status).toBe(422);
  });

  it('turns skipped optional answers into nothing rather than errors', async () => {
    const user = await fresh();
    const res = await submit(user, form({ nationality: undefined, languages: undefined, city: undefined }));
    expect(res.status).toBe(200);
  });

  it('does not erase richer answers when the short form is sent again', async () => {
    const user = await fresh();
    await submit(user, form());
    await db.profile.update({ where: { userId: user.id }, data: { education: 'Masters', interests: ['coffee'] } });
    await db.user.update({ where: { id: user.id }, data: { onboardingCompleted: false } });

    await submit(user, form({ name: 'Sam 2' }));
    expect(await db.profile.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
      displayName: 'Sam 2',
      education: 'Masters',
      interests: ['coffee'],
    });
  });

  it('stores languages as codes whatever labels the client sent', async () => {
    const user = await fresh();
    await submit(user, form({ languages: ['Arabic', 'English'] }));
    expect((await db.profile.findUniqueOrThrow({ where: { userId: user.id } })).languages).toEqual(['ar', 'en']);
  });
});

describe('the city gate', () => {
  it('is off unless configured', async () => {
    const man = await fresh({ gender: 'MALE' });
    const res = await submit(man, form({ gender: 'MALE', city: newCity() }));
    expect(res.status).toBe(200);
  });

  it('waitlists a man in a city without enough verified women, and tells him his place', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const city = newCity();
    const [first, second] = [await fresh({ gender: 'MALE' }), await fresh({ gender: 'MALE' })];

    const a = await submit(first, form({ gender: 'MALE', city }));
    expect(a.status).toBe(202);
    expect(a.json.data.waitlist).toMatchObject({ city, position: 1 });
    expect((await db.user.findUniqueOrThrow({ where: { id: first.id } })).onboardingCompleted).toBe(false);

    const b = await submit(second, form({ gender: 'MALE', city }));
    expect(b.json.data.waitlist.position).toBe(2);

    // Resubmitting keeps his place instead of moving him behind himself.
    expect((await submit(first, form({ gender: 'MALE', city }))).json.data.waitlist.position).toBe(1);
    expect(await getWaitlistStatus(first.id)).toMatchObject({ position: 1 });
  });

  it('never gates women, and asks a man for a city', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '5';
    expect((await submit(await fresh({ gender: 'FEMALE' }), form({ city: newCity() }))).status).toBe(200);

    const noCity = await submit(await fresh({ gender: 'MALE' }), form({ gender: 'MALE' }));
    expect(noCity.status).toBe(422);
    expect(noCity.json.error.details).toEqual({ field: 'city' });
  });

  it('gates every gender that is not a woman, including non-binary', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const city = newCity();
    const person = await fresh({ gender: 'NON_BINARY' });
    const res = await submit(person, form({ gender: 'NON_BINARY', city }));
    expect(res.status).toBe(202);
    expect((await db.user.findUniqueOrThrow({ where: { id: person.id } })).onboardingCompleted).toBe(false);
  });

  it('lets only one of two men take the last seat', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    process.env.CITY_GATE_MEN_PER_WOMAN = '1';
    const city = newCity();
    await makeUser({ gender: 'FEMALE', city, verified: true });
    const [a, b] = [await fresh({ gender: 'MALE' }), await fresh({ gender: 'MALE' })];

    const results = await Promise.all([
      submit(a, form({ gender: 'MALE', city })),
      submit(b, form({ gender: 'MALE', city })),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 202)).toHaveLength(1);
  });

  it('refuses a gender or city change that would skip the gate', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const city = newCity();
    const woman = await makeUser({ gender: 'FEMALE', city, verified: false });
    const token = await tokenFor(woman);

    const res = await body<any>(
      await patchProfile(
        request('PATCH', '/api/users/me/profile', { token, body: { gender: 'MALE', city } }),
      ),
    );
    expect(res.status).toBe(409);
    expect((await db.profile.findUniqueOrThrow({ where: { userId: woman.id } })).gender).toBe('FEMALE');
  });

  it('refuses the old single-name signup, which has no city to judge', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const res = await submit(await fresh({ gender: 'MALE' }), { name: 'Sneaky' });
    expect(res.status).toBe(422);
  });

  it('never sends someone already in back to the queue', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '3';
    const man = await makeUser({ gender: 'MALE', city: newCity() });
    const res = await submit(man, form({ gender: 'MALE', city: newCity() }));
    expect(res.status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: man.id } })).onboardingCompleted).toBe(true);
    expect(await db.waitlistEntry.count({ where: { userId: man.id } })).toBe(0);
  });

  it('lets the waitlist in when a woman there is verified, oldest first', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const city = newCity();
    const men = [await fresh({ gender: 'MALE' }), await fresh({ gender: 'MALE' })];
    for (const man of men) await submit(man, form({ gender: 'MALE', city }));

    const woman = await makeUser({ gender: 'FEMALE', city, verified: true });
    expect(await admitWaitlistedMenInUserCity(woman.id)).toBe(2);

    for (const man of men) {
      expect(await db.user.findUniqueOrThrow({ where: { id: man.id } })).toMatchObject({ onboardingCompleted: true });
      expect(await db.waitlistEntry.count({ where: { userId: man.id } })).toBe(0);
      expect(await db.auditLog.count({ where: { userId: man.id, resource: 'waitlist-sweep' } })).toBe(1);
    }
  });

  it('admits only as many men as the ratio allows, oldest first', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    process.env.CITY_GATE_MEN_PER_WOMAN = '1';
    const city = newCity();
    const men = [await fresh({ gender: 'MALE' }), await fresh({ gender: 'MALE' })];
    for (const man of men) {
      await submit(man, form({ gender: 'MALE', city }));
      await new Promise((r) => setTimeout(r, 15));
    }

    const woman = await makeUser({ gender: 'FEMALE', city, verified: true });
    expect(await admitWaitlistedMenInUserCity(woman.id)).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: men[0]!.id } })).onboardingCompleted).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: men[1]!.id } })).onboardingCompleted).toBe(false);
    expect((await evaluateCityGate(city, 'MALE', men[1]!.id)).allowed).toBe(false);
  });

  it('admits each waiting man once when two sweeps run at the same moment', async () => {
    process.env.CITY_GATE_MIN_WOMEN = '1';
    const city = newCity();
    const man = await fresh({ gender: 'MALE' });
    await submit(man, form({ gender: 'MALE', city }));
    const woman = await makeUser({ gender: 'FEMALE', city, verified: true });

    await Promise.all([admitWaitlistedMenInUserCity(woman.id), admitWaitlistedMenInUserCity(woman.id)]);
    expect(await db.auditLog.count({ where: { userId: man.id, resource: 'waitlist-sweep' } })).toBe(1);
  });
});

describe('founding members', () => {
  it('awards exactly the limit, even when everyone is admitted at once', async () => {
    process.env.FOUNDING_MEMBER_LIMIT = '2';
    // Earlier tests' members may already hold seats; only the delta matters.
    const holdersBefore = await db.user.count({ where: { referralBadges: { array_contains: ['Founding Member'] } } });
    const users = await Promise.all(Array.from({ length: 5 }, () => makeUser()));

    const results = await Promise.all(users.map((u) => awardFoundingMember(u.id)));
    const awarded = results.filter(Boolean).length;
    expect(awarded).toBe(Math.max(0, 2 - holdersBefore));
  });
});

describe('invites', () => {
  it('only pay out once the invited person is verified', async () => {
    const referrer = await makeUser();
    const invited = await makeUser({ verified: false });
    const code = await ensureReferralCode(referrer.id);
    await applyReferralCode(invited.id, code);

    expect(await completeReferralForUser(invited.id)).toBeNull();
    expect((await db.referral.findUniqueOrThrow({ where: { referredId: invited.id } })).status).toBe('PENDING');

    await db.user.update({ where: { id: invited.id }, data: { verified: true } });
    expect(await completeReferralForUser(invited.id)).not.toBeNull();
    expect((await db.referral.findUniqueOrThrow({ where: { referredId: invited.id } })).status).toBe('COMPLETED');
    // Completing again does not pay again.
    expect(await completeReferralForUser(invited.id)).toBeNull();
  });

  it('pays the referred reward once when completion races', async () => {
    const referrer = await makeUser();
    const invited = await makeUser({ verified: true });
    const code = await ensureReferralCode(referrer.id);
    await applyReferralCode(invited.id, code);

    const results = await Promise.all([
      completeReferralForUser(invited.id),
      completeReferralForUser(invited.id),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const sub = await db.subscription.findUnique({ where: { userId: invited.id } });
    expect(sub?.tier).toBe('GOLD');
    const days = ((sub?.expiresAt?.getTime() ?? 0) - Date.now()) / 864e5;
    expect(days).toBeGreaterThan(0.5);
    expect(days).toBeLessThan(1.5);
  });

  it('cannot be used on yourself or twice', async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const code = await ensureReferralCode(a.id);
    await expect(applyReferralCode(a.id, code)).rejects.toMatchObject({ status: 400 });
    await applyReferralCode(b.id, code);
    await expect(applyReferralCode(b.id, code)).rejects.toMatchObject({ status: 409 });
  });

  it('is applied for a person who arrives with one', async () => {
    const referrer = await makeUser();
    const code = await ensureReferralCode(referrer.id);
    const user = await fresh();
    await admitUsers([{ userId: user.id, gender: 'FEMALE', referralCode: code }], { origin: 'onboarding' });
    expect(await db.referral.findUnique({ where: { referredId: user.id } })).toMatchObject({ referrerId: referrer.id });
  });
});
