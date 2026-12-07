export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireAdmin } from '@/lib/auth/guard';
import { createAuditLog } from '@/lib/auth/audit';
import { refundOrder } from '@/lib/tickets';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(request);
    const { id } = await params;
    const result = await refundOrder(id, { userId: admin.sub, admin: true });
    await createAuditLog({ userId: admin.sub, action: 'admin.order_refund', resource: id });
    return apiSuccess(result);
  } catch (error) {
    return handleApiError(error);
  }
}
