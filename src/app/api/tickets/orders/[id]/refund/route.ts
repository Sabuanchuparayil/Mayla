export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { refundOrder } from '@/lib/tickets';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(request);
    const { id } = await params;
    return apiSuccess(await refundOrder(id, { userId: user.id, admin: false }));
  } catch (error) {
    return handleApiError(error);
  }
}
