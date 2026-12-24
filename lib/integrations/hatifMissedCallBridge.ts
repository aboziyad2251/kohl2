import { adminClient } from '@/lib/portal/server';
import {
  normalizeHatifPhone,
  sendHatifWhatsAppTemplate,
  sendHatifWhatsAppText,
} from '@/lib/integrations/hatif';

const VOICE_URL = 'https://voice.kohlestate-ksa.online';
const AUTHOR = 'جسر المكالمات الفائتة · هاتف';
const STAFF = ['530656998', '555500302', '549089049', '531254123', '530658988'];
const digits = (p?: string | null) => (p || '').replace(/\D+/g, '');

function isTestPhone(phone?: string | null): boolean {
  const t = digits(phone);
  return (
    Boolean(t) &&
    (process.env.HATIF_AI_TEST_NUMBERS || '')
      .split(',')
      .map(digits)
      .filter(Boolean)
      .some((a) => t.endsWith(a) || a.endsWith(t))
  );
}

export function isInboundMissedHatifCall(p: Record<string, unknown>): boolean {
  if (Number(p.type) !== 1 || Number(p.status) === 1 || Number.isNaN(Number(p.status))) return false;
  if (p.pickupTime || p.userName || p.summary) return false;
  if (typeof p.callerNumber === 'string' && typeof p.contactNumber === 'string') {
    try {
      if (normalizeHatifPhone(p.callerNumber) !== normalizeHatifPhone(p.contactNumber)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function handleHatifMissedCallBridge(params: {
  leadId: string;
  leadName: string;
  phone: string;
  callPayload: Record<string, unknown>;
}) {
  if (!isInboundMissedHatifCall(params.callPayload)) {
    return { missed: false, sent: false, reason: 'not_inbound_missed' };
  }
  const enabled = process.env.HATIF_MISSED_CALL_WA_ENABLED === 'true';
  const isTest = isTestPhone(params.phone);
  if (!enabled && !isTest) return { missed: true, sent: false, reason: 'test_mode_only' };
  if (!isTest && STAFF.some((c) => digits(params.phone).endsWith(c))) {
    return { missed: true, sent: false, reason: 'staff_blocked' };
  }

  const db = adminClient();
  const cd = new Date(Date.now() - 6 * 3600_000).toISOString();
  const { data: recent } = await db
    .from('crm_activities')
    .select('id')
    .eq('lead_id', params.leadId)
    .eq('created_by_name', AUTHOR)
    .gte('created_at', cd)
    .limit(1);
  if (recent?.length) return { missed: true, sent: false, reason: 'cooldown_6h' };

  const win = new Date(Date.now() - (23 * 60 + 50) * 60_000).toISOString();
  const { data: in24 } = await db
    .from('crm_activities')
    .select('id')
    .eq('lead_id', params.leadId)
    .eq('activity_type', 'WHATSAPP')
    .eq('created_by_name', 'هاتف · ربط تلقائي')
    .gte('created_at', win)
    .limit(1);

  const targetPhone = digits(params.phone);
  const today = new Date().toISOString().slice(0, 10);

  // Inside 24h WhatsApp service window -> Free text (0 SAR)
  if (in24?.length) {
    const text = `حياك الله في كحل العقارية 👋\nلاحظنا اتصالك قبل قليل ولم نتمكن من الرد في حينه، ونعتذر منك.\nتقدر تكتب لنا طلبك هنا على واتساب مباشرة، أو تتحدث فوراً مع مستشار كحل الصوتي:\n${VOICE_URL}`;
    await sendHatifWhatsAppText({ toNumber: targetPhone, text, openConversation: false });
    await db.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName || params.phone,
      activity_type: 'NOTE',
      title: 'متابعة تلقائية لمكالمة فائتة (داخل 24 ساعة · 0 ريال)',
      notes: text,
      due_date: today,
      status: 'COMPLETED',
      created_by_name: AUTHOR,
    });
    return { missed: true, sent: true, mode: isTest && !enabled ? 'test_whitelist' : 'live_in_24h' };
  }

  // Outside 24h window -> Approved Utility template (24/7 containment)
  const allowTemplate = process.env.HATIF_MISSED_CALL_TEMPLATE_ENABLED !== 'false';
  if (!allowTemplate) {
    await db.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName || params.phone,
      activity_type: 'NOTE',
      title: 'مكالمة فائتة تحتاج معاودة اتصال (خارج 24 ساعة)',
      notes: `مكالمة واردة فائتة من ${params.leadName || params.phone} (${params.phone}) — يرجى معاودة الاتصال.`,
      due_date: today,
      status: 'PENDING',
      created_by_name: 'تنبيه مكالمة فائتة · هاتف',
    });
    return { missed: true, sent: false, reason: 'outside_24h_template_disabled' };
  }

  const tplBody = `لاحظنا اتصالك قبل قليل ولم نتمكن من الرد في حينه، ونعتذر منك. يمكنك الرد هنا بطلبك العقاري أو التحدث فوراً مع مستشار كحل الصوتي: ${VOICE_URL}`;
  try {
    await sendHatifWhatsAppTemplate({
      toNumber: targetPhone,
      templateName: 'call_details_followup',
      language: 'ar',
      bodyValues: ['حياك الله في كحل العقارية', tplBody],
      openConversation: false,
    });
    await db.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName || params.phone,
      activity_type: 'NOTE',
      title: 'متابعة تلقائية لمكالمة فائتة (قالب معتمد · 24/7)',
      notes: tplBody,
      due_date: today,
      status: 'COMPLETED',
      created_by_name: AUTHOR,
    });
    return {
      missed: true,
      sent: true,
      mode: isTest && !enabled ? 'test_template_24_7' : 'live_template_24_7',
    };
  } catch (err) {
    console.error('hatifMissedCallBridge template error:', err);
    await db.from('crm_activities').insert({
      lead_id: params.leadId,
      lead_or_client_name: params.leadName || params.phone,
      activity_type: 'NOTE',
      title: 'مكالمة فائتة تحتاج معاودة اتصال عاجلة',
      notes: `تعذر إرسال قالب المتابعة للمكالمة الفائتة (${params.phone}) — يرجى معاودة الاتصال فوراً.`,
      due_date: today,
      status: 'PENDING',
      created_by_name: 'تنبيه مكالمة فائتة · هاتف',
    });
    return { missed: true, sent: false, reason: 'template_send_failed' };
  }
}
