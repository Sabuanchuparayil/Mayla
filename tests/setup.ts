import { vi } from 'vitest';

// Safe defaults for everything the code reads at import time. Real values (CI
// services, a local test database) win because of `??=`.
process.env.JWT_SECRET ??= 'test_jwt_secret_key_that_is_32_chars_long!!';
process.env.JWT_REFRESH_SECRET ??= 'test_refresh_secret_key_that_is_32_chars!';
process.env.STRIPE_SECRET_KEY ??= 'sk_test_abcdefghijklmnopqrstuvwxyz0123';
process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_test_secret';
process.env.NEXT_PUBLIC_APP_URL ??= 'http://localhost:3000';
process.env.MOCK_VERIFICATION ??= 'true';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';

// These tests delete users, so they only ever run against a database that says it is a test one.
const url = process.env.DATABASE_URL ?? '';
if (!/_test(\?|$)/.test(url.split('?')[0] + (url.includes('?') ? '?' : '')) && process.env.TEST_ALLOW_ANY_DB !== '1') {
  throw new Error(
    'Refusing to run tests: DATABASE_URL must point at a database whose name ends in _test ' +
      '(set TEST_ALLOW_ANY_DB=1 to override). Got: ' + url.replace(/:\/\/[^@]*@/, '://***@'),
  );
}

// `cookies()` only exists inside a Next request; outside one there is nothing to
// read or set, so tests authenticate with a Bearer header instead.
vi.mock('@/lib/auth/cookies', () => ({
  setAuthCookies: async () => undefined,
  clearAuthCookies: async () => undefined,
  getAccessTokenFromCookies: async () => undefined,
  getRefreshTokenFromCookies: async () => undefined,
}));
