import { senseSinglePhoneBackground } from '@/lib/orders/orderSenseEngine';
import { withAudit } from '@/lib/audit/server';
import { NextRequest } from 'next/server';
import { adminClient } from '@/lib/portal/server';
import { HatifError, verifyHatif, parseHatif, normalizeHatifEvent } from '@/lib/integrations/hatif';
import { runHatifAutoMatch } from '@/lib/integrations/hatifAutoMatch';
import { handleHatifMissedCallBridge } from '@/lib/integrations/hatifMissedCallBridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function processHatifBackground(kind: string, rawBody: string) {
  try {
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      console.error('hatif bg invalid JSON');
      return;
    }
    const p = parseHatif(kind, body);
    if (kind === 'whatsapp' && p.direction !== 'Inbound') return;
    const event = await normalizeHatifEvent(kind, p);
    if (!event) return;
    const { data, error } = await adminClient().rpc('ingest_hatif_crm_event', { event });
    if (error) {
      console.error('hatif ingest error:', error.message);
      return;
    }
    if (data && !data.duplicate && data.lead_id) {
      void Promise.resolve().then(() => senseSinglePhoneBackground(event.phone)).catch((e) => console.error('hatif orderSense bg:', e));
      try {
        await runHatifAutoMatch({
          leadId: data.lead_id,
          leadName: event.name,
          notes: event.notes,
          phone: event.phone,
          kind: event.kind,
        });
      } catch (err) {
        console.error('hatifAutoMatch error:', err);
      }
      if (kind === 'calls') {
        try {
          await handleHatifMissedCallBridge({
            leadId: data.lead_id,
            leadName: event.name,
            phone: event.phone,
            callPayload: p as Record<string, unknown>,
          });
        } catch (err) {
          console.error('hatifMissedCallBridge error:', err);
        }
      }
    }
  } catch (err) {
    console.error('hatif bg pipeline error:', err instanceof Error ? err.message : err);
  }
}

async function POSTHandler(req: NextRequest, { params }: { params: { kind: string } }) {
  try {
    if (!['calls', 'whatsapp'].includes(params.kind)) {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }
    const secret = process.env.HATIF_WEBHOOK_SECRET;
    if (process.env.HATIF_ENABLED !== 'true' || !secret || secret.length < 20 || secret.includes('•')) {
      throw new HatifError(503, 'ربط هاتف غير مفعّل');
    }
    const raw = Buffer.from(await req.arrayBuffer());
    if (raw.length === 0) throw new HatifError(400, 'حدث فارغ');
    if (raw.length > 512 * 1024) throw new HatifError(413, 'الحدث أكبر من الحد المسموح');
    if (!verifyHatif(raw, req.headers.get('x-voxa-signature'), secret)) {
      throw new HatifError(401, 'توقيع غير صالح');
    }
    void processHatifBackground(params.kind, raw.toString('utf8'));
    return Response.json({ received: true, queued: true });
  } catch (e) {
    return Response.json(
      { error: e instanceof HatifError ? e.message : 'تعذر استقبال الحدث؛ أعد المحاولة' },
      { status: e instanceof HatifError ? e.status : 503 }
    );
  }
}

export const POST = withAudit(POSTHandler);
