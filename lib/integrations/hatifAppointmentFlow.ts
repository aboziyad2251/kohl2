import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppTemplate, sendHatifWhatsAppText } from '@/lib/integrations/hatif';

export type AppointmentType = 'VIRTUAL' | 'OFFICE' | 'SITE_VISIT';
export type ClientTier = 'A' | 'B' | 'C';
export type AppointmentStatus =
  | 'AWAITING_CLIENT_TYPE'
  | 'AWAITING_OWNER_INIT'
  | 'AWAITING_OWNER_SLOT'
  | 'AWAITING_CLIENT_CONFIRM'
  | 'CONFIRMED'
  | 'REJECTED_BY_OWNER'
  | 'CANCELLED_BY_OWNER'
  | 'CLIENT_DECLINED'
  | 'EXPIRED';

export interface AppointmentRequestRow {
  id: string;
  request_code: string;
  lead_id: string;
  customer_name: string | null;
  canonical_phone: string;
  client_tier: ClientTier;
  appointment_type: AppointmentType;
  status: AppointmentStatus;
  request_summary_ar: string | null;
  property_hint: string | null;
  scheduled_date: string | null;
  start_time: string | null;
  end_time: string | null;
  owner_phone: string;
  hold_expires_at: string | null;
  last_owner_prompt_at: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface DetectedAppointmentIntent {
  detected: boolean;
  type: AppointmentType | 'UNSPECIFIED';
  client_tier: ClientTier;
  summary_ar: string;
  property_hint: string;
}

type DbClient = ReturnType<typeof adminClient>;

const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const SOFT_HOLD_MS = 2 * 60 * 60 * 1000;
const AR_WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const TYPE_LABELS: Record<AppointmentType, string> = {
  VIRTUAL: 'اجتماع افتراضي (أونلاين)',
  OFFICE: 'اجتماع في المكتب',
  SITE_VISIT: 'زيارة ميدانية للموقع',
};

const TIER_LABELS: Record<ClientTier, string> = {
  A: 'فئة A (افتراضي / تأهيل متقدم)',
  B: 'فئة B (مكتبي / صفقة وتفاوض)',
  C: 'فئة C (زيارة ميدانية لمؤهّل)',
};

const ALLOWED_WEEKDAYS: Record<AppointmentType, number[]> = {
  VIRTUAL: [6, 1, 3], // Sat, Mon, Wed
  OFFICE: [0, 2, 4], // Sun, Tue, Thu
  SITE_VISIT: [6, 0, 1, 2, 3, 4], // Sat-Thu (Fri off)
};

function getOwnerPhone(): string {
  return cleanDigits(process.env.HATIF_APPOINTMENT_OWNER_PHONE || '966530656998') || '966530656998';
}

export function isAppointmentFlowEnabled(): boolean {
  return process.env.HATIF_APPOINTMENT_FLOW_ENABLED !== 'false';
}

function toAsciiDigits(input: string): string {
  return (input || '').replace(/[٠-٩۰-۹]/g, (c) => {
    const ar = '٠١٢٣٤٥٦٧٨٩'.indexOf(c);
    if (ar >= 0) return String(ar);
    const fa = '۰۱۲۳۴۵۶۷۸۹'.indexOf(c);
    return fa >= 0 ? String(fa) : c;
  });
}

function cleanDigits(phone?: string | null): string {
  return toAsciiDigits(phone || '').replace(/\D+/g, '');
}

export function toCanonicalSaudiPhone(phone?: string | null): string {
  let d = cleanDigits(phone);
  if (d.startsWith('00')) d = d.slice(2);
  if (/^05\d{8}$/.test(d)) d = '966' + d.slice(1);
  else if (/^5\d{8}$/.test(d)) d = '966' + d;
  return d;
}

function isSameSaudiPhone(a?: string | null, b?: string | null): boolean {
  const ca = toCanonicalSaudiPhone(a);
  const cb = toCanonicalSaudiPhone(b);
  if (!ca || !cb) return false;
  return ca === cb || ca.slice(-9) === cb.slice(-9);
}

function normAr(input?: string | null): string {
  return toAsciiDigits(input || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s:/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

function stripHatifFooter(notes?: string | null): string {
  return (notes || '')
    .split('\n')
    .filter((line) => !/^(نوع الرسالة:|مدة المكالمة:)/.test(line.trim()))
    .join('\n')
    .trim();
}

function getRiyadhNowParts(now: Date = new Date()) {
  const r = new Date(now.getTime() + RIYADH_OFFSET_MS);
  const y = r.getUTCFullYear();
  const m = String(r.getUTCMonth() + 1).padStart(2, '0');
  const d = String(r.getUTCDate()).padStart(2, '0');
  return {
    dateStr: `${y}-${m}-${d}`,
    weekdayIdx: r.getUTCDay(),
    hour: r.getUTCHours(),
    minute: r.getUTCMinutes(),
  };
}

function addDaysToDateStr(dateStr: string, days: number): { dateStr: string; weekdayIdx: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return {
    dateStr: dt.toISOString().slice(0, 10),
    weekdayIdx: dt.getUTCDay(),
  };
}

function getWeekdayIdx(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function formatTimeAr(timeStr?: string | null): string {
  const clean = String(timeStr || '16:30').slice(0, 5);
  const [hhRaw, mmRaw] = clean.split(':').map(Number);
  const hh = Number.isFinite(hhRaw) ? hhRaw : 16;
  const mm = Number.isFinite(mmRaw) ? mmRaw : 30;
  const period = hh >= 12 ? 'مساءً' : 'صباحاً';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${period}`;
}

function formatSlotAr(dateStr: string, startTime: string, endTime: string): string {
  const weekdayAr = AR_WEEKDAYS[getWeekdayIdx(dateStr)] || '';
  return `${weekdayAr} ${dateStr} | من ${formatTimeAr(startTime)} إلى ${formatTimeAr(endTime)}`;
}

function defaultTimesForType(type: AppointmentType): { startTime: string; endTime: string; startMinutes: number } {
  if (type === 'SITE_VISIT') {
    return { startTime: '17:00:00', endTime: '18:00:00', startMinutes: 17 * 60 };
  }
  return { startTime: '16:30:00', endTime: '17:30:00', startMinutes: 16 * 60 + 30 };
}

function defaultTierForType(type: AppointmentType): ClientTier {
  if (type === 'OFFICE') return 'B';
  if (type === 'SITE_VISIT') return 'C';
  return 'A';
}

async function sendWhatsAppSafe(toNumber: string, text: string, senderLabel: string) {
  const target = toCanonicalSaudiPhone(toNumber);
  if (!target) throw new Error('missing_target_phone');
  try {
    await sendHatifWhatsAppText({
      toNumber: target,
      text,
      openConversation: false,
    });
    return 'text' as const;
  } catch (err) {
    console.warn('hatifAppointmentFlow text fallback to template:', (err as Error)?.message || err);
    const singleLine = text.replace(/\s+/g, ' ').trim().slice(0, 900);
    await sendHatifWhatsAppTemplate({
      toNumber: target,
      templateName: 'call_details_followup',
      language: 'ar',
      bodyValues: [senderLabel, singleLine],
      openConversation: false,
    });
    return 'template' as const;
  }
}

async function getOccupiedDates(
  client: DbClient,
  fromDateStr: string,
  excludeRequestId?: string
): Promise<Set<string>> {
  const nowMs = Date.now();
  const { data } = await client
    .from('crm_appointment_requests')
    .select('id, scheduled_date, status, hold_expires_at')
    .gte('scheduled_date', fromDateStr)
    .in('status', ['CONFIRMED', 'AWAITING_CLIENT_CONFIRM']);

  const occupied = new Set<string>();
  for (const row of data || []) {
    if (excludeRequestId && row.id === excludeRequestId) continue;
    if (!row.scheduled_date) continue;
    const dStr = String(row.scheduled_date).slice(0, 10);
    if (row.status === 'CONFIRMED') {
      occupied.add(dStr);
    } else if (row.status === 'AWAITING_CLIENT_CONFIRM') {
      if (!row.hold_expires_at || Date.parse(String(row.hold_expires_at)) > nowMs) {
        occupied.add(dStr);
      }
    }
  }
  return occupied;
}

export async function findNextAvailableSlot(
  client: DbClient,
  type: AppointmentType,
  options?: { afterDateStr?: string | null; excludeRequestId?: string }
): Promise<{ scheduledDate: string; startTime: string; endTime: string } | null> {
  const nowParts = getRiyadhNowParts();
  const times = defaultTimesForType(type);
  const allowedDays = ALLOWED_WEEKDAYS[type];

  let baseDate = nowParts.dateStr;
  let startOffset = 0;

  if (options?.afterDateStr && options.afterDateStr >= nowParts.dateStr) {
    baseDate = options.afterDateStr;
    startOffset = 1;
  } else if (nowParts.hour * 60 + nowParts.minute > times.startMinutes - 30) {
    startOffset = 1;
  }

  const occupied = await getOccupiedDates(client, nowParts.dateStr, options?.excludeRequestId);

  for (let offset = startOffset; offset <= 35; offset++) {
    const candidate = addDaysToDateStr(baseDate, offset);
    if (candidate.weekdayIdx === 5) continue; // Friday strictly off
    if (!allowedDays.includes(candidate.weekdayIdx)) continue;
    if (occupied.has(candidate.dateStr)) continue;
    return {
      scheduledDate: candidate.dateStr,
      startTime: times.startTime,
      endTime: times.endTime,
    };
  }
  return null;
}

export function detectAppointmentTypeFromText(rawText: string): AppointmentType | 'UNSPECIFIED' {
  const n = normAr(stripHatifFooter(rawText));
  if (!n) return 'UNSPECIFIED';
  if (/(افتراضي|اونلاين|اون لاين|عن بعد|زوم|zoom|meet|ميتنق|اونلاين|فيديو)/.test(n)) {
    return 'VIRTUAL';
  }
  if (/(المكتب|مكتب|مكتبي|مكتبيه|في المكتب|بالمكتب|مقركم|المقر|حضوري)/.test(n)) {
    return 'OFFICE';
  }
  if (/(زياره|معاينه|ميداني|ميدانيه|اشوف العقار|اشوف الشقه|اشوف الفيلا|اشوف العماره|اشوف الارض|اشوف الموقع|اطلع اشوف|نعاين|الموقع|اشوفها|اشوفه)/.test(n)) {
    return 'SITE_VISIT';
  }
  return 'UNSPECIFIED';
}

export function detectAppointmentIntentFromText(rawText: string): DetectedAppointmentIntent {
  const clean = stripHatifFooter(rawText);
  const n = normAr(clean);
  if (!n || n.length < 4) {
    return { detected: false, type: 'UNSPECIFIED', client_tier: 'A', summary_ar: '', property_hint: '' };
  }

  // Ignore explicit negations ("ما أبغى زيارة")
  if (/(ما ابغ|ما ابي|لا اريد|بدون زياره|بدون موعد|مو الحين|مو الان|لاحقا|بعدين)/.test(n)) {
    return { detected: false, type: 'UNSPECIFIED', client_tier: 'A', summary_ar: '', property_hint: '' };
  }

  const type = detectAppointmentTypeFromText(clean);
  const hasMeetingKeyword =
    /(موعد|اجتماع|نلتقي|نتقابل|اقابلك|اقابلكم|نجلس|جلسه|زياره|معاينه|ميداني|افتراضي|اونلاين|في المكتب|بالمكتب|اشوف العقار|اشوف الشقه|اشوف الفيلا|اشوف العماره|اشوف الموقع|اطلع اشوف|نعاين)/.test(
      n
    );

  if (!hasMeetingKeyword) {
    return { detected: false, type: 'UNSPECIFIED', client_tier: 'A', summary_ar: '', property_hint: '' };
  }

  return {
    detected: true,
    type,
    client_tier: type === 'UNSPECIFIED' ? 'A' : defaultTierForType(type),
    summary_ar: clean.replace(/\s+/g, ' ').slice(0, 140),
    property_hint: '',
  };
}

function parseCustomSlotFromOwner(
  rawText: string,
  type: AppointmentType
): { scheduledDate: string; startTime: string; endTime: string } | null {
  const n = normAr(stripHatifFooter(rawText));
  const nowParts = getRiyadhNowParts();
  let targetDate: string | null = null;

  // 1. Explicit YYYY-MM-DD
  const isoMatch = n.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = String(Number(isoMatch[2])).padStart(2, '0');
    const d = String(Number(isoMatch[3])).padStart(2, '0');
    targetDate = `${y}-${m}-${d}`;
  }

  // 2. Explicit DD/MM or DD-MM
  if (!targetDate) {
    const dmMatch = n.match(/\b(\d{1,2})[/-](\d{1,2})\b/);
    if (dmMatch) {
      const dNum = Number(dmMatch[1]);
      const mNum = Number(dmMatch[2]);
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12) {
        const yNow = Number(nowParts.dateStr.slice(0, 4));
        const candidate = `${yNow}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
        targetDate = candidate >= nowParts.dateStr ? candidate : `${yNow + 1}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
      }
    }
  }

  // 3. Relative / Arabic weekday
  if (!targetDate) {
    if (/\b(اليوم)\b/.test(n)) {
      targetDate = nowParts.dateStr;
    } else if (/\b(بكره|غدا)\b/.test(n)) {
      targetDate = addDaysToDateStr(nowParts.dateStr, 1).dateStr;
    } else {
      const dayMap: Array<[RegExp, number]> = [
        [/الاحد|احد/, 0],
        [/الاثنين|اثنين/, 1],
        [/الثلاثاء|ثلاثاء|الثلوث/, 2],
        [/الاربعاء|اربعاء|الربوع/, 3],
        [/الخميس|خميس/, 4],
        [/السبت|سبت/, 6],
      ];
      for (const [rx, wd] of dayMap) {
        if (rx.test(n)) {
          for (let offset = 0; offset <= 7; offset++) {
            const c = addDaysToDateStr(nowParts.dateStr, offset);
            if (c.weekdayIdx === wd) {
              if (offset === 0 && nowParts.hour >= 17) continue;
              targetDate = c.dateStr;
              break;
            }
          }
          break;
        }
      }
    }
  }

  if (!targetDate) return null;

  // Optional custom time (e.g. "4:30", "5:00", "17:00", "الساعة 5")
  const defaults = defaultTimesForType(type);
  let startTime = defaults.startTime;
  let endTime = defaults.endTime;

  const timeMatch = n.match(/\b(\d{1,2}):(\d{2})\b/) || n.match(/(?:الساعه|ساعه)\s*(\d{1,2})\b/);
  if (timeMatch) {
    let hh = Number(timeMatch[1]);
    const mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
    if (hh >= 1 && hh <= 11 && !/صباح/.test(n)) hh += 12;
    if (hh >= 8 && hh <= 22 && mm >= 0 && mm <= 59) {
      startTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
      const endH = Math.min(23, hh + 1);
      endTime = `${String(endH).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
    }
  }

  return { scheduledDate: targetDate, startTime, endTime };
}

async function promptOwnerForInitApproval(client: DbClient, row: AppointmentRequestRow) {
  const typeLabel = TYPE_LABELS[row.appointment_type];
  const tierLabel = TIER_LABELS[row.client_tier];
  const summary = (row.request_summary_ar || 'طلب تنسيق موعد').slice(0, 140);

  const msg = [
    `🔔 طلب موعد جديد (${row.request_code})`,
    `العميل: ${row.customer_name || row.canonical_phone} (+${row.canonical_phone})`,
    `التصنيف: ${tierLabel}`,
    `النوع المطلوب: ${typeLabel}`,
    row.property_hint ? `العقار/الموقع: ${row.property_hint}` : '',
    `الملخص: ${summary}`,
    '',
    `هل تريد أن أقترح على العميل ${typeLabel}؟`,
    `رد بـ (نعم) أو (لا) — أو (نعم ${row.request_code}) عند تعدد الطلبات.`,
  ]
    .filter(Boolean)
    .join('\n');

  await sendWhatsAppSafe(row.owner_phone, msg, `طلب موعد ${row.request_code}`);
  await client
    .from('crm_appointment_requests')
    .update({ last_owner_prompt_at: new Date().toISOString() })
    .eq('id', row.id);
}

async function promptOwnerForSlotApproval(
  client: DbClient,
  row: AppointmentRequestRow,
  slot: { scheduledDate: string; startTime: string; endTime: string },
  extraNote?: string
) {
  const typeLabel = TYPE_LABELS[row.appointment_type];
  const slotText = formatSlotAr(slot.scheduledDate, slot.startTime, slot.endTime);

  const msg = [
    `📅 الموعد المقترح للطلب (${row.request_code})`,
    extraNote || '',
    `العميل: ${row.customer_name || row.canonical_phone} (+${row.canonical_phone})`,
    `النوع: ${typeLabel}`,
    `الموعد المقترح: ${slotText} (لا يوجد تعارض)`,
    '',
    `هل أرسل هذا الموعد للعميل؟`,
    `رد بـ (نعم) للاعتماد والإرسال، أو (لا) للإلغاء، أو (بديل) لأقرب يوم تالٍ، أو اكتب يوماً بديلاً (مثال: الاثنين 4:30).`,
  ]
    .filter(Boolean)
    .join('\n');

  await sendWhatsAppSafe(row.owner_phone, msg, `اعتماد موعد ${row.request_code}`);
  await client
    .from('crm_appointment_requests')
    .update({
      status: 'AWAITING_OWNER_SLOT',
      scheduled_date: slot.scheduledDate,
      start_time: slot.startTime,
      end_time: slot.endTime,
      last_owner_prompt_at: new Date().toISOString(),
    })
    .eq('id', row.id);
}

async function sendSlotProposalToCustomer(
  client: DbClient,
  row: AppointmentRequestRow,
  slot: { scheduledDate: string; startTime: string; endTime: string }
) {
  const typeLabel = TYPE_LABELS[row.appointment_type];
  const slotText = formatSlotAr(slot.scheduledDate, slot.startTime, slot.endTime);
  const customerMsg = [
    `حياك الله في كحل العقارية،`,
    `يسعدنا تنسيق ${typeLabel} معك يوم ${slotText}.`,
    `هل هذا الموعد مناسب لك لتأكيده؟`,
  ].join('\n');

  await sendWhatsAppSafe(row.canonical_phone, customerMsg, 'شركة كحل العقارية');

  const nowIso = new Date().toISOString();
  const holdUntil = new Date(Date.now() + SOFT_HOLD_MS).toISOString();

  await client
    .from('crm_appointment_requests')
    .update({
      status: 'AWAITING_CLIENT_CONFIRM',
      scheduled_date: slot.scheduledDate,
      start_time: slot.startTime,
      end_time: slot.endTime,
      owner_slot_approved_at: nowIso,
      sent_to_client_at: nowIso,
      hold_expires_at: holdUntil,
    })
    .eq('id', row.id);

  await client.from('crm_activities').insert({
    lead_id: row.lead_id,
    lead_or_client_name: row.customer_name || row.canonical_phone,
    activity_type: 'WHATSAPP',
    title: `اقتراح موعد (${row.request_code} · ${typeLabel})`,
    notes: customerMsg,
    due_date: slot.scheduledDate,
    status: 'COMPLETED',
    created_by_name: 'منسّق المواعيد · هاتف AI',
  });
}

async function logConfirmedAppointmentActivity(client: DbClient, row: AppointmentRequestRow, slotText: string) {
  const typeLabel = TYPE_LABELS[row.appointment_type];
  const preferredType = row.appointment_type === 'SITE_VISIT' ? 'SHOWING' : 'MEETING';
  const payload = {
    lead_id: row.lead_id,
    lead_or_client_name: row.customer_name || row.canonical_phone,
    activity_type: preferredType,
    title: `موعد مؤكد (${row.request_code}): ${typeLabel}`,
    notes: `${typeLabel} — ${slotText}\nالعميل: ${row.customer_name || row.canonical_phone} (+${row.canonical_phone})\n${row.request_summary_ar || ''}`.trim(),
    due_date: row.scheduled_date || new Date().toISOString().slice(0, 10),
    status: 'PENDING',
    created_by_name: 'منسّق المواعيد · هاتف AI',
  };
  const { error } = await client.from('crm_activities').insert(payload);
  if (error) {
    await client.from('crm_activities').insert({ ...payload, activity_type: 'NOTE' });
  }
}

export async function handleOwnerAppointmentCommand(params: {
  client: DbClient;
  phone?: string;
  notes: string;
}): Promise<{ handled: boolean; appointmentFlow?: boolean; action?: string; requestCode?: string }> {
  if (!isAppointmentFlowEnabled()) return { handled: false };
  const ownerPhone = getOwnerPhone();
  if (!isSameSaudiPhone(params.phone, ownerPhone)) return { handled: false };

  const rawClean = stripHatifFooter(params.notes);
  const n = normAr(rawClean);
  if (!n) return { handled: false };

  // Quick command: list open/confirmed appointments
  if (/^(المواعيد|الطلبات|مواعيدي|جدولي)$/.test(n)) {
    const todayStr = getRiyadhNowParts().dateStr;
    const { data: rows } = await params.client
      .from('crm_appointment_requests')
      .select('*')
      .or(`status.in.(AWAITING_OWNER_INIT,AWAITING_OWNER_SLOT,AWAITING_CLIENT_CONFIRM),and(status.eq.CONFIRMED,scheduled_date.gte.${todayStr})`)
      .order('updated_at', { ascending: false })
      .limit(10);

    const list = (rows || []) as AppointmentRequestRow[];
    const body =
      list.length === 0
        ? 'لا توجد طلبات مواعيد معلقة أو مؤكدة قادمة حالياً.'
        : list
            .map((r) => {
              const dt = r.scheduled_date && r.start_time && r.end_time ? ` | ${formatSlotAr(r.scheduled_date, r.start_time, r.end_time)}` : '';
              return `• ${r.request_code} [${r.status}] — ${r.customer_name || r.canonical_phone} (${TYPE_LABELS[r.appointment_type]})${dt}`;
            })
            .join('\n');

    await sendWhatsAppSafe(ownerPhone, `📋 ملخص المواعيد:\n${body}`, 'ملخص المواعيد');
    return { handled: true, appointmentFlow: true, action: 'owner_list_appointments' };
  }

  // Load owner-pending requests
  const { data: pendingRows } = await params.client
    .from('crm_appointment_requests')
    .select('*')
    .in('status', ['AWAITING_OWNER_INIT', 'AWAITING_OWNER_SLOT'])
    .order('last_owner_prompt_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .limit(10);

  const pending = (pendingRows || []) as AppointmentRequestRow[];
  if (pending.length === 0) return { handled: false };

  // Match optional request code (e.g., M14 or #M14)
  const codeMatch = rawClean.match(/#?(m\d+)/i);
  const requestedCode = codeMatch ? codeMatch[1].toUpperCase() : null;
  const target = requestedCode ? pending.find((r) => r.request_code.toUpperCase() === requestedCode) : pending[0];
  if (!target) return { handled: false };

  const withoutCode = normAr(rawClean.replace(/#?m\d+/gi, ' ').trim());
  const isYes = /^(نعم|اي|ايه|ايوه|موافق|اعتمد|تم|اوكي|اوك|ok|yes|y|صح|اكيد|ممتاز|ارسل|ارسله|توكل)(\s|$)/.test(withoutCode);
  const isNo = /^(لا|رفض|ارفض|الغاء|الغي|كنسل|no|n|cancel|reject|غير مناسب)(\s|$)/.test(withoutCode);
  const isAlt = /^(بديل|التالي|غيره|موعد اخر|موعد ثاني|يوم ثاني|يوم اخر|اقترح غيره|next)(\s|$)/.test(withoutCode);
  const customSlot =
    target.status === 'AWAITING_OWNER_SLOT' ? parseCustomSlotFromOwner(withoutCode, target.appointment_type) : null;

  // If Mohammed wrote an unrelated message (e.g. testing the AI bot), do not hijack it
  if (!isYes && !isNo && !isAlt && !customSlot) {
    return { handled: false };
  }

  const remainingCodes = pending
    .filter((r) => r.id !== target.id)
    .map((r) => r.request_code);
  const remainingNote = remainingCodes.length > 0 ? `\n(طلبات أخرى بانتظار ردك: ${remainingCodes.join('، ')})` : '';

  // STAGE 1: Owner responding to initial approval (AWAITING_OWNER_INIT)
  if (target.status === 'AWAITING_OWNER_INIT') {
    if (isNo) {
      await params.client
        .from('crm_appointment_requests')
        .update({ status: 'REJECTED_BY_OWNER', rejection_reason: 'owner_declined_init' })
        .eq('id', target.id);
      await sendWhatsAppSafe(
        ownerPhone,
        `❌ تم إغلاق طلب الموعد (${target.request_code}) ولن يتم اقتراح موعد على العميل.${remainingNote}`,
        `إغلاق ${target.request_code}`
      );
      return { handled: true, appointmentFlow: true, action: 'owner_rejected_init', requestCode: target.request_code };
    }

    if (isYes) {
      const nextSlot = await findNextAvailableSlot(params.client, target.appointment_type, {
        excludeRequestId: target.id,
      });
      if (!nextSlot) {
        await sendWhatsAppSafe(
          ownerPhone,
          `⚠️ لم يتم العثور على يوم فارغ خلال 35 يوماً للطلب (${target.request_code}). يمكنك إرسال تاريخ مخصص لاحقاً.`,
          `لا يوجد موعد فارغ ${target.request_code}`
        );
        return { handled: true, appointmentFlow: true, action: 'no_slot_available', requestCode: target.request_code };
      }

      await params.client
        .from('crm_appointment_requests')
        .update({ owner_init_approved_at: new Date().toISOString() })
        .eq('id', target.id);

      await promptOwnerForSlotApproval(params.client, target, nextSlot);
      return { handled: true, appointmentFlow: true, action: 'owner_approved_init_slot_proposed', requestCode: target.request_code };
    }

    return { handled: false };
  }

  // STAGE 2: Owner responding to proposed slot (AWAITING_OWNER_SLOT)
  if (target.status === 'AWAITING_OWNER_SLOT') {
    if (isNo) {
      await params.client
        .from('crm_appointment_requests')
        .update({ status: 'CANCELLED_BY_OWNER', rejection_reason: 'owner_cancelled_slot' })
        .eq('id', target.id);
      await sendWhatsAppSafe(
        ownerPhone,
        `❌ تم إلغاء الموعد المقترح للطلب (${target.request_code}) ولن يُرسل للعميل.${remainingNote}`,
        `إلغاء ${target.request_code}`
      );
      return { handled: true, appointmentFlow: true, action: 'owner_cancelled_slot', requestCode: target.request_code };
    }

    if (isAlt) {
      const altSlot = await findNextAvailableSlot(params.client, target.appointment_type, {
        afterDateStr: target.scheduled_date,
        excludeRequestId: target.id,
      });
      if (!altSlot) {
        await sendWhatsAppSafe(
          ownerPhone,
          `⚠️ لا يوجد يوم بديل متاح خلال الفترة القادمة للطلب (${target.request_code}).`,
          `لا يوجد بديل ${target.request_code}`
        );
        return { handled: true, appointmentFlow: true, action: 'no_alt_slot', requestCode: target.request_code };
      }
      await promptOwnerForSlotApproval(params.client, target, altSlot, '🔄 تم اختيار أقرب موعد بديل متاح:');
      return { handled: true, appointmentFlow: true, action: 'owner_requested_alt_slot', requestCode: target.request_code };
    }

    let finalSlot: { scheduledDate: string; startTime: string; endTime: string } | null = null;
    if (customSlot) {
      if (getWeekdayIdx(customSlot.scheduledDate) === 5) {
        await sendWhatsAppSafe(
          ownerPhone,
          `⚠️ يوم الجمعة مغلق حسب الجدول. اختر يوماً آخر للطلب (${target.request_code}) أو رد بـ (بديل).`,
          `تعارض الجمعة ${target.request_code}`
        );
        return { handled: true, appointmentFlow: true, action: 'owner_custom_slot_friday_blocked', requestCode: target.request_code };
      }
      const occupied = await getOccupiedDates(params.client, getRiyadhNowParts().dateStr, target.id);
      if (occupied.has(customSlot.scheduledDate)) {
        await sendWhatsAppSafe(
          ownerPhone,
          `⚠️ يوم ${customSlot.scheduledDate} محجوز مسبقاً لموعد آخر. اختر يوماً آخر للطلب (${target.request_code}) أو رد بـ (بديل).`,
          `تعارض يوم ${target.request_code}`
        );
        return { handled: true, appointmentFlow: true, action: 'owner_custom_slot_conflict', requestCode: target.request_code };
      }
      finalSlot = customSlot;
    } else if (isYes && target.scheduled_date && target.start_time && target.end_time) {
      finalSlot = {
        scheduledDate: String(target.scheduled_date).slice(0, 10),
        startTime: String(target.start_time),
        endTime: String(target.end_time),
      };
    }

    if (!finalSlot) return { handled: false };

    await sendSlotProposalToCustomer(params.client, target, finalSlot);
    const slotText = formatSlotAr(finalSlot.scheduledDate, finalSlot.startTime, finalSlot.endTime);
    await sendWhatsAppSafe(
      ownerPhone,
      `✅ تم إرسال الموعد المقترح (${slotText}) للعميل في الطلب (${target.request_code}) وحجز اليوم مؤقتاً بانتظار تأكيد العميل.${remainingNote}`,
      `تم إرسال المقترح ${target.request_code}`
    );
    return { handled: true, appointmentFlow: true, action: 'slot_sent_to_client', requestCode: target.request_code };
  }

  return { handled: false };
}

export async function handleCustomerAppointmentReply(params: {
  client: DbClient;
  leadId: string;
  leadName: string;
  phone?: string;
  notes: string;
  canSendLive: boolean;
}): Promise<{ handled: boolean; appointmentFlow?: boolean; action?: string; requestCode?: string }> {
  if (!isAppointmentFlowEnabled()) return { handled: false };
  const canonical = toCanonicalSaudiPhone(params.phone);
  if (!canonical) return { handled: false };

  const { data: openRows } = await params.client
    .from('crm_appointment_requests')
    .select('*')
    .eq('canonical_phone', canonical)
    .in('status', ['AWAITING_CLIENT_TYPE', 'AWAITING_CLIENT_CONFIRM'])
    .order('updated_at', { ascending: false })
    .limit(1);

  const openReq = (openRows?.[0] as AppointmentRequestRow | undefined) || undefined;
  if (!openReq) return { handled: false };

  // Expire stale AWAITING_CLIENT_TYPE after 24h
  if (openReq.status === 'AWAITING_CLIENT_TYPE' && Date.now() - Date.parse(openReq.updated_at) > 24 * 60 * 60 * 1000) {
    await params.client.from('crm_appointment_requests').update({ status: 'EXPIRED' }).eq('id', openReq.id);
    return { handled: false };
  }

  const clean = stripHatifFooter(params.notes);
  const n = normAr(clean);

  // Case A: Customer was asked which type of appointment they want
  if (openReq.status === 'AWAITING_CLIENT_TYPE') {
    const chosenType = detectAppointmentTypeFromText(clean);
    if (chosenType === 'UNSPECIFIED') {
      if (/^(لا|شكرا|لا شكرا|ما ابغ|بعدين|لاحقا)(\s|$)/.test(n)) {
        await params.client.from('crm_appointment_requests').update({ status: 'CLIENT_DECLINED' }).eq('id', openReq.id);
      }
      return { handled: false };
    }

    const updatedSummary = openReq.request_summary_ar || clean.slice(0, 140);
    const { data: updatedRow } = await params.client
      .from('crm_appointment_requests')
      .update({
        appointment_type: chosenType,
        client_tier: defaultTierForType(chosenType),
        status: 'AWAITING_OWNER_INIT',
        request_summary_ar: updatedSummary,
      })
      .eq('id', openReq.id)
      .select('*')
      .single();

    const rowToPrompt = (updatedRow as AppointmentRequestRow) || {
      ...openReq,
      appointment_type: chosenType,
      client_tier: defaultTierForType(chosenType),
      status: 'AWAITING_OWNER_INIT' as const,
    };

    const holdingReply = `أبشر، جاري مراجعة أقرب موعد متاح لـ${TYPE_LABELS[chosenType]} وتنسيقه معك في أقرب وقت بإذن الله.`;
    if (params.canSendLive) {
      await sendWhatsAppSafe(canonical, holdingReply, 'شركة كحل العقارية');
      await params.client.from('crm_activities').insert({
        lead_id: params.leadId,
        lead_or_client_name: params.leadName,
        activity_type: 'WHATSAPP',
        title: `رد تنسيق موعد (${rowToPrompt.request_code})`,
        notes: holdingReply,
        due_date: new Date().toISOString().slice(0, 10),
        status: 'COMPLETED',
        created_by_name: 'منسّق المواعيد · هاتف AI',
      });
      await promptOwnerForInitApproval(params.client, rowToPrompt);
    }

    return { handled: true, appointmentFlow: true, action: 'client_selected_type_owner_prompted', requestCode: rowToPrompt.request_code };
  }

  // Case B: Customer replying to a proposed slot (AWAITING_CLIENT_CONFIRM)
  if (openReq.status === 'AWAITING_CLIENT_CONFIRM') {
    const isConfirm = /(نعم|مناسب|موافق|تمام|اوكي|اوك|ok|yes|ممتاز|ان شاء الله|انشالله|اكيد|خلاص|طيب|توكل|باذن الله|تم|اعتمد|اكد|تأكيد|تاكيد)/.test(
      n
    );
    const isDecline = /(لا|ما يناسب|غير مناسب|مشغول|يوم ثاني|موعد اخر|موعد ثاني|غيره|اجل|ما اقدر|صعب|تاجيل|الغاء|الغي)/.test(
      n
    );

    if (isConfirm && !isDecline && openReq.scheduled_date && openReq.start_time && openReq.end_time) {
      const slotText = formatSlotAr(
        String(openReq.scheduled_date).slice(0, 10),
        String(openReq.start_time),
        String(openReq.end_time)
      );

      const { error: confirmErr } = await params.client
        .from('crm_appointment_requests')
        .update({
          status: 'CONFIRMED',
          client_confirmed_at: new Date().toISOString(),
          hold_expires_at: null,
        })
        .eq('id', openReq.id);

      if (confirmErr) {
        // Unique index conflict (day was taken while waiting) -> automatically propose next slot to owner
        const nextSlot = await findNextAvailableSlot(params.client, openReq.appointment_type, {
          afterDateStr: String(openReq.scheduled_date).slice(0, 10),
          excludeRequestId: openReq.id,
        });
        if (params.canSendLive) {
          await sendWhatsAppSafe(
            canonical,
            'نعتذر منك، تم حجز هذا اليوم للتو؛ سنراجع لك أقرب موعد بديل مناسب ونؤكده معك قريباً.',
            'شركة كحل العقارية'
          );
          if (nextSlot) {
            await promptOwnerForSlotApproval(
              params.client,
              openReq,
              nextSlot,
              '⚠️ حدث تعارض عند تأكيد العميل، هذا أقرب موعد بديل:'
            );
          }
        }
        return { handled: true, appointmentFlow: true, action: 'client_confirm_day_conflict_requeued', requestCode: openReq.request_code };
      }

      const confirmMsg = `تم تأكيد موعدك في كحل العقارية بنجاح:\n📅 ${TYPE_LABELS[openReq.appointment_type]}\n🗓️ ${slotText}\nنسعد بخدمتك دائماً.`;
      if (params.canSendLive) {
        await sendWhatsAppSafe(canonical, confirmMsg, 'شركة كحل العقارية');
        await logConfirmedAppointmentActivity(params.client, openReq, slotText);
        await sendWhatsAppSafe(
          openReq.owner_phone,
          `✅ تم تأكيد الموعد من العميل (${openReq.request_code})\nالعميل: ${openReq.customer_name || openReq.canonical_phone} (+${openReq.canonical_phone})\nالنوع: ${TYPE_LABELS[openReq.appointment_type]}\nالموعد: ${slotText}\nتم إغلاق هذا اليوم في جدول المواعيد تلقائياً.`,
          `تأكيد موعد ${openReq.request_code}`
        );
      }
      return { handled: true, appointmentFlow: true, action: 'appointment_confirmed', requestCode: openReq.request_code };
    }

    if (isDecline) {
      const nextSlot = await findNextAvailableSlot(params.client, openReq.appointment_type, {
        afterDateStr: openReq.scheduled_date ? String(openReq.scheduled_date).slice(0, 10) : null,
        excludeRequestId: openReq.id,
      });

      const politeWait = 'لا بأس أبداً، سنراجع لك موعداً بديلاً مناسباً ونبلغك به في أقرب وقت.';
      if (params.canSendLive) {
        await sendWhatsAppSafe(canonical, politeWait, 'شركة كحل العقارية');
        if (nextSlot) {
          await promptOwnerForSlotApproval(
            params.client,
            openReq,
            nextSlot,
            `🔄 العميل اعتذر عن الموعد السابق (${openReq.scheduled_date || ''}) ورسالته: "${clean.slice(0, 90)}"`
          );
        } else {
          await params.client
            .from('crm_appointment_requests')
            .update({ status: 'CLIENT_DECLINED', hold_expires_at: null })
            .eq('id', openReq.id);
        }
      }
      return { handled: true, appointmentFlow: true, action: 'client_declined_alt_requested', requestCode: openReq.request_code };
    }
  }

  return { handled: false };
}

export async function initiateAppointmentRequest(params: {
  client: DbClient;
  leadId: string;
  leadName: string;
  phone?: string;
  notes: string;
  intent: DetectedAppointmentIntent;
  canSendLive: boolean;
}): Promise<{ handled: boolean; appointmentFlow: boolean; action: string; requestCode?: string }> {
  const canonical = toCanonicalSaudiPhone(params.phone);
  if (!canonical) {
    return { handled: false, appointmentFlow: false, action: 'missing_phone' };
  }

  // Avoid duplicate open requests for the same customer
  const { data: existing } = await params.client
    .from('crm_appointment_requests')
    .select('id, request_code, status')
    .eq('canonical_phone', canonical)
    .in('status', ['AWAITING_CLIENT_TYPE', 'AWAITING_OWNER_INIT', 'AWAITING_OWNER_SLOT', 'AWAITING_CLIENT_CONFIRM'])
    .order('updated_at', { ascending: false })
    .limit(1);

  if (existing && existing.length > 0) {
    return {
      handled: true,
      appointmentFlow: true,
      action: `already_open_${existing[0].status}`,
      requestCode: existing[0].request_code,
    };
  }

  const ownerPhone = getOwnerPhone();
  const intentType = params.intent.type;
  const isUnspecified = intentType === 'UNSPECIFIED';
  const dbType: AppointmentType = intentType === 'UNSPECIFIED' ? 'VIRTUAL' : intentType;
  const dbStatus: AppointmentStatus = isUnspecified ? 'AWAITING_CLIENT_TYPE' : 'AWAITING_OWNER_INIT';
  const tier: ClientTier = params.intent.client_tier || defaultTierForType(dbType);

  const { data: inserted, error } = await params.client
    .from('crm_appointment_requests')
    .insert({
      lead_id: params.leadId,
      customer_name: params.leadName,
      canonical_phone: canonical,
      client_tier: tier,
      appointment_type: dbType,
      status: dbStatus,
      request_summary_ar: (params.intent.summary_ar || stripHatifFooter(params.notes)).slice(0, 240),
      property_hint: (params.intent.property_hint || '').slice(0, 160) || null,
      owner_phone: ownerPhone,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    console.error('hatifAppointmentFlow insert error:', error?.message || error);
    return { handled: false, appointmentFlow: false, action: 'db_insert_failed' };
  }

  const row = inserted as AppointmentRequestRow;

  if (isUnspecified) {
    const askTypeMsg =
      'حياك الله في كحل العقارية، هل تود أن أنسّق لك موعداً — اجتماع افتراضي، أو اجتماع في المكتب، أو زيارة ميدانية للموقع؟';
    if (params.canSendLive) {
      await sendWhatsAppSafe(canonical, askTypeMsg, 'شركة كحل العقارية');
      await params.client.from('crm_activities').insert({
        lead_id: params.leadId,
        lead_or_client_name: params.leadName,
        activity_type: 'WHATSAPP',
        title: `استفسار نوع الموعد (${row.request_code})`,
        notes: askTypeMsg,
        due_date: new Date().toISOString().slice(0, 10),
        status: 'COMPLETED',
        created_by_name: 'منسّق المواعيد · هاتف AI',
      });
    }
    return { handled: true, appointmentFlow: true, action: 'asked_client_appointment_type', requestCode: row.request_code };
  }

  const holdingMsg = `حياك الله في كحل العقارية، أبشر — جاري مراجعة أقرب موعد متاح لـ${TYPE_LABELS[dbType]} وتنسيقه معك في أقرب وقت بإذن الله.`;
  if (params.canSendLive) {
    await sendWhatsAppSafe(canonical, holdingMsg, 'شركة كحل العقارية');
    await params.client.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName,
      activity_type: 'WHATSAPP',
      title: `استلام طلب موعد (${row.request_code} · ${TYPE_LABELS[dbType]})`,
      notes: holdingMsg,
      due_date: new Date().toISOString().slice(0, 10),
      status: 'COMPLETED',
      created_by_name: 'منسّق المواعيد · هاتف AI',
    });
    await promptOwnerForInitApproval(params.client, row);
  }

  return { handled: true, appointmentFlow: true, action: 'owner_prompted_for_init', requestCode: row.request_code };
}
