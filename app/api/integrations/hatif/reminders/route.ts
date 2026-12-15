import { NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit/server';
import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppTemplate, sendHatifWhatsAppText } from '@/lib/integrations/hatif';
import { getRiyadhScheduleState } from '@/lib/integrations/hatifAiResponder';

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const CLOSED_STAGES = ['WON', 'LOST'];

const AUTOMATED_ACTORS = [
  'هاتف · ربط تلقائي',
  'رد آلي · هاتف AI',
  'رد آلي · هاتف',
  'مساعد هاتف AI (مسودة)',
  'محرك المطابقة الآلي · هاتف',
  'توجيه ذكي · هاتف AI',
  'المساعد الصوتي · Voice AI',
  'تذكير متابعة · هاتف AI',
];

function isStaffOrEscalation(row: { created_by_name?: string | null; title?: string | null }): boolean {
  const actor = (row.created_by_name || '').trim();
  const title = row.title || '';
  if (actor === 'توجيه ذكي · هاتف AI' || /تحويل إلى/i.test(title)) return true;
  if (actor && !AUTOMATED_ACTORS.includes(actor) && !/رد آلي|مسودة|مطابقة|تذكير متابعة|ربط تلقائي|Voice AI/i.test(actor)) {
    return true;
  }
  return false;
}

function resolveEmployeePhone(assignedName: string | null | undefined, fallbackPhone: string, fallbackName: string) {
  const n = (assignedName || '').toLowerCase();
  if (n.includes('أرجوان') || n.includes('orjwan')) {
    return { name: 'Orjwan', phone: '966549089049' };
  }
  if (n.includes('mohammed') || n.includes('محمد')) {
    return { name: 'Mohammed', phone: '966530656998' };
  }
  return { name: fallbackName, phone: fallbackPhone };
}

async function POSTHandler(req: NextRequest) {
  const expected = (process.env.HATIF_WEBHOOK_SECRET || '').trim();
  const provided = (req.headers.get('x-internal-secret') || '').trim();
  if (!expected || provided !== expected) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const schedule = getRiyadhScheduleState();
  if (!schedule.active || !schedule.shift) {
    return NextResponse.json({ skipped: 'outside_operating_hours', weekday: schedule.weekday, hour: schedule.hour });
  }

  const client = adminClient();
  const nowMs = Date.now();
  const windowStartIso = new Date(nowMs - TWENTY_FOUR_HOURS_MS).toISOString();

  const { data: acts, error: actsErr } = await client
    .from('crm_activities')
    .select('lead_id, lead_or_client_name, created_at, created_by_name, title')
    .gte('created_at', windowStartIso)
    .order('created_at', { ascending: false })
    .limit(500);

  if (actsErr) {
    return NextResponse.json({ error: actsErr.message }, { status: 500 });
  }

  const byLead: Record<
    string,
    {
      leadName: string;
      lastStaffAt: number;
      lastReminderAt: number;
    }
  > = {};

  for (const a of acts || []) {
    if (!a.lead_id) continue;
    const t = Date.parse(a.created_at);
    if (!byLead[a.lead_id]) {
      byLead[a.lead_id] = { leadName: a.lead_or_client_name || 'عميل', lastStaffAt: 0, lastReminderAt: 0 };
    }
    if (a.created_by_name === 'تذكير متابعة · هاتف AI') {
      if (t > byLead[a.lead_id].lastReminderAt) byLead[a.lead_id].lastReminderAt = t;
    } else if (isStaffOrEscalation(a)) {
      if (t > byLead[a.lead_id].lastStaffAt) byLead[a.lead_id].lastStaffAt = t;
    }
  }

  const candidateIds = Object.keys(byLead).filter((id) => {
    const item = byLead[id];
    if (!item.lastStaffAt) return false;
    const elapsed = nowMs - item.lastStaffAt;
    if (elapsed < FOUR_HOURS_MS) return false;
    if (item.lastReminderAt >= item.lastStaffAt) return false;
    return true;
  });

  if (candidateIds.length === 0) {
    return NextResponse.json({ checked: Object.keys(byLead).length, reminded: 0 });
  }

  const { data: leads } = await client
    .from('crm_leads')
    .select('id, name, phone, stage, is_archived, assigned_agent_name')
    .in('id', candidateIds);

  let reminded = 0;
  for (const lead of leads || []) {
    if (reminded >= 5) break;
    if (lead.is_archived || CLOSED_STAGES.includes(String(lead.stage || '').toUpperCase())) continue;

    const target = resolveEmployeePhone(lead.assigned_agent_name, schedule.shift.phone, schedule.shift.name);
    const reminderMsg =
      `⏰ تذكير خدمة عملاء (مر 4 ساعات) — ${target.name}\n` +
      `العميل: ${lead.name || byLead[lead.id]?.leadName || 'عميل'} (${lead.phone || 'بدون رقم'})\n` +
      `يرجى الرد على العميل، أو إغلاق المحادثة في النظام (WON/LOST)، أو اتخاذ الإجراء المناسب لخدمة العميل.`;

    const cleanReminderDetail = `تذكير خدمة عملاء (مر 4 ساعات) — العميل: ${lead.name || byLead[lead.id]?.leadName || 'عميل'} (${lead.phone || 'بدون رقم'}) — يرجى الرد أو إغلاق المحادثة WON/LOST أو اتخاذ إجراء لخدمة العميل`.replace(/\s+/g, ' ').trim();
    await sendHatifWhatsAppTemplate({
      toNumber: target.phone,
      templateName: 'call_details_followup',
      language: 'ar',
      bodyValues: [`نظام المتابعة (${target.name})`, cleanReminderDetail],
      openConversation: false,
    }).catch(async (tplErr) => {
      console.warn('4h reminder template fallback to text:', tplErr?.message || tplErr);
      return sendHatifWhatsAppText({
        toNumber: target.phone,
        text: reminderMsg,
        openConversation: false,
      });
    }).catch((err) => console.error('4h reminder WhatsApp send error:', err));

    await client.from('crm_activities').insert({
      lead_id: lead.id,
      lead_or_client_name: lead.name || byLead[lead.id]?.leadName || 'عميل',
      activity_type: 'NOTE',
      title: `تذكير متابعة بعد 4 ساعات (${target.name})`,
      notes: reminderMsg,
      due_date: new Date().toISOString().slice(0, 10),
      status: 'PENDING',
      created_by_name: 'تذكير متابعة · هاتف AI',
    });

    reminded++;
  }

  return NextResponse.json({ checked: candidateIds.length, reminded });
}

export const POST = withAudit(POSTHandler);
