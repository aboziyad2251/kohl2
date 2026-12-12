import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';
import { loadRadarWorkspace } from '@/lib/orders/radarServer';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const normPhone = (raw: string) => {
  const d = raw.replace(/\D/g, '');
  if (/^009665\d{8}$/.test(d)) return d.slice(2);
  if (/^9665\d{8}$/.test(d)) return d;
  if (/^05\d{8}$/.test(d)) return '966' + d.slice(1);
  if (/^5\d{8}$/.test(d)) return '966' + d;
  return d;
};
const createSchema = z.object({
  customer_name: z.string().min(2).max(200), customer_phone: z.string().min(8).max(30),
  order_type: z.enum(['شراء', 'إيجار', 'استثمار']), category: z.enum(['سكني', 'تجاري', 'أرض']).default('سكني'),
  building_type: z.string().min(2).max(100), city: z.string().default('جدة'),
  desired_area: z.string().min(1).max(300), budget_min: z.number().min(0).default(0),
  budget_max: z.number().min(0).default(0), rooms_min: z.number().int().min(0).nullable().optional(),
  urgency_tier: z.enum(['HOT', 'WARM', 'COLD']).default('WARM'), notes: z.string().max(4000).optional(),
});
export async function GET(req: NextRequest) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    return json(await loadRadarWorkspace());
  } catch (err) { return apiError(err); }
}
async function POSTHandler(req: NextRequest) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const body = createSchema.parse(await req.json());
    const canonical = normPhone(body.customer_phone);
    const districts = body.desired_area.split(/[،,]/).map((s) => s.trim()).filter(Boolean);
    const missing = [body.budget_max <= 0 ? 'budget' : null, !districts.length ? 'district' : null].filter(Boolean);
    const score = Math.min(100, 40 + (districts.length ? 20 : 0) + (body.budget_max > 0 ? 25 : 0) + (body.rooms_min ? 15 : 0));
    const code = `ORD-MAN-${canonical.slice(-6)}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const { data, error } = await adminClient().from('customer_orders').insert({
      order_number: code, customer_name: body.customer_name, customer_phone: canonical, canonical_phone: canonical,
      order_type: body.order_type, category: body.category, building_type: body.building_type,
      city: body.city, desired_area: body.desired_area, desired_districts: districts,
      budget_min: body.budget_min, budget_max: body.budget_max, rooms_min: body.rooms_min ?? null,
      status: 'new', sensing_status: 'CONFIRMED', source_channel: 'MANUAL', urgency_tier: body.urgency_tier,
      intent_confidence: 100, completeness_score: score, missing_fields: missing,
      notes: body.notes || null, ai_summary_ar: body.notes || `طلب ${body.order_type} ${body.building_type} في ${body.desired_area}`,
      assigned_agent_id: profile.account.employee_id || null, assigned_agent_name: profile.account.name || null,
      human_locked_fields: ['order_type', 'category', 'building_type', 'city', 'desired_districts', 'budget_max'],
      last_action_at: new Date().toISOString(),
    }).select('*').single();
    if (error) throw new PortalError(400, error.message);
    return json({ order: data });
  } catch (err) { return apiError(err); }
}

export const POST = withAudit(POSTHandler);
