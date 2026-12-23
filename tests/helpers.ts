import { db } from '@/lib/db';
import { signAccessToken } from '@/lib/auth/jwt';
import type { User } from '@/generated/prisma/client';

export const EMAIL_SUFFIX = '@test.mayla';

let counter = 0;
const run = Math.random().toString(36).slice(2, 8);

export type MakeUserOptions = {
  name?: string;
  gender?: 'MALE' | 'FEMALE' | 'NON_BINARY' | 'OTHER';
  city?: string;
  country?: string;
  verified?: boolean;
  onboardingCompleted?: boolean;
  goal?: string;
  languages?: string[];
  nationality?: string;
  /** [longitude, latitude]; when set the profile is placed on the map. */
  at?: [number, number];
  profile?: boolean;
};

/** A real user row (and profile) with a unique address, removed again by `cleanup()`. */
export async function makeUser(options: MakeUserOptions = {}): Promise<User> {
  counter += 1;
  const tag = `${options.name ?? 'u'}-${run}-${counter}`;
  const user = await db.user.create({
    data: {
      email: `${tag}${EMAIL_SUFFIX}`,
      name: options.name ?? 'Test',
      verified: options.verified ?? true,
      onboardingCompleted: options.onboardingCompleted ?? true,
    },
  });

  if (options.profile !== false) {
    await db.profile.create({
      data: {
        userId: user.id,
        displayName: options.name ?? 'Test',
        gender: options.gender ?? null,
        city: options.city ?? null,
        country: options.country ?? 'AE',
        relationshipGoal: (options.goal as never) ?? null,
        nationality: options.nationality ?? null,
        languages: options.languages ?? [],
        birthDate: new Date('1992-01-01T00:00:00Z'),
      },
    });
    if (options.at) {
      const [lng, lat] = options.at;
      await db.$executeRaw`
        UPDATE profiles SET location = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography,
          latitude = ${lat}, longitude = ${lng} WHERE "userId" = ${user.id}`;
    }
  }
  return user;
}

export async function tokenFor(user: Pick<User, 'id' | 'email' | 'role'>): Promise<string> {
  return signAccessToken({ sub: user.id, email: user.email ?? user.id, role: user.role });
}

type RequestOptions = { body?: unknown; token?: string; headers?: Record<string, string> };

/** A Request as a client would send it, for calling route handlers directly. */
export function request(method: string, path: string, { body, token, headers }: RequestOptions = {}): Request {
  return new Request(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

export async function body<T = any>(response: Response): Promise<{ status: number; json: T }> {
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : null) as T };
}

/** Removes everything the tests created. Cascades take profiles, swipes, matches, credits and so on. */
export async function cleanup(): Promise<void> {
  await db.communityEvent.deleteMany({ where: { title: { startsWith: 'T:' } } });
  await db.stripeEvent.deleteMany({ where: { id: { startsWith: 'evt_test_' } } });
  await db.user.deleteMany({ where: { email: { endsWith: EMAIL_SUFFIX } } });
}
