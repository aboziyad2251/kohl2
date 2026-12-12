import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';
import { runOrdersBackfill } from '@/lib/orders/orderSenseEngine';

const bodySchema = z.object({
  dryRun: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(25).optional().default(20),
  force: z.boolean().optional().default(false),
  runArchiveSweep: z.boolean().optional().default(true),
});

async function POSTHandler(req: NextRequest) {
  try {
    const secret = req.headers.get('x-internal-secret');
    const validInternal = Boolean(process.env.HATIF_WEBHOOK_SECRET && secret === process.env.HATIF_WEBHOOK_SECRET);
    if (!validInternal) await requireIdentity(req, true);
    const parsed = bodySchema.parse(await req.json().catch(() => ({})));
    const result = await runOrdersBackfill(parsed);
    return json(result);
  } catch (err) {
    return apiError(err instanceof Error ? err : new PortalError(500, 'Backfill failed'));
  }
}

export const POST = withAudit(POSTHandler);
