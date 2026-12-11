import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  COLD_ARCHIVE_DAYS, evaluateBalancedAutoConfirm, resolveKsaShiftAdvisor,
  type PolicyFlag, type SensedAiOutput, type SensingStatus, type SourceChannel,
} from './types';

function serviceDb(): SupabaseClient {
  const url = process.env.SUPABASE_SERVER_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) throw new Error('Supabase server env vars missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-flash-latest'];
const SYSTEM_PROMPT = `أنت محلل عقاري سعودي لشركة كحل العقارية (جدة، الطائف، رابغ). صنّف سجل المكالمات وواتساب وأعد JSON فقط.
الأدوار (contact_role): BUYER|TENANT|INVESTOR|OWNER_LANDLORD|BROKER|EXISTING_TENANT_SUPPORT|NOISE_OR_GREETING.
للمشتري/المستأجر/المستثمر استخرج: order_type(شراء|إيجار|استثمار)، category(سكني|تجاري|أرض)، property_type، city، desired_districts[]، rooms_min، budget_min، budget_max، payment_preference(CASH|MORTGAGE|ANNUAL|SEMI_ANNUAL|MONTHLY|UNKNOWN)، urgency_tier(HOT|WARM|COLD)، intent_confidence(0-100)، ambiguity_flag(boolean)، ai_summary_ar، recommended_next_action_ar، draft_whatsapp_reply_ar(اسأل النواقص فقط دون إرسال)، evidence_quotes[{ts,channel,quote}].
للمالك (OWNER_LANDLORD) استخرج: offered_purpose(بيع|إيجار|إدارة أملاك)، offered_property_type، offered_city، offered_district، asking_price، owner_summary_ar، draft_owner_whatsapp_ar(اطلب الصك الإلكتروني وموافقة فال والصور)، evidence_quotes[].`;
async function callGemini(payload: unknown): Promise<SensedAiOutput> {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) throw new Error('GEMINI_API_KEY missing');
  let lastErr = 'No Gemini models succeeded';
  for (const model of MODELS) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(40000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.15 },
      }),
    });
    if (res.ok) {
      const j = await res.json();
      const raw = (j?.candidates?.[0]?.content?.parts?.[0]?.text || '{}').replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
      const parsed = JSON.parse(raw);
      const obj = Array.isArray(parsed) ? (parsed[0] || {}) : (parsed && typeof parsed === 'object' ? parsed : {});
      const role = String(obj.contact_role || obj.role || '').toUpperCase().trim();
      const valid = ['BUYER','TENANT','INVESTOR','OWNER_LANDLORD','BROKER','EXISTING_TENANT_SUPPORT','NOISE_OR_GREETING'];
      if (valid.includes(role)) {
        obj.contact_role = role;
        obj.intent_confidence = Math.max(0, Math.min(100, Number(obj.intent_confidence ?? (role === 'NOISE_OR_GREETING' ? 0 : 80))));
        obj.ambiguity_flag = Boolean(obj.ambiguity_flag);
        return obj as SensedAiOutput;
      }
      lastErr = `Invalid role "${role}" from ${model}`;
      continue;
    }
    lastErr = `Gemini ${res.status} (${model})`;
    if (![404, 429, 500, 502, 503, 504].includes(res.status)) break;
  }
  throw new Error(lastErr);
}
const AI_ACTOR_RE = /(رد آلي|مسودة|توجيه ذكي|محرك المطابقة|تذكير متابعة)/;
export interface UnifiedLeadRow {
  canonical_phone: string; primary_lead_id: string | null; all_lead_ids: string[] | null;
  customer_name: string | null; lead_types: string | null; budget_min: number | null; budget_max: number | null;
  preferred_property_types: string | null; preferred_cities: string | null; preferred_districts: string | null;
  last_interaction_at: string | null; whatsapp_window_status: string | null; unified_dialogue_transcript: string | null;
}
export async function senseLeadThread(db: SupabaseClient, lead: UnifiedLeadRow) {
  const ids = (lead.all_lead_ids || []).filter(Boolean);
  const { data: acts } = ids.length
    ? await db.from('crm_activities').select('activity_type,title,notes,created_by_name,created_at')
        .in('lead_id', ids).order('created_at', { ascending: false }).limit(20)
    : { data: [] };
  const rows = (acts || []) as Array<{ activity_type: string; title: string; notes: string; created_by_name: string; created_at: string }>;
  const customerRows = rows.filter((a) => !AI_ACTOR_RE.test(a.created_by_name || '') && ['WHATSAPP', 'CALL'].includes((a.activity_type || '').toUpperCase()));
  const customerChars = customerRows.reduce((n, a) => n + (a.notes || '').replace(/نوع الرسالة:.*|مدة المكالمة:.*/g, '').trim().length, 0);
  const kinds = new Set(customerRows.map((a) => (a.activity_type || '').toUpperCase()));
  const hasVoice = rows.some((a) => /المساعد الصوتي|Voice AI/i.test(a.created_by_name || ''));
  const sourceChannel: SourceChannel = hasVoice ? 'VOICE_AI' : kinds.size > 1 ? 'MIXED' : kinds.has('CALL') ? 'HATIF_CALL' : 'WHATSAPP';
  const thread = rows.map((a) => `[${a.created_at?.slice(0, 16)}|${a.activity_type}|${AI_ACTOR_RE.test(a.created_by_name || '') ? 'AI' : 'CUSTOMER'}]: ${a.title || ''} ${(a.notes || '').slice(0, 350)}`).join('\n');
  const ai = await callGemini({ phone: lead.canonical_phone, name: lead.customer_name, crm_hints: { intent: lead.lead_types, budget_max: lead.budget_max, type: lead.preferred_property_types, district: lead.preferred_districts }, thread: (thread || lead.unified_dialogue_transcript || '').slice(0, 3500) });
  const gate = evaluateBalancedAutoConfirm(ai, customerChars);
  const monthly = ai.payment_preference === 'MONTHLY' || /إيجار\s*شهري|ايجار\s*شهري/i.test(`${ai.ai_summary_ar || ''} ${thread}`);
  const policyFlags: PolicyFlag[] = monthly ? [{ code: 'MONTHLY_RENT_REQUEST', label_ar: 'تنبيه: يطلب إيجار شهري', severity: 'warning' }] : [];
  return { ai, gate, customerChars, sourceChannel, policyFlags };
}
const VALID_TYPES = new Set(['شراء', 'إيجار', 'استثمار']);
const VALID_CATS = new Set(['سكني', 'تجاري', 'أرض']);
async function persistSensedLead(db: SupabaseClient, lead: UnifiedLeadRow, s: Awaited<ReturnType<typeof senseLeadThread>>) {
  const { ai, gate, sourceChannel, policyFlags } = s;
  let linkedOrderId: string | null = null;
  let sensingStatus: SensingStatus = gate.isDemand ? (gate.autoConfirm ? 'AUTO_CONFIRMED' : 'AI_SENSED_PENDING') : ai.contact_role === 'OWNER_LANDLORD' ? 'AI_SENSED_PENDING' : 'DISMISSED_NOISE';
  if (gate.isDemand) {
    const orderType = VALID_TYPES.has(ai.order_type || '') ? (ai.order_type as 'شراء'|'إيجار'|'استثمار') : (ai.contact_role === 'TENANT' ? 'إيجار' : ai.contact_role === 'INVESTOR' ? 'استثمار' : 'شراء');
    const category = VALID_CATS.has(ai.category || '') ? (ai.category as 'سكني'|'تجاري'|'أرض') : 'سكني';
    const { data: existing } = await db.from('customer_orders').select('*').eq('canonical_phone', lead.canonical_phone).eq('order_type', orderType).not('status', 'in', '("completed","cancelled","منجز","ملغي")').maybeSingle();
    const advisor = gate.autoConfirm ? resolveKsaShiftAdvisor(lead.last_interaction_at) : { id: null, name: null };
    const districts = (ai.desired_districts || []).filter(Boolean);
    const patch: Record<string, unknown> = {
      customer_name: lead.customer_name || `عميل ${lead.canonical_phone.slice(-4)}`, category,
      building_type: ai.property_type || 'غير محدد', desired_area: districts.join('، ') || ai.city || 'غير محدد',
      city: ai.city || null, desired_districts: districts, rooms_min: ai.rooms_min || null,
      budget_min: Number(ai.budget_min || 0), budget_max: Number(ai.budget_max || 0),
      payment_preference: ai.payment_preference || 'UNKNOWN', policy_flags: policyFlags,
      urgency_tier: ai.urgency_tier || 'WARM', intent_confidence: Math.round(ai.intent_confidence || 0),
      completeness_score: gate.score, missing_fields: gate.missing, ai_summary_ar: ai.ai_summary_ar || null,
      evidence_quotes: ai.evidence_quotes || [], recommended_next_action_ar: ai.recommended_next_action_ar || null,
      draft_whatsapp_reply_ar: ai.draft_whatsapp_reply_ar || null, source_channel: sourceChannel,
      last_sensed_activity_at: lead.last_interaction_at || new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    if (existing) {
      const locked = new Set<string>(existing.human_locked_fields || []);
      for (const k of Object.keys(patch)) if (locked.has(k)) delete patch[k];
      patch.changelog = [...(existing.changelog || []), { at: new Date().toISOString(), event: 'AI_ENRICHED', confidence: ai.intent_confidence }].slice(-20);
      await db.from('customer_orders').update(patch).eq('id', existing.id);
      linkedOrderId = existing.id; sensingStatus = existing.sensing_status as SensingStatus;
    } else {
      const code = `ORD-AI-${lead.canonical_phone.slice(-9)}-${orderType === 'إيجار' ? 'R' : orderType === 'استثمار' ? 'I' : 'B'}-${Date.now().toString(36).slice(-4)}`;
      const { data: ins, error } = await db.from('customer_orders').insert({
        ...patch, order_number: code, customer_phone: lead.canonical_phone, canonical_phone: lead.canonical_phone,
        crm_lead_id: lead.primary_lead_id, order_type: orderType, status: 'new', sensing_status: sensingStatus,
        assigned_agent_id: advisor.id, assigned_agent_name: advisor.name, last_action_at: lead.last_interaction_at || new Date().toISOString(),
        changelog: [{ at: new Date().toISOString(), event: gate.autoConfirm ? 'AUTO_CONFIRMED_AI' : 'AI_SENSED_PENDING' }],
      }).select('id').single();
      if (error) throw error;
      linkedOrderId = ins.id;
      if (gate.autoConfirm && lead.primary_lead_id) {
        await db.from('crm_leads').update({ lead_type: ai.contact_role, ...(ai.city ? { preferred_city: ai.city } : {}), ...(districts[0] ? { preferred_district: districts[0] } : {}), ...(Number(ai.budget_max) > 0 ? { budget_max: Number(ai.budget_max) } : {}) }).eq('id', lead.primary_lead_id).eq('lead_type', 'UNSPECIFIED');
      }
    }
  }
  await db.from('customer_order_signals').upsert({
    canonical_phone: lead.canonical_phone, primary_lead_id: lead.primary_lead_id, customer_name: lead.customer_name,
    contact_role: ai.contact_role, sensing_status: sensingStatus, source_channel: sourceChannel,
    intent_confidence: Math.round(ai.intent_confidence || 0), completeness_score: gate.score,
    ambiguity_flag: Boolean(ai.ambiguity_flag), ai_payload: ai, evidence_quotes: ai.evidence_quotes || [],
    draft_whatsapp_reply_ar: ai.contact_role === 'OWNER_LANDLORD' ? (ai.draft_owner_whatsapp_ar || null) : (ai.draft_whatsapp_reply_ar || null),
    linked_order_id: linkedOrderId, last_processed_activity_at: lead.last_interaction_at || new Date().toISOString(), updated_at: new Date().toISOString(),
  }, { onConflict: 'canonical_phone' });
  return { linkedOrderId, sensingStatus };
}
export async function archiveStaleColdOrders(db = serviceDb()) {
  const cutoff = new Date(Date.now() - COLD_ARCHIVE_DAYS * 86400000).toISOString();
  const { data: stale } = await db.from('customer_orders').select('id,changelog').eq('urgency_tier', 'COLD')
    .not('sensing_status', 'in', '("WON","CLOSED","DISMISSED_NOISE")').lt('last_action_at', cutoff).limit(100);
  for (const row of stale || []) {
    await db.from('customer_orders').update({
      sensing_status: 'CLOSED', status: 'cancelled', updated_at: new Date().toISOString(),
      changelog: [...(row.changelog || []), { at: new Date().toISOString(), event: 'AUTO_ARCHIVED_30D_COLD' }].slice(-20),
    }).eq('id', row.id);
  }
  return (stale || []).length;
}
export async function runOrdersBackfill(opts: { dryRun?: boolean; limit?: number; force?: boolean; runArchiveSweep?: boolean } = {}) {
  const db = serviceDb();
  const dryRun = opts.dryRun !== false;
  const limit = Math.min(Math.max(Number(opts.limit || 20), 1), 25);
  const archivedCold = !dryRun && opts.runArchiveSweep ? await archiveStaleColdOrders(db) : 0;
  const { data: leads, error } = await db.from('v_unified_lead_intelligence').select('*').order('last_interaction_at', { ascending: false }).limit(1000);
  if (error) throw error;
  const { data: prev } = await db.from('customer_order_signals').select('canonical_phone,last_processed_activity_at');
  const seen = new Map((prev || []).map((r) => [r.canonical_phone, r.last_processed_activity_at]));
  const queue = (leads as UnifiedLeadRow[]).filter((l) => opts.force || !seen.has(l.canonical_phone) || (l.last_interaction_at && seen.get(l.canonical_phone) < l.last_interaction_at)).slice(0, limit);
  const previews: Array<Record<string, unknown>> = [];
  for (const lead of queue) {
    try {
      const sensed = await senseLeadThread(db, lead);
      const decision = sensed.gate.isDemand ? (sensed.gate.autoConfirm ? 'AUTO_CONFIRMED' : 'AI_SENSED_PENDING') : sensed.ai.contact_role === 'OWNER_LANDLORD' ? 'OWNER_SUPPLY' : 'FILTERED';
      if (!dryRun) await persistSensedLead(db, lead, sensed);
      previews.push({
      phone: lead.canonical_phone, name: lead.customer_name, role: sensed.ai.contact_role, decision,
      confidence: sensed.ai.intent_confidence, completeness: sensed.gate.score, chars: sensed.customerChars,
      purpose: sensed.ai.order_type || sensed.ai.offered_purpose || '-',
      district: (sensed.ai.desired_districts || []).join('، ') || sensed.ai.offered_district || '-',
      budget: sensed.ai.budget_max || sensed.ai.asking_price || 0,
      monthlyFlag: sensed.policyFlags.length > 0,
      shiftAdvisor: sensed.gate.autoConfirm ? resolveKsaShiftAdvisor(lead.last_interaction_at).name : '-',
      summary: (sensed.ai.ai_summary_ar || sensed.ai.owner_summary_ar || '').slice(0, 90),
      });
    } catch (err) {
      previews.push({ phone: lead.canonical_phone, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { dryRun, queued: queue.length, archivedCold, previews };
}
const liveDebounce = new Map<string, number>();
function normSaudi(raw?: string | null) {
  const d = (raw || '').replace(/\D/g, '');
  if (/^009665\d{8}$/.test(d)) return d.slice(2);
  if (/^9665\d{8}$/.test(d)) return d;
  if (/^05\d{8}$/.test(d)) return '966' + d.slice(1);
  if (/^5\d{8}$/.test(d)) return '966' + d;
  return d;
}
export async function senseSinglePhoneBackground(rawPhone?: string | null) {
  const phone = normSaudi(rawPhone);
  if (!phone) return;
  const now = Date.now();
  if ((liveDebounce.get(phone) || 0) > now - 15000) return;
  liveDebounce.set(phone, now);
  try {
    const db = serviceDb();
    const { data: lead } = await db.from('v_unified_lead_intelligence').select('*').eq('canonical_phone', phone).maybeSingle();
    if (!lead) return;
    const sensed = await senseLeadThread(db, lead as UnifiedLeadRow);
    await persistSensedLead(db, lead as UnifiedLeadRow, sensed);
  } catch (err) {
    console.error('orderSenseEngine background error:', err);
  }
}
