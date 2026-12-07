export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireSession } from '@/lib/auth/guard';
import { signSocketToken } from '@/lib/auth/jwt';

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);

    const token = await signSocketToken(session.sub);

    return apiSuccess({ token });
  } catch (error) {
    return handleApiError(error);
  }
}
