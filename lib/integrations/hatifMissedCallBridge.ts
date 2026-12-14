import { adminClient } from '@/lib/portal/server';
import { normalizeHatifPhone, sendHatifWhatsAppText } from '@/lib/integrations/hatif';

const VOICE_URL = 'https://voice.kohlestate-ksa.online';
const AUTHOR = 'جسر المكالمات الفائتة · هاتف';
const STAFF = ['530656998', '555500302', '549089049', '531254123', '530658988'];
const digits = (p?: string | null) => (p || '').replace(/\D+/g, '');

function isTestPhone(phone?: string | null): boolean {
  const t = digits(phone);
  return Boolean(t) && (process.env.HATIF_AI_TEST_NUMBERS || '').split(',').map(digits).filter(Boolean).some((a) => t.endsWith(a) || a.endsWith(t));
}

export function isInboundMissedHatifCall(p: Record<string, unknown>): boolean {
  if (Number(p.type) !== 1 || Number(p.status) === 1 || Number.isNaN(Number(p.status))) return false;
  if (p.pickupTime || p.userName || p.summary) return false;
  if (typeof p.callerNumber === 'string' && typeof p.contactNumber === 'string') {
    try { if (normalizeHatifPhone(p.callerNumber) !== normalizeHatifPhone(p.contactNumber)) return false; } catch { return false; }
  }
  return true;
}

export async function handleHatifMissedCallBridge(params: { leadId: string; leadName: string; phone: string; callPayload: Record<string, unknown> }) {
  if (!isInboundMissedHatifCall(params.callPayload)) return { missed: false, sent: false, reason: 'not_inbound_missed' };
  const enabled = process.env.HATIF_MISSED_CALL_WA_ENABLED === 'true';
  const isTest = isTestPhone(params.phone);
  if (!enabled && !isTest) return { missed: true, sent: false, reason: 'test_mode_only' };
  if (!isTest && STAFF.some((c) => digits(params.phone).endsWith(c))) return { missed: true, sent: false, reason: 'staff_blocked' };

  const db = adminClient();
  const cd = new Date(Date.now() - 6 * 3600_000).toISOString();
  const { data: recent } = await db.from('crm_activities').select('id').eq('lead_id', params.leadId).eq('created_by_name', AUTHOR).gte('created_at', cd).limit(1);
  if (recent?.length) return { missed: true, sent: false, reason: 'cooldown_6h' };

  const win = new Date(Date.now() - (23 * 60 + 50) * 60_000).toISOString();
  const { data: in24 } = await db.from('crm_activities').select('id').eq('lead_id', params.leadId).eq('activity_type', 'WHATSAPP').eq('created_by_name', 'هاتف · ربط تلقائي').gte('created_at', win).limit(1);
  if (!in24?.length) return { missed: true, sent: false, reason: 'outside_24h_zero_cost' };

  const text = `حياك الله في كحل العقارية 👋\nلاحظنا اتصالك قبل قليل ولم نتمكن من الرد في حينه، ونعتذر منك.\nتقدر تكتب لنا طلبك هنا على واتساب مباشرة، أو تتحدث فوراً مع مستشار كحل الصوتي:\n${VOICE_URL}`;
  await sendHatifWhatsAppText({ toNumber: digits(params.phone), text, openConversation: false });
  await db.from('crm_activities').insert({
    lead_id: params.leadId, lead_or_client_name: params.leadName || params.phone,
    activity_type: 'NOTE', title: 'متابعة تلقائية لمكالمة فائتة (داخل 24 ساعة · 0 ريال)',
    notes: text, due_date: new Date().toISOString().slice(0, 10), status: 'COMPLETED', created_by_name: AUTHOR,
  });
  return { missed: true, sent: true, mode: isTest && !enabled ? 'test_whitelist' : 'live_in_24h' };
}
