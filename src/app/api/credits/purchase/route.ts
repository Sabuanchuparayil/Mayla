export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { purchasePack } from '@/lib/credit-packs';
import { marketForUser } from '@/lib/payments';
import { CREDIT_PACKS, type PackSku } from '@/lib/pricing';

const schema = z.object({
  sku: z.enum(Object.keys(CREDIT_PACKS) as [PackSku, ...PackSku[]]),
});

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const body = parseBody(schema, await request.json());
    const result = await purchasePack(user.id, body.sku, await marketForUser(user.id), user.email);
    return apiSuccess(result);
  } catch (error) {
    return handleApiError(error);
  }
}
