import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const DEAL_TYPES = new Set(['بيع', 'إيجار', 'إدارة أملاك']);

async function POSTHandler(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const id = z.string().uuid().parse(params.id);
    const db = adminClient();
    const { data: sig, error: sErr } = await db.from('customer_order_signals').select('*').eq('id', id).maybeSingle();
    if (sErr || !sig) throw new PortalError(404, 'السجل غير موجود');
    const ai = (sig.ai_payload || {}) as Record<string, any>;
    const waScript = sig.draft_whatsapp_reply_ar || ai.draft_owner_whatsapp_ar ||
      `السلام عليكم ${sig.customer_name || 'أخي الكريم'}، معكم شركة كحل العقارية. يسعدنا تسويق عقاركم بشكل نظامي ومرتب، ونأمل تزويدنا برقم الصك الإلكتروني وصور العقار للمباشرة بإصدار اتفاقية الوساطة عبر فال.`;
    if (sig.routed_brokerage_agreement_id) {
      return json({ alreadyRouted: true, lessor_id: sig.routed_lessor_id, brokerage_agreement_id: sig.routed_brokerage_agreement_id, deep_link: '/brokerage-agreements', whatsapp_script: waScript });
    }
    const phone = String(sig.canonical_phone || '');
    const { data: lessors } = await db.from('lessors').select('id,name,phone').limit(500);
    const matchedLessor = (lessors || []).find((l: any) => String(l.phone || '').replace(/\D/g, '').endsWith(phone.slice(-9)));
    let lessorId = matchedLessor?.id || null;
    const ownerName = sig.customer_name || `مالك ${phone.slice(-4)}`;
    if (!lessorId) {
      const { data: newLessor, error: lErr } = await db.from('lessors').insert({
        name: ownerName, phone, national_id_or_cr: `PENDING-${phone}`,
        notes: `أُنشئ تلقائياً من رادار الطلبات (${new Date().toISOString().slice(0, 10)}) — بانتظار الهوية والصك.`,
      }).select('id').single();
      if (lErr) throw new PortalError(400, lErr.message);
      lessorId = newLessor.id;
    }
    const today = new Date();
    const expiry = new Date(today.getTime() + 90 * 86400000);
    const dealType = DEAL_TYPES.has(ai.offered_purpose) ? ai.offered_purpose : 'بيع';
    const propLabel = `[عرض مالك وارد] ${ai.offered_property_type || 'عقار'} - ${ai.offered_district || ai.offered_city || 'غير محدد'}`;
    const quotes = Array.isArray(sig.evidence_quotes) ? sig.evidence_quotes.map((q: any) => `• ${q.quote}`).join('\n') : '';
    const agNum = `SUP-${today.toISOString().slice(0, 10).replace(/-/g, '')}-${phone.slice(-4)}-${Date.now().toString(36).slice(-3).toUpperCase()}`;
    const { data: ag, error: aErr } = await db.from('brokerage_agreements').insert({
      agreement_number: agNum, property_id: null, property_name: propLabel, lessor_id: lessorId, lessor_name: ownerName,
      client_name: ownerName, client_phone: phone, deal_type: dealType, deal_amount: Number(ai.asking_price || 0),
      commission_rate: 2.5, start_date: today.toISOString().slice(0, 10), expiry_date: expiry.toISOString().slice(0, 10),
      ejar_status: 'بانتظار الاعتماد', ejar_sync_status: 'UNLINKED', supply_intake_stage: 'DRAFT_PENDING_DEED',
      assigned_agent_id: profile.account.employee_id || null, assigned_agent_name: profile.account.name || null,
      notes: `${ai.owner_summary_ar || ''}\n${quotes}`.trim(),
    }).select('id,agreement_number').single();
    if (aErr) throw new PortalError(400, aErr.message);
    await db.from('customer_order_signals').update({
      sensing_status: 'ROUTED_TO_SUPPLY', routed_lessor_id: lessorId, routed_brokerage_agreement_id: ag.id, updated_at: new Date().toISOString(),
    }).eq('id', id);
    return json({ alreadyRouted: false, lessor_id: lessorId, brokerage_agreement_id: ag.id, agreement_number: ag.agreement_number, deep_link: '/brokerage-agreements', whatsapp_script: waScript });
  } catch (err) { return apiError(err); }
}

export const POST = withAudit(POSTHandler);
