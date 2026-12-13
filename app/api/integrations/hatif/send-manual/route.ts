import { createHash } from 'crypto';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { normalizeHatifPhone, sendHatifWhatsAppText } from '@/lib/integrations/hatif';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const PRIVATE_STAFF_CORES = ['530656998', '555500302', '549089049', '531254123', '530658988'];
const WINDOW_MS = (23 * 60 + 50) * 60 * 1000;
const recentSends = new Map<string, number>();

const bodySchema = z.object({
  phone: z.string().trim().min(8).max(30),
  message: z.string().trim().min(1).max(1500),
  orderId: z.string().uuid().optional().nullable(),
  leadId: z.string().uuid().optional().nullable(),
  context: z.enum(['DEMAND_RADAR', 'OWNER_SUPPLY']).default('DEMAND_RADAR'),
  openConversation: z.boolean().default(true),
});

const toAscii = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.includes(c) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(c) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)));
async function POSTHandler(req: NextRequest) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const input = bodySchema.parse(await req.json());
    const normalized = normalizeHatifPhone(input.phone);
    const canonical = normalized.replace(/^\+/, '');
    const msgDigits = toAscii(input.message).replace(/\D+/g, '');
    if (PRIVATE_STAFF_CORES.some((core) => msgDigits.includes(core))) {
      throw new PortalError(400, 'تحتوي الرسالة على رقم جوال خاص لأحد الموظفين — يرجى إزالته قبل الإرسال');
    }
    const dedupKey = `${canonical}:${createHash('sha256').update(input.message).digest('hex').slice(0, 16)}`;
    const now = Date.now();
    if (now - (recentSends.get(dedupKey) || 0) < 60000) throw new PortalError(429, 'تم إرسال نفس الرسالة للتو — يرجى الانتظار دقيقة');

    const db = adminClient();
    const local05 = canonical.startsWith('9665') ? '0' + canonical.slice(3) : canonical;
    const { data: leads } = await db.from('crm_leads').select('id,name,stage,phone').in('phone', [canonical, normalized, local05]).order('created_at', { ascending: false }).limit(10);
    const leadIds = Array.from(new Set([...(leads || []).map((l: any) => l.id), ...(input.leadId ? [input.leadId] : [])]));
    if (!leadIds.length) throw new PortalError(409, 'لا توجد محادثة واتساب واردة لهذا الرقم خلال آخر 24 ساعة — استخدم النسخ أو واتساب ويب');

    const cutoffIso = new Date(now - WINDOW_MS).toISOString();
    const { data: lastIn } = await db.from('crm_activities').select('id,created_at,lead_id').in('lead_id', leadIds)
      .eq('activity_type', 'WHATSAPP').eq('created_by_name', 'هاتف · ربط تلقائي').gte('created_at', cutoffIso)
      .order('created_at', { ascending: false }).limit(1);
    if (!lastIn?.length) throw new PortalError(409, 'انتهت نافذة الواتساب 24 ساعة لهذا العميل — استخدم النسخ أو واتساب ويب (wa.me)');

    const res = await sendHatifWhatsAppText({ toNumber: canonical, text: input.message, openConversation: input.openConversation });
    recentSends.set(dedupKey, now);
    const primaryLead = (leads || [])[0];
    const targetLeadId = primaryLead?.id || lastIn[0].lead_id || input.leadId || null;
    await db.from('crm_activities').insert({
      lead_id: targetLeadId, lead_or_client_name: primaryLead?.name || normalized, activity_type: 'WHATSAPP',
      title: input.context === 'OWNER_SUPPLY' ? 'إرسال مباشر لمالك عبر هاتف (صك/فال)' : 'إرسال مباشر عبر هاتف (رادار الطلبات)',
      notes: input.message, due_date: new Date().toISOString().slice(0, 10), status: 'COMPLETED',
      created_by_name: profile.account.name || 'مستشار كحل',
    });
    let stageAdvanced = false;
    if (primaryLead?.id && primaryLead.stage === 'NEW') {
      await db.from('crm_leads').update({ stage: 'CONTACTED' }).eq('id', primaryLead.id);
      stageAdvanced = true;
    }
    if (input.orderId) await db.from('customer_orders').update({ last_action_at: new Date().toISOString() }).eq('id', input.orderId);
    return json({ sent: true, status: res?.status || 'Sent', conversationEventId: res?.conversationEventId || null, sentAt: new Date().toISOString(), stageAdvanced });
  } catch (err) { return apiError(err); }
}

export const POST = withAudit(POSTHandler);
