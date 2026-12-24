import { NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit/server';
import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppTemplate, sendHatifWhatsAppText } from '@/lib/integrations/hatif';
import { getRiyadhScheduleState } from '@/lib/integrations/hatifAiResponder';

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;
const CLOSED_STAGES = ['WON', 'LOST'];

const PROMISE_ACTOR = 'رادار الوعود · هاتف AI';
const REMINDER_ACTOR = 'تذكير متابعة · هاتف AI';

const AUTOMATED_ACTORS = [
  'هاتف · ربط تلقائي',
  'رد آلي · هاتف AI',
  'رد آلي · هاتف',
  'مساعد هاتف AI (مسودة)',
  'محرك المطابقة الآلي · هاتف',
  'توجيه ذكي · هاتف AI',
  'المساعد الصوتي · Voice AI',
  'تذكير متابعة · هاتف AI',
  'منسّق المواعيد · هاتف AI',
  'جسر المكالمات الفائتة · هاتف',
  'تنبيه مكالمة فائتة · هاتف',
  'رادار الوعود · هاتف AI',
];

function isHumanEmployeeOnly(row: { created_by_name?: string | null }): boolean {
  const actor = (row.created_by_name || '').trim();
  if (!actor) return false;
  if (AUTOMATED_ACTORS.includes(actor)) return false;
  if (/رد آلي|مسودة|مطابقة|تذكير متابعة|ربط تلقائي|Voice AI|منسّق المواعيد|جسر المكالمات|رادار الوعود|تنبيه مكالمة|توجيه ذكي/i.test(actor)) {
    return false;
  }
  return true;
}

function isStaffOrEscalation(row: { created_by_name?: string | null; title?: string | null }): boolean {
  const actor = (row.created_by_name || '').trim();
  const title = row.title || '';
  if (actor === 'توجيه ذكي · هاتف AI' || /تحويل إلى/i.test(title)) return true;
  return isHumanEmployeeOnly(row);
}

function normAr(input?: string | null): string {
  return (input || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

function extractPromiseSnippet(row: {
  activity_type?: string | null;
  created_by_name?: string | null;
  title?: string | null;
  notes?: string | null;
}): string | null {
  const actor = (row.created_by_name || '').trim();
  const actType = String(row.activity_type || '').toUpperCase();
  const isCallSummary = actType === 'CALL' && actor === 'هاتف · ربط تلقائي';
  const isHumanNoteOrWa = isHumanEmployeeOnly(row);
  if (!isCallSummary && !isHumanNoteOrWa) return null;

  const cleanBody = (row.notes || '')
    .split('\n')
    .filter((line) => !/^(نوع الرسالة:|مدة المكالمة:)/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanBody.length < 6) return null;

  const n = normAr(`${row.title || ''} ${cleanBody}`);
  const hasPromise =
    /(تسعيره|عرض سعر|تسعير العقار|تقييم العقار|ارسلك|ارسل لك|سارسل|بارسل|برسل لك|نرسلك|نرسل لك|سيتم ارسال|سيتم التواصل|اشيك وارجع|باشيك|ارجعلك|ارجع لك|ارد عليك|نرد عليك|نتواصل معك|اتواصل معك|وعد ب|وعده ب|وعدنا|اجهز لك|نجهز لك|بكره ارد|غدا ارد|معاوده الاتصال)/.test(
      n
    );
  if (!hasPromise) return null;
  return cleanBody.slice(0, 140);
}

function resolveEmployeePhone(
  _assignedName: string | null | undefined,
  fallbackPhone: string,
  fallbackName: string
) {
  return { name: fallbackName, phone: fallbackPhone };
}

async function sendAlertWithFallback(params: {
  phone: string;
  headerLabel: string;
  singleLineDetail: string;
  fallbackText: string;
}) {
  await sendHatifWhatsAppTemplate({
    toNumber: params.phone,
    templateName: 'call_details_followup',
    language: 'ar',
    bodyValues: [params.headerLabel, params.singleLineDetail.replace(/\s+/g, ' ').trim().slice(0, 900)],
    openConversation: false,
  })
    .catch(async (tplErr) => {
      console.warn('reminders template fallback to text:', tplErr?.message || tplErr);
      return sendHatifWhatsAppText({
        toNumber: params.phone,
        text: params.fallbackText,
        openConversation: false,
      });
    })
    .catch((err) => console.error('reminders WhatsApp send error:', err));
}

async function POSTHandler(req: NextRequest) {
  const expected = (process.env.HATIF_WEBHOOK_SECRET || '').trim();
  const provided = (req.headers.get('x-internal-secret') || '').trim();
  if (!expected || provided !== expected) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const schedule = getRiyadhScheduleState();
  if (!schedule.active || !schedule.shift) {
    return NextResponse.json({
      skipped: 'outside_operating_hours',
      weekday: schedule.weekday,
      hour: schedule.hour,
    });
  }

  const client = adminClient();
  const nowMs = Date.now();
  const cutoff24hMs = nowMs - TWENTY_FOUR_HOURS_MS;
  const window72hIso = new Date(nowMs - SEVENTY_TWO_HOURS_MS).toISOString();

  const { data: acts, error: actsErr } = await client
    .from('crm_activities')
    .select('lead_id, lead_or_client_name, activity_type, created_at, created_by_name, title, notes')
    .gte('created_at', window72hIso)
    .order('created_at', { ascending: false })
    .limit(1000);

  if (actsErr) {
    return NextResponse.json({ error: actsErr.message }, { status: 500 });
  }

  const byLead: Record<
    string,
    {
      leadName: string;
      lastStaffAt: number;
      lastReminderAt: number;
      lastPromiseAt: number;
      lastPromiseSnippet: string;
      lastHumanFollowupAt: number;
      lastPromiseAlertAt: number;
    }
  > = {};

  for (const a of acts || []) {
    if (!a.lead_id) continue;
    const t = Date.parse(a.created_at);
    if (!byLead[a.lead_id]) {
      byLead[a.lead_id] = {
        leadName: a.lead_or_client_name || 'عميل',
        lastStaffAt: 0,
        lastReminderAt: 0,
        lastPromiseAt: 0,
        lastPromiseSnippet: '',
        lastHumanFollowupAt: 0,
        lastPromiseAlertAt: 0,
      };
    }
    const item = byLead[a.lead_id];

    // 1. Existing 4h Escalation/Staff tracker (24h window)
    if (a.created_by_name === REMINDER_ACTOR) {
      if (t > item.lastReminderAt) item.lastReminderAt = t;
    } else if (t >= cutoff24hMs && isStaffOrEscalation(a)) {
      if (t > item.lastStaffAt) item.lastStaffAt = t;
    }

    // 2. 72h Unfulfilled Promise Radar (تسعيرة / رد / متابعة)
    if (a.created_by_name === PROMISE_ACTOR) {
      if (t > item.lastPromiseAlertAt) item.lastPromiseAlertAt = t;
    }
    if (isHumanEmployeeOnly(a) && t > item.lastHumanFollowupAt) {
      item.lastHumanFollowupAt = t;
    }
    const promiseSnippet = extractPromiseSnippet(a);
    if (promiseSnippet && t > item.lastPromiseAt) {
      item.lastPromiseAt = t;
      item.lastPromiseSnippet = promiseSnippet;
    }
  }

  const allLeadIds = Object.keys(byLead);

  const promiseCandidateIds = allLeadIds.filter((id) => {
    const item = byLead[id];
    if (!item.lastPromiseAt) return false;
    if (nowMs - item.lastPromiseAt < THREE_HOURS_MS) return false;
    // Considered fulfilled if any human advisor followed up >1 minute after the promise
    if (item.lastHumanFollowupAt > item.lastPromiseAt + 60_000) return false;
    if (item.lastPromiseAlertAt && nowMs - item.lastPromiseAlertAt < TWELVE_HOURS_MS) return false;
    return true;
  });

  const staff4hCandidateIds = allLeadIds.filter((id) => {
    const item = byLead[id];
    if (!item.lastStaffAt) return false;
    if (nowMs - item.lastStaffAt < FOUR_HOURS_MS) return false;
    if (item.lastReminderAt >= item.lastStaffAt) return false;
    return true;
  });

  const combinedIds = Array.from(new Set(promiseCandidateIds.concat(staff4hCandidateIds)));
  if (combinedIds.length === 0) {
    return NextResponse.json({
      checked: allLeadIds.length,
      reminded: 0,
      promiseChecked: 0,
      promiseReminded: 0,
      shift: schedule.shift.name,
    });
  }

  const { data: leads } = await client
    .from('crm_leads')
    .select('id, name, phone, stage, is_archived, assigned_agent_name')
    .in('id', combinedIds);

  const leadMap: Record<
    string,
    {
      id: string;
      name?: string | null;
      phone?: string | null;
      stage?: string | null;
      is_archived?: boolean | null;
      assigned_agent_name?: string | null;
    }
  > = {};
  for (const l of leads || []) {
    leadMap[l.id] = l;
  }

  const today = new Date().toISOString().slice(0, 10);
  const alertedInThisTick: Record<string, boolean> = {};
  let promiseReminded = 0;

  // Priority 1: Unfulfilled Promise SLA alerts (تسعيرة / وعد بالرد)
  for (const id of promiseCandidateIds) {
    if (promiseReminded >= 5) break;
    const lead = leadMap[id];
    if (!lead || lead.is_archived || CLOSED_STAGES.includes(String(lead.stage || '').toUpperCase())) continue;

    const item = byLead[id];
    const hoursElapsed = Math.max(3, Math.floor((nowMs - item.lastPromiseAt) / 3600_000));
    const target = resolveEmployeePhone(lead.assigned_agent_name, schedule.shift.phone, schedule.shift.name);
    const clientLabel = `${lead.name || item.leadName || 'عميل'} (${lead.phone || 'بدون رقم'})`;

    const promiseMsg =
      `🚨 رادار الوعود المعلقة (مر ${hoursElapsed} ساعة بلا متابعة) — ${target.name}\n` +
      `العميل: ${clientLabel}\n` +
      `الوعد المرصود: ${item.lastPromiseSnippet}\n` +
      `يرجى إرسال التسعيرة أو الرد على العميل الآن لتفادي فقدانه، أو تحديث حالة الفرصة (WON/LOST).`;

    const cleanDetail = `رادار الوعود المعلقة (مر ${hoursElapsed} ساعة) — العميل: ${clientLabel} — الوعد: ${item.lastPromiseSnippet} — يرجى المتابعة أو الإرسال الآن`;

    await sendAlertWithFallback({
      phone: target.phone,
      headerLabel: `رادار الوعود (${target.name})`,
      singleLineDetail: cleanDetail,
      fallbackText: promiseMsg,
    });

    await client.from('crm_activities').insert({
      lead_id: lead.id,
      lead_or_client_name: lead.name || item.leadName || 'عميل',
      activity_type: 'NOTE',
      title: `تنبيه وعد معلق بعد ${hoursElapsed} ساعة (${target.name})`,
      notes: promiseMsg,
      due_date: today,
      status: 'PENDING',
      created_by_name: PROMISE_ACTOR,
    });

    alertedInThisTick[id] = true;
    promiseReminded++;
  }

  // Priority 2: Standard 4-hour staff follow-up reminders
  let reminded = 0;
  for (const id of staff4hCandidateIds) {
    if (reminded >= 5) break;
    if (alertedInThisTick[id]) continue;
    const lead = leadMap[id];
    if (!lead || lead.is_archived || CLOSED_STAGES.includes(String(lead.stage || '').toUpperCase())) continue;

    const target = resolveEmployeePhone(lead.assigned_agent_name, schedule.shift.phone, schedule.shift.name);
    const clientLabel = `${lead.name || byLead[id]?.leadName || 'عميل'} (${lead.phone || 'بدون رقم'})`;
    const reminderMsg =
      `⏰ تذكير خدمة عملاء (مر 4 ساعات) — ${target.name}\n` +
      `العميل: ${clientLabel}\n` +
      `يرجى الرد على العميل، أو إغلاق المحادثة في النظام (WON/LOST)، أو اتخاذ الإجراء المناسب لخدمة العميل.`;

    const cleanReminderDetail = `تذكير خدمة عملاء (مر 4 ساعات) — العميل: ${clientLabel} — يرجى الرد أو إغلاق المحادثة WON/LOST أو اتخاذ إجراء لخدمة العميل`;

    await sendAlertWithFallback({
      phone: target.phone,
      headerLabel: `نظام المتابعة (${target.name})`,
      singleLineDetail: cleanReminderDetail,
      fallbackText: reminderMsg,
    });

    await client.from('crm_activities').insert({
      lead_id: lead.id,
      lead_or_client_name: lead.name || byLead[id]?.leadName || 'عميل',
      activity_type: 'NOTE',
      title: `تذكير متابعة بعد 4 ساعات (${target.name})`,
      notes: reminderMsg,
      due_date: today,
      status: 'PENDING',
      created_by_name: REMINDER_ACTOR,
    });

    reminded++;
  }

  return NextResponse.json({
    checked: staff4hCandidateIds.length,
    reminded,
    promiseChecked: promiseCandidateIds.length,
    promiseReminded,
    shift: schedule.shift.name,
    delegated: Boolean((process.env.HATIF_VACATION_DELEGATE_PHONE || '').trim()),
  });
}

export const POST = withAudit(POSTHandler);
