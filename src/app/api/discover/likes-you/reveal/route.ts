export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { revealLike } from '@/lib/likes-you';

const schema = z.object({
  userId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(64),
});

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const body = parseBody(schema, await request.json());
    return apiSuccess(await revealLike(user.id, body.userId, body.idempotencyKey));
  } catch (error) {
    return handleApiError(error);
  }
}
