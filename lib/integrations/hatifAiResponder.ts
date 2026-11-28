import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppText } from '@/lib/integrations/hatif';

function cleanDigits(phone?: string | null): string {
  return (phone || '').replace(/\D+/g, '');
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

export async function runHatifAiResponder(params: {
  leadId: string;
  leadName: string;
  notes: string;
  phone?: string;
  kind?: string;
}) {
  if (params.kind !== 'WHATSAPP') return { skipped: 'not_whatsapp' };

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return { skipped: 'missing_gemini_key' };

  const model = (process.env.HATIF_AI_MODEL || 'gemini-flash-lite-latest').trim();
  const client = adminClient();

  // 1. Load last 8 conversation turns for full context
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
      const speaker = (h.created_by_name || '').includes('رد آلي') ? 'المكتب (كحل)' : 'العميل';
      return `${speaker}: ${(h.notes || '').replace(/\s+/g, ' ').slice(0, 240)}`;
    })
    .join('\n');

  // 2. Load available properties from live inventory
  const { data: props } = await client
    .from('properties')
    .select('property_name, property_type, property_kind, city, district, price, price_period, rooms, rooms_count, status, map_purposes')
    .limit(40);

  const availableProps = (props || [])
    .filter((p) => !/(مباع|مؤجر|محجوز|sold|rented|archived)/i.test(String(p.status || '')))
    .map((p, i) => {
      const rooms = p.rooms ?? p.rooms_count ?? 'غير محدد';
      const numPrice = Number(p.price || 0);
      const price = numPrice > 0 ? `${numPrice.toLocaleString()} ر.س` : 'غير محدد';
      const purposes = Array.isArray(p.map_purposes) ? p.map_purposes.map((x: string) => String(x).toUpperCase()) : [];
      const kind = String(p.property_kind || p.property_type || '').toUpperCase();
      let purposeLabel = 'غير محدد';
      if (purposes.includes('SALE') && purposes.includes('RENT')) purposeLabel = 'بيع وإيجار';
      else if (purposes.includes('SALE')) purposeLabel = 'بيع';
      else if (purposes.includes('RENT')) purposeLabel = 'إيجار';
      else if (kind === 'LAND') purposeLabel = 'بيع';
      else if (p.price_period) purposeLabel = String(p.price_period);
      else if (numPrice > 0) purposeLabel = numPrice < 300000 ? 'إيجار' : 'بيع';

      const loc = p.district ? `${p.district} - ${p.city || 'جدة'}` : (p.city || 'غير محدد');
      return `${i + 1}. ${p.property_name || 'عقار'} | الغرض: ${purposeLabel} | النوع: ${kind || 'غير محدد'} | الموقع: ${loc} | الغرف: ${rooms} | السعر: ${price}`;
    })
    .join('\n');

  const systemPrompt = [
    'أنت مساعد واتساب ذكي لمكتب "كحل العقارية" في جدة، السعودية.',
    'تحدث بلهجة سعودية مهذبة ومختصرة وواضحة (بحد أقصى 4-6 أسطر).',
    'القواعد الصارمة:',
    '1. التزم حرفياً بحقل (الغرض: بيع / إيجار) لكل عقار. إذا طلب العميل شراء، لا تقترح أي عقار غرضه (إيجار) أو (غير محدد) أبداً. وإذا طلب إيجاراً، لا تقترح أي عقار غرضه (بيع) أبداً. ولا تخترع أي حي أو سعر غير موجود في القائمة.',
    '2. إذا كانت رسالة العميل تفاوضاً على سعر، شكوى، متابعة عقد، أو رسالة صوتية/صورة/فيديو بدون نص واضح، اعتذر بلطف وأخبره أن مستشارنا العقاري سيتواصل معه فوراً دون اقتراح عقارات عشوائية.',
    '3. إذا سأل عن عقار، رشح فقط العقارات المطابقة فعلياً من القائمة أدناه (بحد أقصى 3 عقارات). إذا لم يوجد مطابق، اسأله عن الحي والميزانية وعدد الغرف.',
    '4. إذا كانت الرسالة تحية فقط (السلام عليكم / هلا / مرحباً)، رحب به واسأله كيف تقدر تخدمه (شراء أو إيجار، والحي المطلوب).',
    '',
    'العقارات المتاحة حالياً:',
    availableProps || 'لا توجد عقارات متاحة حالياً.',
  ].join('\n');

  const userPrompt = [
    'سجل المحادثة السابقة:',
    conversationContext || 'لا يوجد سجل سابق.',
    '',
    `رسالة العميل الأخيرة: ${params.notes}`,
    '',
    'اكتب الرد المناسب مباشرة لإرساله على واتساب بدون أي مقدمات أو شرح:',
  ].join('\n');

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      }),
      signal: AbortSignal.timeout(15000),
    }
  );

  if (!resp.ok) {
    console.error('hatifAiResponder Gemini error:', resp.status, await resp.text().catch(() => ''));
    return { error: `gemini_${resp.status}` };
  }

  const data = await resp.json();
  const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!replyText) return { skipped: 'empty_ai_reply' };

  // Strict safety gate: send live ONLY if global auto-reply is explicitly true OR sender is in HATIF_AI_TEST_NUMBERS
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
      title: 'رد آلي ذكي عبر هاتف AI',
      notes: replyText,
      due_date: new Date().toISOString().slice(0, 10),
      status: 'COMPLETED',
      created_by_name: 'رد آلي · هاتف AI',
    });
    return { sent: true, mode: 'live' };
  }

  // Default safe mode: save suggested reply in CRM without sending to customer
  await client.from('crm_activities').insert({
    lead_id: params.leadId,
    lead_or_client_name: params.leadName,
    activity_type: 'NOTE',
    title: 'مسودة رد ذكي · هاتف AI (لم يُرسل)',
    notes: replyText,
    due_date: new Date().toISOString().slice(0, 10),
    status: 'PENDING',
    created_by_name: 'مساعد هاتف AI (مسودة)',
  });
  return { sent: false, mode: 'draft' };
}
