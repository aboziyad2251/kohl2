export type ContactRole = 'BUYER'|'TENANT'|'INVESTOR'|'OWNER_LANDLORD'|'BROKER'|'EXISTING_TENANT_SUPPORT'|'NOISE_OR_GREETING';
export type SensingStatus = 'AI_SENSED_PENDING'|'AUTO_CONFIRMED'|'CONFIRMED'|'IN_PROGRESS'|'MATCHED'|'WON'|'CLOSED'|'ROUTED_TO_SUPPLY'|'DISMISSED_NOISE';
export type UrgencyTier = 'HOT'|'WARM'|'COLD';
export type SourceChannel = 'WHATSAPP'|'HATIF_CALL'|'VOICE_AI'|'MANUAL'|'MIXED';
export interface EvidenceQuote { ts: string; channel: string; quote: string; }
export interface PolicyFlag { code: string; label_ar: string; severity: 'warning'|'info'; }
export interface SensedAiOutput {
  contact_role: ContactRole; ambiguity_flag: boolean; intent_confidence: number; urgency_tier: UrgencyTier;
  order_type?: 'شراء'|'إيجار'|'استثمار'|null; category?: 'سكني'|'تجاري'|'أرض'|null;
  property_type?: string|null; city?: string|null; desired_districts?: string[];
  rooms_min?: number|null; budget_min?: number|null; budget_max?: number|null;
  payment_preference?: 'CASH'|'MORTGAGE'|'ANNUAL'|'SEMI_ANNUAL'|'MONTHLY'|'UNKNOWN'|null;
  ai_summary_ar?: string|null; recommended_next_action_ar?: string|null; draft_whatsapp_reply_ar?: string|null;
  offered_purpose?: 'بيع'|'إيجار'|'إدارة أملاك'|null; offered_property_type?: string|null;
  offered_city?: string|null; offered_district?: string|null; asking_price?: number|null;
  owner_summary_ar?: string|null; draft_owner_whatsapp_ar?: string|null;
  evidence_quotes?: EvidenceQuote[];
}
export const AUTO_CONFIRM_INTENT = Number(process.env.ORDER_AUTO_CONFIRM_INTENT || 85);
export const AUTO_CONFIRM_COMPLETENESS = Number(process.env.ORDER_AUTO_CONFIRM_COMPLETENESS || 55);
export const COLD_ARCHIVE_DAYS = Number(process.env.ORDER_COLD_ARCHIVE_DAYS || 30);
export const ORJWAN_AGENT = { id: '78179426-a303-4aea-9563-640606b51cb2', name: 'أرجوان إبراهيم سخاخني' };
export const MOHAMMED_AGENT = { id: null as string | null, name: 'محمد أبو طرقة' };
export function computeCompleteness(ai: SensedAiOutput) {
  const missing: string[] = [];
  let score = 0; let anchors = 0;
  const hasProp = Boolean(ai.property_type && ai.property_type.trim() && ai.property_type !== 'غير محدد');
  const hasCity = Boolean(ai.city && ai.city.trim());
  const hasDist = Array.isArray(ai.desired_districts) && ai.desired_districts.filter(Boolean).length > 0;
  const hasBudget = Number(ai.budget_max || 0) > 0 || Number(ai.budget_min || 0) > 0;
  if (ai.order_type) score += 20; else missing.push('order_type');
  if (hasProp) { score += 20; anchors++; } else missing.push('property_type');
  if (hasCity) score += 10; else missing.push('city');
  if (hasDist) score += 10; else missing.push('district');
  if (hasCity || hasDist) anchors++;
  if (hasBudget) { score += 25; anchors++; } else missing.push('budget');
  if (Number(ai.rooms_min || 0) > 0 || (ai.payment_preference && ai.payment_preference !== 'UNKNOWN')) score += 15;
  return { score, missing, anchors };
}
export function evaluateBalancedAutoConfirm(ai: SensedAiOutput, customerChars: number) {
  const comp = computeCompleteness(ai);
  const isDemand = ['BUYER', 'TENANT', 'INVESTOR'].includes(ai.contact_role);
  const pass = isDemand && Number(ai.intent_confidence || 0) >= AUTO_CONFIRM_INTENT && comp.score >= AUTO_CONFIRM_COMPLETENESS
    && Boolean(ai.order_type) && comp.anchors >= 2 && !ai.ambiguity_flag && customerChars >= 15;
  return { autoConfirm: pass, isDemand, ...comp };
}
export function resolveKsaShiftAdvisor(isoDate?: string | null) {
  const d = isoDate ? new Date(isoDate) : new Date();
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', hour: 'numeric', hour12: false }).format(d));
  return h >= 17 && h <= 22 ? MOHAMMED_AGENT : ORJWAN_AGENT;
}
