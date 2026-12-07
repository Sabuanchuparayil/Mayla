export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { activateBoost } from '@/lib/boost';

const schema = z.object({ idempotencyKey: z.string().min(8).max(64) });

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const body = parseBody(schema, await request.json());
    const result = await activateBoost(user.id, body.idempotencyKey);
    return apiSuccess({ boostedUntil: result.boostedUntil.toISOString(), charged: result.charged });
  } catch (error) {
    return handleApiError(error);
  }
}
