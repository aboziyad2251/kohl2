import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const schema = z.object({ new_role: z.enum(['BUYER', 'TENANT', 'OWNER_LANDLORD', 'NOISE_OR_GREETING']) });

async function POSTHandler(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const id = z.string().uuid().parse(params.id);
    const { new_role } = schema.parse(await req.json());
    const db = adminClient();
    const { data: sig } = await db.from('customer_order_signals').select('*').eq('id', id).maybeSingle();
    if (!sig) throw new PortalError(404, 'السجل غير موجود');
    let linkedOrderId = sig.linked_order_id;
    const isDemand = new_role === 'BUYER' || new_role === 'TENANT';
    if (isDemand && !linkedOrderId) {
      const oType = new_role === 'TENANT' ? 'إيجار' : 'شراء';
      const { data: ins, error } = await db.from('customer_orders').insert({
        order_number: `ORD-OVR-${String(sig.canonical_phone).slice(-6)}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
        customer_name: sig.customer_name || `عميل ${String(sig.canonical_phone).slice(-4)}`, customer_phone: sig.canonical_phone,
        canonical_phone: sig.canonical_phone, crm_lead_id: sig.primary_lead_id, order_type: oType, category: 'سكني',
        building_type: 'غير محدد', desired_area: 'غير محدد', status: 'new', sensing_status: 'AI_SENSED_PENDING',
        source_channel: sig.source_channel || 'WHATSAPP', missing_fields: ['budget', 'district'], completeness_score: 20,
        evidence_quotes: sig.evidence_quotes || [], ai_summary_ar: `تمت استعادة الطلب يدوياً بواسطة ${profile.account.name}`,
      }).select('id').single();
      if (error) throw new PortalError(400, error.message);
      linkedOrderId = ins.id;
    }
    const nextStatus = new_role === 'NOISE_OR_GREETING' ? 'DISMISSED_NOISE' : 'AI_SENSED_PENDING';
    await db.from('customer_order_signals').update({ contact_role: new_role, human_override_role: new_role, sensing_status: nextStatus, linked_order_id: linkedOrderId, updated_at: new Date().toISOString() }).eq('id', id);
    return json({ ok: true, new_role, linked_order_id: linkedOrderId });
  } catch (err) { return apiError(err); }
}

export const POST = withAudit(POSTHandler);
