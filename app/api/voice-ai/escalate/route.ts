import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { withAudit } from '@/lib/audit/server';
import { adminClient } from '@/lib/portal/server';
import { normalizeHatifPhone, sendHatifWhatsAppText } from '@/lib/integrations/hatif';
import {
  getRiyadhDateString,
  getRiyadhShiftState,
  normalizePurposeInput,
  parseOptionalNumber,
  unwrapToolPayload,
  verifyVoiceAiAuth,
} from '@/lib/integrations/voiceAi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function firstString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

function phoneDigits(value?: string | null): string {
  return (value || '').replace(/\D+/g, '');
}

function buildPhoneCandidates(normalizedPhone: string): string[] {
  const digits = phoneDigits(normalizedPhone);
  const candidates = new Set<string>([normalizedPhone, digits]);
  if (digits.startsWith('966') && digits.length === 12) {
    candidates.add('0' + digits.slice(3));
    candidates.add('00' + digits);
  }
  return Array.from(candidates);
}

async function POSTHandler(req: NextRequest) {
  const auth = verifyVoiceAiAuth(req);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Response.json(
        { ok: false, error: 'Request body must be a JSON object' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    body = unwrapToolPayload(parsed as Record<string, unknown>);
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON payload' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawPhone = firstString(
    body.phone,
    body.customer_phone,
    body.caller_phone,
    body.phone_number,
    body.mobile
  );

  if (!rawPhone) {
    return Response.json(
      {
        ok: false,
        error: 'Customer phone number is required',
        spoken_summary_ar:
          'أبشر، بس عطني رقم جوالك أول عشان أسجل طلبك ويتواصل معك مستشارنا العقاري.',
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let normalizedPhone: string;
  try {
    normalizedPhone = normalizeHatifPhone(rawPhone);
  } catch {
    return Response.json(
      {
        ok: false,
        error: 'Invalid phone number format',
        spoken_summary_ar:
          'معليش ما سمعت الرقم زين، ممكن تعيد لي رقم جوالك كامل؟',
      },
      { status: 422, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const customerName =
    firstString(body.name, body.customer_name, body.caller_name, body.client_name)?.slice(0, 150) ||
    `عميل مكالمة ${normalizedPhone.slice(-4)}`;
  const purpose = normalizePurposeInput(firstString(body.purpose, body.deal_type, body.intent));
  const city = firstString(body.city)?.slice(0, 100) || null;
  const district = firstString(body.district, body.neighborhood)?.slice(0, 100) || null;
  const propertyType = firstString(body.property_type, body.propertyType, body.type)?.slice(0, 100) || null;
  const propertyRef = firstString(body.property_name, body.property_title, body.property_id)?.slice(0, 150) || null;
  const budget = parseOptionalNumber(body.budget ?? body.budget_max ?? body.max_price);
  const rooms = parseOptionalNumber(body.rooms);
  const summary =
    firstString(body.summary, body.notes, body.request, body.reason, body.message)?.slice(0, 2000) ||
    'طلب تواصل ومعاينة عبر المساعد الصوتي';
  const callRef = firstString(body.call_id, body.room_name)?.slice(0, 120) || null;

  const schedule = getRiyadhShiftState();
  const onDuty = schedule.active ? schedule.shift : null;
  const riyadhDate = getRiyadhDateString();

  const detailLines = [
    `العميل: ${customerName}`,
    `الجوال: ${normalizedPhone}`,
    purpose ? `الغرض: ${purpose === 'SALE' ? 'شراء' : 'إيجار'}` : null,
    propertyType ? `نوع العقار: ${propertyType}` : null,
    district || city ? `الموقع: ${[district, city].filter(Boolean).join(' - ')}` : null,
    rooms ? `الغرف: ${rooms}` : null,
    budget ? `الميزانية: ${Math.round(budget).toLocaleString('en-US')} ريال` : null,
    propertyRef ? `العقار المطلوب: ${propertyRef}` : null,
    `ملخص الطلب: ${summary}`,
    callRef ? `مرجع المكالمة: ${callRef}` : null,
  ].filter((line): line is string => Boolean(line));

  const noteBody = detailLines.join('\n');

  try {
    const client = adminClient();
    const candidates = buildPhoneCandidates(normalizedPhone);
    const { data: existingLeads, error: lookupError } = await client
      .from('crm_leads')
      .select('id, name, phone, lead_type, preferred_city, preferred_district, preferred_property_type, budget_max')
      .in('phone', candidates)
      .limit(5);

    if (lookupError) {
      console.error('[voice-ai/escalate] lead lookup failed:', lookupError.code, lookupError.message);
      return Response.json(
        {
          ok: false,
          error: 'Failed to look up CRM lead',
          spoken_summary_ar:
            'معليش صارت مشكلة مؤقتة في تسجيل الطلب الحين. جرب بعد شوي أو راسلنا على واتساب كحل العقارية ونخدمك على طول.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const existing = (existingLeads && existingLeads[0]) || null;
    let leadId: string;
    let leadCreated = false;

    if (existing) {
      leadId = String(existing.id);
      const patch: Record<string, unknown> = {
        priority: 'HIGH',
      };
      if ((!existing.lead_type || existing.lead_type === 'UNSPECIFIED') && purpose) {
        patch.lead_type = purpose === 'RENT' ? 'TENANT' : 'BUYER';
      }
      if (!existing.preferred_city && city) patch.preferred_city = city;
      if (!existing.preferred_district && district) patch.preferred_district = district;
      if (!existing.preferred_property_type && propertyType) patch.preferred_property_type = propertyType;
      if (!existing.budget_max && budget) patch.budget_max = budget;
      if (onDuty) {
        patch.assigned_agent_name = onDuty.crmName;
        if (onDuty.employeeId) patch.assigned_agent_id = onDuty.employeeId;
      }
      await client.from('crm_leads').update(patch).eq('id', leadId);
    } else {
      leadId = randomUUID();
      leadCreated = true;
      const leadCode = `VA-${leadId.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const { error: insertLeadError } = await client.from('crm_leads').insert({
        id: leadId,
        lead_code: leadCode,
        name: customerName,
        phone: normalizedPhone,
        lead_type: purpose === 'RENT' ? 'TENANT' : purpose === 'SALE' ? 'BUYER' : 'UNSPECIFIED',
        stage: 'NEW',
        priority: 'HIGH',
        source: 'PHONE',
        preferred_city: city,
        preferred_district: district,
        preferred_property_type: propertyType,
        budget_max: budget ?? 0,
        assigned_agent_id: onDuty?.employeeId ?? null,
        assigned_agent_name: onDuty?.crmName ?? null,
        notes: noteBody,
      });

      if (insertLeadError) {
        console.error('[voice-ai/escalate] lead insert failed:', insertLeadError.code, insertLeadError.message);
        return Response.json(
          {
            ok: false,
            error: 'Failed to create CRM lead',
            spoken_summary_ar:
              'معليش تعذر تسجيل بياناتك في النظام الحين. جرب بعد شوي أو أرسل لنا رسالة على واتساب كحل العقارية.',
          },
          { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
      }
    }

    // Record the Voice AI call escalation activity in CRM
    await client.from('crm_activities').insert({
      lead_id: leadId,
      lead_or_client_name: customerName,
      activity_type: 'CALL',
      title: onDuty
        ? `طلب معاينة/تواصل عبر المساعد الصوتي — تحويل إلى ${onDuty.name}`
        : 'طلب معاينة/تواصل عبر المساعد الصوتي (خارج أوقات الدوام)',
      notes: noteBody,
      due_date: riyadhDate,
      status: 'PENDING',
      created_by_name: 'المساعد الصوتي · Voice AI',
    });

    // Shift-aware advisor notification:
    // Sat-Thu 10:00-16:59 -> Orjwan | Sat-Thu 17:00-22:59 -> Mohammed | Friday & 23:00-09:59 -> Silent (CRM only)
    let notifiedAdvisor = false;
    if (onDuty) {
      const advisorAlert = `📞 طلب جديد من المساعد الصوتي (${onDuty.name})\n${noteBody}`;
      try {
        await sendHatifWhatsAppText({
          toNumber: onDuty.phone,
          text: advisorAlert,
          openConversation: false,
        });
        notifiedAdvisor = true;
      } catch (alertErr) {
        console.error('[voice-ai/escalate] advisor WhatsApp alert failed:', alertErr);
      }

      await client.from('crm_activities').insert({
        lead_id: leadId,
        lead_or_client_name: customerName,
        activity_type: 'NOTE',
        title: `تنبيه تحويل للمستشار: ${onDuty.crmName}`,
        notes: advisorAlert,
        due_date: riyadhDate,
        status: 'PENDING',
        created_by_name: 'توجيه ذكي · هاتف AI',
      });
    }

    const spokenSummaryAr = onDuty
      ? `أبشر يا ${customerName}، سجلت طلبك وحولت بياناتك مباشرة لمستشارنا العقاري المناوب وبيتواصل معك في أقرب وقت بإذن الله.`
      : `أبشر يا ${customerName}، سجلت طلبك عندنا. أوقات دوام المستشارين من السبت للخميس، من عشرة الصباح لين أحدعش بالليل، وبيتواصل معك مستشارنا مع بداية الدوام بإذن الله.`;

    return Response.json(
      {
        ok: true,
        lead_id: leadId,
        lead_created: leadCreated,
        shift_active: schedule.active,
        notified_advisor: notifiedAdvisor,
        assigned_advisor: onDuty
          ? { name: onDuty.name, crm_name: onDuty.crmName }
          : null,
        spoken_summary_ar: spokenSummaryAr,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[voice-ai/escalate] unexpected error:', err);
    return Response.json(
      {
        ok: false,
        error: 'Voice AI escalation service unavailable',
        spoken_summary_ar:
          'معليش تعذر إكمال تسجيل الطلب الحين. جرب مرة ثانية بعد شوي أو راسلنا على الواتساب.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export const POST = withAudit(POSTHandler);
