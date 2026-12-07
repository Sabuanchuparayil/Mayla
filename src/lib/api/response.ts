export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
};

export type ApiErrorBody = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

/**
 * Plain Response, not NextResponse.json: this module is imported by shared libs
 * (referral, guards, the socket handlers) that also load in the custom server
 * before Next has installed AsyncLocalStorage. Touching `next/server` there
 * makes Next cache a fake ALS and every later request throws. A standard
 * Response serialises identically and works in every runtime.
 */
function json(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
}

export function apiSuccess<T>(data: T, init?: ResponseInit, meta?: Record<string, unknown>) {
  const body: ApiSuccess<T> = { success: true, data, ...(meta ? { meta } : {}) };
  return json(body, init);
}

export function apiError(
  code: string,
  message: string,
  status: number,
  details?: unknown,
) {
  const body: ApiErrorBody = {
    success: false,
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  };
  return json(body, { status });
}

export type SafeUser = {
  id: string;
  phone: string | null;
  email: string | null;
  username: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: 'USER' | 'ADMIN';
  verified: boolean;
  onboardingCompleted: boolean;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
};

export function toSafeUser(user: {
  id: string;
  phone?: string | null;
  email?: string | null;
  username?: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: 'USER' | 'ADMIN';
  verified?: boolean;
  onboardingCompleted: boolean;
  emailVerified: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}): SafeUser {
  return {
    id: user.id,
    phone: user.phone ?? null,
    email: user.email ?? null,
    username: user.username ?? null,
    name: user.name,
    avatarUrl: user.avatarUrl,
    role: user.role,
    verified: user.verified ?? false,
    onboardingCompleted: user.onboardingCompleted,
    emailVerified: user.emailVerified,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}
