import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const LOCKABLE = ['customer_name', 'category', 'building_type', 'city', 'desired_area', 'desired_districts', 'rooms_min', 'budget_min', 'budget_max', 'urgency_tier', 'notes', 'assigned_agent_id', 'assigned_agent_name'];
const patchSchema = z.object({
  action: z.enum(['edit', 'confirm', 'revoke', 'assign', 'set_status', 'dismiss_noise']).default('edit'),
  fields: z.record(z.string(), z.any()).optional(),
  sensing_status: z.string().optional(),
  assigned_agent_id: z.string().nullable().optional(),
  assigned_agent_name: z.string().nullable().optional(),
});

async function PATCHHandler(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const id = z.string().uuid().parse(params.id);
    const body = patchSchema.parse(await req.json());
    const db = adminClient();
    const { data: cur, error: fErr } = await db.from('customer_orders').select('*').eq('id', id).maybeSingle();
    if (fErr || !cur) throw new PortalError(404, 'الطلب غير موجود');
    const locked = new Set<string>(cur.human_locked_fields || []);
    const patch: Record<string, any> = { updated_at: new Date().toISOString(), last_action_at: new Date().toISOString() };
    if (body.action === 'edit' && body.fields) {
      for (const k of LOCKABLE) {
        if (Object.prototype.hasOwnProperty.call(body.fields, k)) { patch[k] = body.fields[k]; locked.add(k); }
      }
      if (typeof patch.desired_area === 'string') {
        patch.desired_districts = patch.desired_area.split(/[،,]/).map((s: string) => s.trim()).filter(Boolean);
        locked.add('desired_districts');
      }
      const bMax = Number(patch.budget_max ?? cur.budget_max ?? 0);
      const dists = (patch.desired_districts ?? cur.desired_districts ?? []) as string[];
      patch.missing_fields = [bMax <= 0 ? 'budget' : null, !dists.length ? 'district' : null].filter(Boolean);
      patch.completeness_score = Math.min(100, 40 + (dists.length ? 20 : 0) + (bMax > 0 ? 25 : 0) + (Number(patch.rooms_min ?? cur.rooms_min ?? 0) > 0 ? 15 : 0));
      patch.human_locked_fields = Array.from(locked);
    } else if (body.action === 'confirm') {
      patch.sensing_status = 'CONFIRMED'; patch.status = 'in_progress';
    } else if (body.action === 'revoke') {
      patch.sensing_status = 'AI_SENSED_PENDING'; patch.status = 'new';
    } else if (body.action === 'assign') {
      patch.assigned_agent_id = body.assigned_agent_id ?? null; patch.assigned_agent_name = body.assigned_agent_name ?? null;
      locked.add('assigned_agent_id'); locked.add('assigned_agent_name'); patch.human_locked_fields = Array.from(locked);
    } else if (body.action === 'dismiss_noise') {
      patch.sensing_status = 'DISMISSED_NOISE'; patch.status = 'cancelled';
    } else if (body.action === 'set_status' && body.sensing_status) {
      patch.sensing_status = body.sensing_status;
      patch.status = body.sensing_status === 'WON' ? 'completed' : body.sensing_status === 'CLOSED' ? 'cancelled' : 'in_progress';
    }
    patch.changelog = [...(cur.changelog || []), { at: new Date().toISOString(), by: profile.account.name, action: body.action }].slice(-25);
    const { data: updated, error: uErr } = await db.from('customer_orders').update(patch).eq('id', id).select('*').single();
    if (uErr) throw new PortalError(400, uErr.message);
    if (['confirm', 'revoke', 'dismiss_noise', 'set_status'].includes(body.action)) {
      await db.from('customer_order_signals').update({ sensing_status: updated.sensing_status, updated_at: new Date().toISOString() }).eq('linked_order_id', id);
    }
    return json({ order: updated });
  } catch (err) { return apiError(err); }
}

export const PATCH = withAudit(PATCHHandler);
