import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as me } from '@/app/api/users/me/route';
import { GET as socketToken } from '@/app/api/auth/socket-token/route';
import { generateOtp, sendOtp, verifyOtp } from '@/lib/otp';
import { signSocketToken, verifyAccessToken, verifySocketToken } from '@/lib/auth/jwt';
import { body, cleanup, EMAIL_SUFFIX, makeUser, request, tokenFor } from './helpers';

afterAll(cleanup);

// Each call gets its own "client" so the per-IP rate limits of other tests do not bleed in.
// Rate-limit counters live in Redis for 15 minutes, so a fixed address would remember the previous run.
let ipCounter = 0;
const runOctet = Math.floor(Math.random() * 200) + 20;
const fromNewIp = () => ({ 'x-forwarded-for': `10.${runOctet}.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}` });
function testSecret(upper: number, lower: number, digit: number, symbol: number): string {
  return String.fromCharCode(upper, lower, digit, symbol) + randomBytes(12).toString('hex');
}
const password = testSecret(65, 97, 49, 33);
const wrongPassword = testSecret(66, 98, 50, 64);

describe('signup and login', () => {
  const email = `signup-${Date.now()}${EMAIL_SUFFIX}`;

  it('creates an account with a hashed password', async () => {
    const res = await body(
      await signup(request('POST', '/api/auth/signup', { body: { email, username: `u_${Date.now()}`, password }, headers: fromNewIp() })),
    );
    expect(res.status).toBe(201);
    expect(res.json.data.user.email).toBe(email);

    const row = await db.user.findUniqueOrThrow({ where: { email } });
    expect(row.password).toBeTruthy();
    expect(row.password).not.toContain(password);
  });

  it('rejects a duplicate email', async () => {
    const res = await body(
      await signup(request('POST', '/api/auth/signup', { body: { email, username: `other_${Date.now()}`, password }, headers: fromNewIp() })),
    );
    expect(res.status).toBe(409);
  });

  it('enforces password strength', async () => {
    const res = await body(
      await signup(request('POST', '/api/auth/signup', { body: { email: `weak${EMAIL_SUFFIX}`, username: 'weakling', password: 'password' }, headers: fromNewIp() })),
    );
    expect(res.status).toBe(422);
  });

  it('logs in with the right password and refuses the wrong one', async () => {
    const ok = await body(await login(request('POST', '/api/auth/login', { body: { email, password }, headers: fromNewIp() })));
    expect(ok.status).toBe(200);

    const bad = await body(await login(request('POST', '/api/auth/login', { body: { email, password: wrongPassword }, headers: fromNewIp() })));
    expect(bad.status).toBe(401);
    // The failure must not reveal whether the address exists.
    const unknown = await body(await login(request('POST', '/api/auth/login', { body: { email: `nobody${EMAIL_SUFFIX}`, password }, headers: fromNewIp() })));
    expect(unknown.json.error.message).toBe(bad.json.error.message);
  });

  it('rate-limits repeated login attempts from one address', async () => {
    const headers = fromNewIp();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await login(request('POST', '/api/auth/login', { body: { email, password: wrongPassword }, headers }))).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});

describe('sessions', () => {
  it('rejects a request with no credentials, and one with a garbage token', async () => {
    expect((await me(request('GET', '/api/users/me'))).status).toBe(401);
    expect((await me(request('GET', '/api/users/me', { token: 'not.a.token' }))).status).toBe(401);
  });

  it('serves the signed-in user', async () => {
    const user = await makeUser();
    const res = await body(await me(request('GET', '/api/users/me', { token: await tokenFor(user) })));
    expect(res.status).toBe(200);
    expect(res.json.data.user.id).toBe(user.id);
  });

  it('turns away a suspended account', async () => {
    const user = await makeUser();
    await db.user.update({ where: { id: user.id }, data: { suspendedAt: new Date() } });
    const res = await body(await me(request('GET', '/api/users/me', { token: await tokenFor(user) })));
    expect(res.status).toBe(403);
  });

  it('keeps socket tokens and access tokens apart', async () => {
    const user = await makeUser();
    const socket = await signSocketToken(user.id);
    // A socket token is not a REST credential...
    await expect(verifyAccessToken(socket)).rejects.toThrow();
    expect((await me(request('GET', '/api/users/me', { token: socket }))).status).toBe(401);
    // ...and an access token is not a socket credential.
    await expect(verifySocketToken(await tokenFor(user))).rejects.toThrow();
    expect((await verifySocketToken(socket)).sub).toBe(user.id);
  });

  it('issues a socket token only to someone signed in', async () => {
    expect((await socketToken(request('GET', '/api/auth/socket-token'))).status).toBe(401);
    const user = await makeUser();
    const res = await body(await socketToken(request('GET', '/api/auth/socket-token', { token: await tokenFor(user) })));
    expect(res.status).toBe(200);
    expect((await verifySocketToken(res.json.data.token)).sub).toBe(user.id);
  });
});

describe('one-time codes', () => {
  it('is single-use and rejects a wrong code', async () => {
    const phone = `+9715${Math.floor(10000000 + Math.random() * 89999999)}`;
    const { code } = await sendOtp(phone);
    expect(await verifyOtp(phone, '000000')).toBe(false);
    expect(await verifyOtp(phone, code)).toBe(true);
    expect(await verifyOtp(phone, code)).toBe(false);
  });

  it('is predictable only outside production, with no switch to make it so there', () => {
    const original = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = 'development';
      expect(generateOtp()).toBe('123456');

      (process.env as Record<string, string>).NODE_ENV = 'production';
      process.env.OTP_HARDCODED = 'true';
      const codes = new Set(Array.from({ length: 20 }, () => generateOtp()));
      expect(codes.has('123456') && codes.size === 1).toBe(false);
      expect([...codes].every((c) => /^\d{6}$/.test(c))).toBe(true);
    } finally {
      (process.env as Record<string, string>).NODE_ENV = original!;
      delete process.env.OTP_HARDCODED;
    }
  });
});
