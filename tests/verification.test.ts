import { afterAll, describe, expect, it } from 'vitest';
import { POST as verifySelfie } from '@/app/api/verification/selfie/route';
import { db } from '@/lib/db';
import { body, cleanup, makeUser, request, tokenFor } from './helpers';

afterAll(cleanup);

describe('selfie verification', () => {
  it('rejects a profile photo submitted as the selfie', async () => {
    const user = await makeUser({ verified: false });
    const photo = `uploads/${user.id}/photos/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg`;
    await db.profile.update({ where: { userId: user.id }, data: { photos: [photo] } });

    const res = await body<any>(
      await verifySelfie(
        request('POST', '/api/verification/selfie', {
          token: await tokenFor(user),
          body: { imageKey: photo },
        }),
      ),
    );
    expect(res.status).toBe(422);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).verified).toBe(false);
    expect((await db.profile.findUniqueOrThrow({ where: { userId: user.id } })).photos).toEqual([photo]);
  });

  it('accepts a selfie key that belongs to the caller', async () => {
    const user = await makeUser({ verified: false });
    const photo = `uploads/${user.id}/photos/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg`;
    const selfie = `uploads/${user.id}/selfies/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jpg`;
    await db.profile.update({ where: { userId: user.id }, data: { photos: [photo] } });

    const res = await body<any>(
      await verifySelfie(
        request('POST', '/api/verification/selfie', {
          token: await tokenFor(user),
          body: { imageKey: selfie },
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(res.json.data.verified).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).verified).toBe(true);
  });
});
