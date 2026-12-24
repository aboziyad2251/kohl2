import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppTemplate, sendHatifWhatsAppText } from '@/lib/integrations/hatif';
import {
  detectAppointmentIntentFromText,
  handleCustomerAppointmentReply,
  handleOwnerAppointmentCommand,
  initiateAppointmentRequest,
  isAppointmentFlowEnabled,
  type AppointmentType,
  type ClientTier,
} from '@/lib/integrations/hatifAppointmentFlow';

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const DEDUP_RECENT_AI_MS = 90 * 1000;
const DEDUP_SAME_TEXT_MS = 15 * 60 * 1000;
const TRAINING_CACHE_TTL_MS = 15 * 60 * 1000;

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

// Layer-1 in-memory mutex to block simultaneous webhook retries / burst messages per lead
const inFlightLeads = new Map<string, number>();

let trainingCache: { loadedAt: number; text: string } = { loadedAt: 0, text: '' };

function cleanDigits(phone?: string | null): string {
  return (phone || '').replace(/\D+/g, '');
}

function normalizeText(input?: string | null): string {
  return (input || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function isAutomatedActor(actor?: string | null): boolean {
  const name = (actor || '').trim();
  if (!name) return true;
  return AUTOMATED_ACTORS.includes(name) || /رد آلي|مسودة|مطابقة|توجيه ذكي|تذكير متابعة|ربط تلقائي|Voice AI/i.test(name);
}

function isHumanEmployeeActivity(row: {
  created_by_name?: string | null;
  title?: string | null;
  notes?: string | null;
}): boolean {
  const actor = (row.created_by_name || '').trim();
  if (actor && !isAutomatedActor(actor)) return true;
  const meta = `${row.title || ''} ${row.notes || ''}`;
  if (/صادر|outbound|رد الموظف/i.test(meta) && !/رد آلي/i.test(actor)) return true;
  return false;
}

function isWhitelistedTestNumber(phone?: string | null): boolean {
  const raw = (process.env.HATIF_AI_TEST_NUMBERS || '').trim();
  if (!raw || !phone) return false;
  const target = cleanDigits(phone);
  return raw
    .split(',')
    .map((x) => cleanDigits(x))
    .filter(Boolean)
    .some((allowed) => target.endsWith(allowed) || allowed.endsWith(target));
}

export interface ShiftEmployee {
  name: string;
  crmName: string;
  employeeId: string | null;
  phone: string;
}

export function getRiyadhScheduleState(now: Date = new Date()): {
  active: boolean;
  weekday: string;
  hour: number;
  shift: ShiftEmployee | null;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh',
    weekday: 'short',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = hourRaw === 24 ? 0 : hourRaw;

  if (weekday === 'Fri') {
    return { active: false, weekday, hour, shift: null };
  }
  if (hour < 10 || hour >= 23) {
    return { active: false, weekday, hour, shift: null };
  }
  if (hour >= 10 && hour < 17) {
    return {
      active: true,
      weekday,
      hour,
      shift: {
        name: 'Orjwan',
        crmName: 'أرجوان إبراهيم سخاخني',
        employeeId: '78179426-a303-4aea-9563-640606b51cb2',
        phone: '966549089049',
      },
    };
  }
  const delegatePhone = cleanDigits(process.env.HATIF_VACATION_DELEGATE_PHONE || '');
  if (delegatePhone.length >= 9) {
    const normDelegate = delegatePhone.startsWith('05') ? '966' + delegatePhone.slice(1) : delegatePhone;
    const isOrjwan = normDelegate.endsWith('549089049');
    const isSalim = normDelegate.endsWith('555500302');
    const delegateName =
      (process.env.HATIF_VACATION_DELEGATE_NAME || '').trim() ||
      (isOrjwan ? 'Orjwan' : isSalim ? 'Salim' : 'Delegate');
    const delegateCrmName =
      (process.env.HATIF_VACATION_DELEGATE_CRM_NAME || '').trim() ||
      (isOrjwan ? 'أرجوان إبراهيم سخاخني' : isSalim ? 'سالم' : delegateName);
    return {
      active: true,
      weekday,
      hour,
      shift: {
        name: delegateName,
        crmName: delegateCrmName,
        employeeId: isOrjwan ? '78179426-a303-4aea-9563-640606b51cb2' : null,
        phone: normDelegate,
      },
    };
  }

  return {
    active: true,
    weekday,
    hour,
    shift: {
      name: 'Mohammed',
      crmName: 'Mohammed Abotargah',
      employeeId: null,
      phone: '966530656998',
    },
  };
}

interface AiRoutingDecision {
  status: 'active' | 'deactivated';
  action: 'ignore' | 'reply_only' | 'escalate_and_reply';
  assigned_employee: {
    name: 'Orjwan' | 'Mohammed' | null;
    phone: string | null;
  };
  customer_reply: string;
  appointment_request?: {
    detected?: boolean;
    type?: AppointmentType | 'UNSPECIFIED';
    client_tier?: ClientTier;
    summary_ar?: string;
    property_hint?: string;
  };
  employee_reminder: string;
}

const PRIVATE_STAFF_CORES = [
  '530656998',
  '555500302',
  '549089049',
  '531254123',
  '530658988',
];

function toAsciiDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (c) => {
    const ar = '٠١٢٣٤٥٦٧٨٩'.indexOf(c);
    if (ar >= 0) return String(ar);
    const fa = '۰۱۲۳۴۵۶۷۸۹'.indexOf(c);
    return fa >= 0 ? String(fa) : c;
  });
}

function sanitizeCustomerReply(raw: string): string {
  const safeFallback =
    'حياك الله في كحل العقارية، وصلنا طلبك وبإذن الله نخدمك في أقرب وقت عبر هذا الرقم الرسمي.';
  if (!raw || !raw.trim()) return '';

  let cleaned = raw.split(/---\s*تنبيه الموظف/i)[0].trim();

  const envCores = (process.env.HATIF_AI_TEST_NUMBERS || '')
    .split(',')
    .map((x) => toAsciiDigits(x).replace(/\D+/g, '').slice(-9))
    .filter((x) => x.length === 9);
  const blockedCores = Array.from(new Set(PRIVATE_STAFF_CORES.concat(envCores)));

  const asciiView = toAsciiDigits(cleaned);
  const digitsOnly = asciiView.replace(/\D+/g, '');
  const hasBlockedStaffPhone = blockedCores.some((core) => digitsOnly.includes(core));
  const hasAnySaudiMobile = /(?:\+?\s*966|00\s*966|0)\s*5(?:[\s\-().]*\d){8}/.test(asciiView);

  if (hasBlockedStaffPhone || hasAnySaudiMobile) {
    const saudiMobileRegex =
      /(?:(?:على|عبر|برقم|رقم|جوال|واتساب|واتس|هاتف)\s*){0,2}(?:الرقم|الجوال|الواتساب)?\s*[:：-]?\s*(?:\+?\s*966|00\s*966|0)?\s*5(?:[\s\-().]*\d){8}/gi;
    cleaned = asciiView.replace(saudiMobileRegex, ' عبر هذا الرقم الرسمي ');
  }

  const leakPattern =
    /(تم\s*تحويل|قمت\s*بتحويل|سأقوم\s*بتحويل|حولتك|سيحولك|تم\s*رفع\s*تنبيه|تم\s*إرسال\s*تنبيه|أبلغت\s*الموظف|أرجوان|أورجوان|orjwan|زميلتي|زميلي|سالم\s*الذيابي|محمد\s*أبو)/i;
  if (leakPattern.test(cleaned)) {
    const kept = cleaned
      .split(/(?<=[.!؟\n])/)
      .map((s) => s.trim())
      .filter((s) => s && !leakPattern.test(s));
    cleaned = kept.length > 0 ? kept.join(' ') : safeFallback;
  }

  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/\s+([،.,!؟])/g, '$1').trim();

  const remainingDigits = toAsciiDigits(cleaned).replace(/\D+/g, '');
  if (
    cleaned.length < 15 ||
    blockedCores.some((core) => remainingDigits.includes(core)) ||
    /(?:\+?966|00966|0)5\d{8}/.test(remainingDigits)
  ) {
    return safeFallback;
  }

  return cleaned;
}

// Build few-shot training examples from existing CRM WhatsApp conversations (cached 15 min)
async function loadHistoricalTrainingExamples(client: ReturnType<typeof adminClient>): Promise<string> {
  if (trainingCache.text && Date.now() - trainingCache.loadedAt < TRAINING_CACHE_TTL_MS) {
    return trainingCache.text;
  }
  try {
    const { data: rows } = await client
      .from('crm_activities')
      .select('lead_id, created_at, created_by_name, notes')
      .eq('activity_type', 'WHATSAPP')
      .order('created_at', { ascending: false })
      .limit(120);

    const byLead: Record<string, Array<{ created_at: string; created_by_name: string | null; notes: string | null }>> = {};
    for (const r of rows || []) {
      if (!r.lead_id || !r.notes) continue;
      if (!byLead[r.lead_id]) byLead[r.lead_id] = [];
      byLead[r.lead_id].push(r);
    }

    const pairs: string[] = [];
    for (const leadId of Object.keys(byLead)) {
      const msgs = byLead[leadId].slice().reverse();
      for (let i = 1; i < msgs.length; i++) {
        const prev = msgs[i - 1];
        const curr = msgs[i];
        const prevIsCustomer = (prev.created_by_name || '') === 'هاتف · ربط تلقائي';
        const currIsStaffOrApprovedAi =
          isHumanEmployeeActivity(curr) || (curr.created_by_name || '') === 'رد آلي · هاتف AI';
        if (!prevIsCustomer || !currIsStaffOrApprovedAi) continue;

        const q = (prev.notes || '').replace(/نوع الرسالة:.*$/i, '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const a = sanitizeCustomerReply((curr.notes || '').replace(/\s+/g, ' ').trim()).slice(0, 220);
        if (q.length >= 6 && a.length >= 18) {
          pairs.push(`- عميل: "${q}" => رد كحل: "${a}"`);
          if (pairs.length >= 8) break;
        }
      }
      if (pairs.length >= 8) break;
    }

    const formatted = pairs.length > 0 ? pairs.join('\n') : '';
    trainingCache = { loadedAt: Date.now(), text: formatted };
    return formatted;
  } catch (err) {
    console.error('hatifAiResponder training examples error:', err);
    return trainingCache.text || '';
  }
}

export async function runHatifAiResponder(params: {
  leadId: string;
  leadName: string;
  notes: string;
  phone?: string;
  kind?: string;
}) {
  if (params.kind !== 'WHATSAPP') return { skipped: 'not_whatsapp' };

  // 0. In-memory per-lead concurrency lock (prevents duplicate parallel replies)
  const existingLock = inFlightLeads.get(params.leadId);
  if (existingLock && Date.now() - existingLock < 30000) {
    return { status: 'active', action: 'ignore', reason: 'duplicate_inflight_locked' };
  }
  inFlightLeads.set(params.leadId, Date.now());

  try {
    // 1. Strict Operating Schedule Gate (Asia/Riyadh)
    const schedule = getRiyadhScheduleState();
    if (!schedule.active || !schedule.shift) {
      return {
        status: 'deactivated',
        action: 'ignore',
        reason: `outside_operating_hours_${schedule.weekday}_${schedule.hour}`,
      };
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) return { skipped: 'missing_gemini_key' };

    const model = (process.env.HATIF_AI_MODEL || 'gemini-flash-lite-latest').trim();
    const client = adminClient();
    const onDuty = schedule.shift;

    // 1b. 4-Hour Silence Gate: stay silent for 4 hours after ANY human employee reply OR escalation
    const fourHoursAgo = new Date(Date.now() - FOUR_HOURS_MS).toISOString();
    const { data: recentActs } = await client
      .from('crm_activities')
      .select('id, created_at, activity_type, created_by_name, title, notes')
      .eq('lead_id', params.leadId)
      .gte('created_at', fourHoursAgo)
      .order('created_at', { ascending: false })
      .limit(20);

    const hasEmployeeOrEscalationIn4h = (recentActs || []).some((a) => {
      if (isHumanEmployeeActivity(a)) return true;
      const actor = a.created_by_name || '';
      const title = a.title || '';
      if (actor === 'توجيه ذكي · هاتف AI') return true;
      if (/تحويل إلى|تحويل مقترح/i.test(title)) return true;
      return false;
    });

    if (hasEmployeeOrEscalationIn4h) {
      return {
        status: 'active',
        action: 'ignore',
        reason: 'employee_replied_or_escalated_4h_silence',
      };
    }

    // 1c. Early burst-duplication check (already replied in last 90 seconds)
    const ninetySecAgoMs = Date.now() - DEDUP_RECENT_AI_MS;
    const recentAiReply = (recentActs || []).find(
      (a) =>
        (a.created_by_name === 'رد آلي · هاتف AI' || a.created_by_name === 'رد آلي · هاتف') &&
        Date.parse(a.created_at) >= ninetySecAgoMs
    );
    if (recentAiReply) {
      return {
        status: 'active',
        action: 'ignore',
        reason: 'duplicate_recent_ai_reply_90s',
      };
    }

    // 2. Load last 8 conversation turns for context
    const { data: history } = await client
      .from('crm_activities')
      .select('created_at, activity_type, created_by_name, notes')
      .eq('lead_id', params.leadId)
      .in('activity_type', ['WHATSAPP', 'CALL'])
      .order('created_at', { ascending: false })
      .limit(8);

    const conversationContext = (history || [])
      .reverse()
      .map((h) => {
        const speaker =
          (h.created_by_name || '').includes('رد آلي') || isHumanEmployeeActivity(h)
            ? 'المكتب (كحل)'
            : 'العميل';
        return `${speaker}: ${(h.notes || '').replace(/\s+/g, ' ').slice(0, 240)}`;
      })
      .join('\n');

    // 3. Load live available properties + historical CRM training examples in parallel
    const [{ data: props, error: propsErr }, trainingExamples] = await Promise.all([
      client.from('properties').select('*').limit(60),
      loadHistoricalTrainingExamples(client),
    ]);

    if (propsErr) {
      console.error('hatifAiResponder properties query failed:', propsErr.code, propsErr.message);
    }

    const availableProps = (props || [])
      .filter((p) => !/(مباع|مؤجر|محجوز|sold|rented|archived)/i.test(String(p.status || '')))
      .map((p, i) => {
        const sheet =
          p.spreadsheet_details && typeof p.spreadsheet_details === 'object'
            ? (p.spreadsheet_details as { rooms?: number | string | null; price_text?: string | null })
            : null;
        const rooms = p.rooms ?? p.rooms_count ?? sheet?.rooms ?? 'غير محدد';
        const rawPrice =
          p.price ?? (sheet?.price_text ? Number(String(sheet.price_text).replace(/[^\d.]/g, '')) : 0);
        const numPrice = Number(rawPrice || 0);
        const price = numPrice > 0 ? `${numPrice.toLocaleString()} ر.س` : sheet?.price_text || 'غير محدد';
        const purposes = Array.isArray(p.map_purposes)
          ? p.map_purposes.map((x: string) => String(x).toUpperCase())
          : [];
        const kind = String(p.property_kind || p.property_type || '').toUpperCase();
        let purposeLabel = 'غير محدد';
        if (purposes.includes('SALE') && purposes.includes('RENT')) purposeLabel = 'بيع وإيجار';
        else if (purposes.includes('SALE')) purposeLabel = 'بيع';
        else if (purposes.includes('RENT')) purposeLabel = 'إيجار';
        else if (kind === 'LAND') purposeLabel = 'بيع';
        else if (p.price_period) purposeLabel = String(p.price_period);
        else if (numPrice > 0) purposeLabel = numPrice < 300000 ? 'إيجار' : 'بيع';

        const loc = p.district ? `${p.district} - ${p.city || 'جدة'}` : p.city || 'غير محدد';
        return `${i + 1}. ${p.property_name || 'عقار'} | الغرض: ${purposeLabel} | النوع: ${kind || 'غير محدد'} | الموقع: ${loc} | الغرف: ${rooms} | السعر: ${price}`;
      })
      .join('\n');

    const systemPrompt = [
      'You are an AI Customer Service & Lead Routing Assistant for Kohl Real Estate (كحل العقارية) in Jeddah, Saudi Arabia.',
      'Reply to the customer in polite, concise Saudi Arabic (max 4-6 lines).',
      `Current shift status: ACTIVE (Asia/Riyadh ${schedule.weekday} ${String(schedule.hour).padStart(2, '0')}:00).`,
      `On-duty employee right now: ${onDuty.name} (${onDuty.phone}).`,
      '',
      'STRICT PROPERTY RULES:',
      '1. Follow the exact (الغرض: بيع / إيجار) field. Never suggest RENT or unspecified properties to a buyer, and never suggest SALE properties to a renter. Never invent prices or districts.',
      '2. Suggest at most 3 matching properties from the list below. If none match, ask for district, budget, and rooms.',
      '',
      'STRICT PRIVACY & SILENT ESCALATION RULES (CRITICAL - NEVER VIOLATE):',
      '1. NEVER include, write, or share ANY personal/private mobile phone number in customer_reply (especially Mohammed, Salim, Orjwan, or any employee/owner number).',
      '2. NEVER announce, mention, or hint to the customer in customer_reply that you escalated, transferred, forwarded their chat, or sent a notification/alert to any employee.',
      '3. NEVER mention employee names (such as أرجوان / Orjwan, محمد / Mohammed, سالم / Salim) or phrases like "تم تحويلك", "حولتك لزميلتي", "سيحولك النظام" in customer_reply. Always speak strictly as "كحل العقارية".',
      '4. When action = "escalate_and_reply", put the internal alert details ONLY in employee_reminder (sent privately to the staff member behind the scenes), and keep customer_reply natural and polite without mentioning any handover or alert.',
      '',
      'SENDER ROLE & CONTEXT RULES:',
      '1. If the sender is a property OWNER or BROKER offering their own property for rent/sale/brokerage, NEVER suggest Kohl Real Estate listings to them. Welcome them politely, acknowledge their offer, and escalate ONCE (action = "escalate_and_reply").',
      '2. If the sender is an existing tenant asking about maintenance, repairs, contracts, or payments, NEVER suggest listings. Escalate ONCE (action = "escalate_and_reply").',
      '',
      'WHEN TO STAY SILENT (action = "ignore", customer_reply = "", employee_reminder = ""):',
      '1. Bare greetings, acknowledgments, or courtesies with NO clear request (e.g., "وعليكم السلام", "تمام", "أبشر", "شكراً", "يعطيك العافية", "ايوه", "أمرنا كيف أقدر أساعدك").',
      '2. Short ambiguous fragments that look like a reply to a human staff member (e.g., "شقة 201", "للإيجار", "غرفتين") when there is no clear new property search request.',
      '',
      'WHEN TO ESCALATE (action = "escalate_and_reply"):',
      '1. Customer explicitly asks to speak to a human, consultant, or specific employee.',
      '2. Customer wants to book a viewing, negotiate price, close a deal, list their own property, or has a maintenance/contract/urgent request (or sent media/voice without clear text).',
      '3. Customer expresses frustration or requests a callback.',
      'Otherwise, if the customer has a clear property search request or general question about Kohl Real Estate, use action = "reply_only" (and leave employee_reminder as empty string "").',
      '',
      'OUTPUT FORMAT (VALID JSON ONLY):',
          'APPOINTMENT / SITE-VISIT DETECTION RULES (TRIGGER ONLY WHEN CUSTOMER REQUESTS OR HINTS):',
    '- Set appointment_request.detected = true ONLY if the customer explicitly requests or hints at a meeting (virtual/online or in-office) or a property site visit/viewing.',
    '- NEVER set detected = true for routine price inquiries or greetings.',
    '- type: "VIRTUAL" (online/Zoom/remote), "OFFICE" (office/in-person negotiation), "SITE_VISIT" (viewing/inspecting property), or "UNSPECIFIED" (hinted at meeting/seeing without specifying type).',
    '- client_tier: "A" (investors/owners/virtual qualification), "B" (high-value/negotiation/office), "C" (qualified buyer/tenant requesting site visit).',
    '- NEVER promise a specific day or time in customer_reply; the scheduling engine handles owner approval first.',
    '',
    '{"status":"active","action":"ignore|reply_only|escalate_and_reply","assigned_employee":{"name":"Orjwan|Mohammed|null","phone":null},"customer_reply":"...","employee_reminder":"...","appointment_request":{"detected":false,"type":"VIRTUAL|OFFICE|SITE_VISIT|UNSPECIFIED","client_tier":"A|B|C","summary_ar":"","property_hint":""}}',
      '',
      trainingExamples
        ? `EXISTING KOHL CRM TRAINING EXAMPLES (mirror this Saudi Arabic tone & accuracy; never copy old prices if different from Available properties below):\n${trainingExamples}\n`
        : '',
      'Available properties:',
      availableProps || 'لا توجد عقارات متاحة حالياً.',
    ]
      .filter(Boolean)
      .join('\n');

    const userPrompt = [
      `Customer Name: ${params.leadName}`,
      `Customer Phone: ${params.phone || 'غير معروف'}`,
      '',
      'Recent conversation:',
      conversationContext || 'لا يوجد سجل سابق.',
      '',
      `Latest customer message: ${params.notes}`,
    ].join('\n');

    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!resp.ok) {
      console.error('hatifAiResponder Gemini error:', resp.status, await resp.text().catch(() => ''));
      return { error: `gemini_${resp.status}` };
    }

    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!rawText) return { skipped: 'empty_ai_reply' };

    let decision: AiRoutingDecision;
    try {
      decision = JSON.parse(rawText);
    } catch {
      console.error('hatifAiResponder invalid JSON:', rawText.slice(0, 200));
      return { error: 'invalid_ai_json' };
    }

    if (decision.action === 'ignore' || !decision.customer_reply?.trim()) {
      return { status: decision.status || 'active', action: 'ignore' };
    }

    // Sanitize BEFORE sending (fixes pre-existing order bug)
    const replyText = sanitizeCustomerReply(decision.customer_reply);
    if (!replyText) {
      return { status: decision.status || 'active', action: 'ignore' };
    }
    decision.customer_reply = replyText;

    const shouldEscalate = decision.action === 'escalate_and_reply';
    const reminderText = (decision.employee_reminder || '').trim();

    // Layer-2 Final Pre-Send Guard (re-checks DB right before sending to prevent race duplicates or human interruption)
    const fifteenMinAgo = new Date(Date.now() - DEDUP_SAME_TEXT_MS).toISOString();
    const { data: preSendActs } = await client
      .from('crm_activities')
      .select('created_at, created_by_name, title, notes')
      .eq('lead_id', params.leadId)
      .gte('created_at', fifteenMinAgo)
      .order('created_at', { ascending: false })
      .limit(10);

    const normReply = normalizeText(replyText);
    const nowMs = Date.now();
    for (const a of preSendActs || []) {
      const actTime = Date.parse(a.created_at);
      if (isHumanEmployeeActivity(a)) {
        return { status: 'active', action: 'ignore', reason: 'pre_send_aborted_employee_replied' };
      }
      if (a.created_by_name === 'رد آلي · هاتف AI' || a.created_by_name === 'رد آلي · هاتف') {
        if (nowMs - actTime < DEDUP_RECENT_AI_MS) {
          return { status: 'active', action: 'ignore', reason: 'pre_send_aborted_duplicate_90s' };
        }
        if (normalizeText(a.notes) === normReply) {
          return { status: 'active', action: 'ignore', reason: 'pre_send_aborted_identical_text' };
        }
      }
    }

    const canSendLiveCheck =
      (process.env.HATIF_AUTO_REPLY_ENABLED === 'true' || isWhitelistedTestNumber(params.phone)) &&
      Boolean(params.phone);

    if (isAppointmentFlowEnabled()) {
      const aiAppt = decision.appointment_request;
      const fallbackAppt = detectAppointmentIntentFromText(params.notes);
      const apptDetected = Boolean(aiAppt?.detected) || (aiAppt?.detected !== false && fallbackAppt.detected);
      if (apptDetected) {
        const rawType = aiAppt?.type && aiAppt.type !== 'UNSPECIFIED' ? aiAppt.type : fallbackAppt.type;
        const validType: AppointmentType | 'UNSPECIFIED' =
          rawType === 'VIRTUAL' || rawType === 'OFFICE' || rawType === 'SITE_VISIT' ? rawType : 'UNSPECIFIED';
        const validTier: ClientTier =
          aiAppt?.client_tier === 'A' || aiAppt?.client_tier === 'B' || aiAppt?.client_tier === 'C'
            ? aiAppt.client_tier
            : fallbackAppt.client_tier;

        const initRes = await initiateAppointmentRequest({
          client,
          leadId: params.leadId,
          leadName: params.leadName,
          phone: params.phone,
          notes: params.notes,
          canSendLive: canSendLiveCheck,
          intent: {
            detected: true,
            type: validType,
            client_tier: validTier,
            summary_ar: (aiAppt?.summary_ar || fallbackAppt.summary_ar || params.notes).slice(0, 220),
            property_hint: (aiAppt?.property_hint || '').slice(0, 150),
          },
        });
        if (initRes.handled) {
          return initRes;
        }
      }
    }

    if (shouldEscalate) {
      const leadPatch: Record<string, unknown> = { assigned_agent_name: onDuty.crmName };
      if (onDuty.employeeId) leadPatch.assigned_agent_id = onDuty.employeeId;
      await client.from('crm_leads').update(leadPatch).eq('id', params.leadId);
    }

    const canSendLive =
      (process.env.HATIF_AUTO_REPLY_ENABLED === 'true' || isWhitelistedTestNumber(params.phone)) &&
      Boolean(params.phone);

    if (canSendLive && params.phone) {
      await sendHatifWhatsAppText({
        toNumber: params.phone,
        text: replyText,
        openConversation: false,
      });
      await client.from('crm_activities').insert({
        lead_id: params.leadId,
        lead_or_client_name: params.leadName,
        activity_type: 'WHATSAPP',
        title: shouldEscalate ? `رد آلي + تحويل إلى ${onDuty.name}` : 'رد آلي ذكي عبر هاتف AI',
        notes: replyText,
        due_date: new Date().toISOString().slice(0, 10),
        status: 'COMPLETED',
        created_by_name: 'رد آلي · هاتف AI',
      });

      if (shouldEscalate && reminderText) {
        const cleanDetail = `${params.leadName} (${params.phone || 'بدون رقم'}) — ${reminderText}`.replace(/\s+/g, ' ').trim();
        await sendHatifWhatsAppTemplate({
          toNumber: onDuty.phone,
          templateName: 'call_details_followup',
          language: 'ar',
          bodyValues: [`مساعد كحل الذكي (${onDuty.name})`, cleanDetail],
          openConversation: false,
        }).catch(async (tplErr) => {
          console.warn('hatifAiResponder template alert fallback to text:', tplErr?.message || tplErr);
          return sendHatifWhatsAppText({
            toNumber: onDuty.phone,
            text: `🔔 تنبيه متابعة عميل (${onDuty.name})\n${reminderText}`,
            openConversation: false,
          });
        }).catch((err) => console.error('hatifAiResponder employee alert error:', err));

        await client.from('crm_activities').insert({
          lead_id: params.leadId,
          lead_or_client_name: params.leadName,
          activity_type: 'NOTE',
          title: `تنبيه تحويل للمستشار: ${onDuty.crmName}`,
          notes: reminderText,
          due_date: new Date().toISOString().slice(0, 10),
          status: 'PENDING',
          created_by_name: 'توجيه ذكي · هاتف AI',
        });
      }
      return { sent: true, mode: 'live', action: decision.action, assigned: shouldEscalate ? onDuty.name : null };
    }

    await client.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName,
      activity_type: 'NOTE',
      title: shouldEscalate
        ? `مسودة رد + تحويل مقترح إلى ${onDuty.name} (لم يُرسل)`
        : 'مسودة رد ذكي · هاتف AI (لم يُرسل)',
      notes: shouldEscalate && reminderText ? `${replyText}\n\n---\nتنبيه الموظف المقترح:\n${reminderText}` : replyText,
      due_date: new Date().toISOString().slice(0, 10),
      status: 'PENDING',
      created_by_name: 'مساعد هاتف AI (مسودة)',
    });
    return { sent: false, mode: 'draft', action: decision.action, assigned: shouldEscalate ? onDuty.name : null };
  } finally {
    inFlightLeads.delete(params.leadId);
  }
}
