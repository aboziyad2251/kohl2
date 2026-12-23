import { runHatifAiResponder } from '@/lib/integrations/hatifAiResponder';
import { adminClient } from '@/lib/portal/server';
import { sendHatifWhatsAppText } from '@/lib/integrations/hatif';

function normAr(text: string): string {
  return (text || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLowerCase()
    .trim();
}

function stripAl(word: string): string {
  return word.startsWith('ال') && word.length > 3 ? word.slice(2) : word;
}

interface ParsedIntent {
  purpose: 'rent' | 'sale' | null;
  propertyTypes: string[];
  rooms: number | null;
  budget: number | null;
  rawNorm: string;
  isNegotiationOrFollowup: boolean;
  isMediaOnly: boolean;
}

function parseHatifIntent(text: string): ParsedIntent {
  // Strip metadata footer lines added by normalizeHatifEvent
  const bodyOnly = (text || '')
    .split('\n')
    .filter((line) => !/^(نوع الرسالة:|مدة المكالمة:)/.test(line.trim()))
    .join('\n')
    .trim();

  const n = normAr(bodyOnly);
  const isMediaOnly = bodyOnly.length < 10;
  const isNegotiationOrFollowup =
    /(تفاوض|كلموني|اتصلوا|ما اتفقنا|ما تفقنا|عقد الكتروني|المستاجر|بكره|ان شاء الله|انشالله|وينكم|لا يوجد اي رد|مدخل واحد)/.test(n);

  let purpose: 'rent' | 'sale' | null = null;
  if (/(ايجار|استئجار|مستاجر|اجار|مفروش|شهري|سنوي|يومي|استديو|استوديو)/.test(n)) {
    purpose = 'rent';
  } else if (/(شراء|بيع|تمليك|مشتري|صك|للبيع)/.test(n)) {
    purpose = 'sale';
  }

  const typeMap: Array<[RegExp, string]> = [
    [/(استديو|استوديو|ستديو)/, 'استديو'],
    [/(شقه|شقق)/, 'شقة'],
    [/(فيلا|فله|فلل)/, 'فيلا'],
    [/(دور|ادوار)/, 'دور'],
    [/(ارض|اراضي)/, 'أرض'],
    [/(عماره|عماير)/, 'عمارة'],
    [/(مكتب|مكاتب)/, 'مكتب'],
    [/(محل|محلات|معرض)/, 'محل'],
  ];
  const propertyTypes = typeMap.filter(([rx]) => rx.test(n)).map(([, label]) => label);

  let rooms: number | null = null;
  const roomMatch = n.match(/(\d{1,2})\s*(غرف|غرفه)/);
  if (roomMatch) rooms = parseInt(roomMatch[1], 10);
  else if (propertyTypes.includes('استديو')) rooms = 1;

  let budget: number | null = null;
  const millionMatch = n.match(/(\d+(?:\.\d+)?)\s*مليون/);
  const thousandMatch = n.match(/(\d+(?:\.\d+)?)\s*(الف|الاف)/);
  const plainNum = n.match(/\b(\d{4,7})\b/);
  if (millionMatch) budget = Math.round(parseFloat(millionMatch[1]) * 1_000_000);
  else if (thousandMatch) budget = Math.round(parseFloat(thousandMatch[1]) * 1_000);
  else if (plainNum && /(سعر|ميزانيه|حد|بحدود|ريال|ايجار|شراء)/.test(n)) {
    budget = parseInt(plainNum[1], 10);
  }

  // Infer purpose from budget magnitude if not explicitly stated
  if (!purpose && budget !== null) {
    purpose = budget >= 300_000 ? 'sale' : 'rent';
  }

  return { purpose, propertyTypes, rooms, budget, rawNorm: n, isNegotiationOrFollowup, isMediaOnly };
}

function inferPropertyPurpose(p: Record<string, unknown>): 'rent' | 'sale' {
  const txt = normAr(`${p.property_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${p.price_period || ''} ${p.notes || ''}`);
  if (/(ايجار|سنوي|شهري|يومي|مفروش|استديو|استوديو)/.test(txt)) return 'rent';
  if (/(بيع|للبيع|تمليك)/.test(txt)) return 'sale';
  const price = Number(p.price ?? 0);
  return price > 0 && price < 300_000 ? 'rent' : 'sale';
}

export async function runHatifAutoMatch(params: {
  leadId: string;
  leadName: string;
  notes: string;
  phone?: string;
  kind?: string;
}) {
  const aiRes = await runHatifAiResponder(params).catch((err) => {
    console.error('hatifAiResponder error:', err);
    return null;
  });
  if (aiRes && typeof aiRes === 'object' && 'appointmentFlow' in aiRes && (aiRes as { appointmentFlow?: boolean }).appointmentFlow) {
    return { matched: 0, skipped: 'handled_by_appointment_flow' };
  }
  const intent = parseHatifIntent(params.notes);
  if (intent.isMediaOnly || intent.isNegotiationOrFollowup) {
    return { matched: 0, skipped: 'non_inquiry_message' };
  }

  const client = adminClient();
  const { data: properties, error: propErr } = await client
    .from('properties')
    .select('*')
    .limit(500);

  if (propErr || !properties || properties.length === 0) return { matched: 0 };

  const mentionedDistricts = new Set<string>();
  const mentionedCities = new Set<string>();
  for (const p of properties) {
    if (p.district) {
      const dn = stripAl(normAr(String(p.district)));
      if (dn.length >= 3 && intent.rawNorm.includes(dn)) mentionedDistricts.add(String(p.district));
    }
    if (p.city) {
      const cn = stripAl(normAr(String(p.city)));
      if (cn.length >= 3 && intent.rawNorm.includes(cn)) mentionedCities.add(String(p.city));
    }
  }

  // Require at least a property type OR a location to consider it a property search
  const hasRealSearchCriteria =
    intent.propertyTypes.length > 0 ||
    mentionedDistricts.size > 0 ||
    mentionedCities.size > 0;
  if (!hasRealSearchCriteria) return { matched: 0, skipped: 'insufficient_criteria' };

  const scored = properties
    .filter((p) => !/(مباع|مؤجر|محجوز|sold|rented|archived)/i.test(String(p.status || '')))
    .filter((p) => {
      // Hard filter: never cross-match sale vs rent
      if (!intent.purpose) return true;
      return inferPropertyPurpose(p) === intent.purpose;
    })
    .map((p) => {
      let score = 0;
      const reasons: string[] = [];
      const gaps: string[] = [];

      const pText = normAr(`${p.property_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${p.notes || ''}`);
      const pDistrict = stripAl(normAr(String(p.district || '')));
      const pCity = stripAl(normAr(String(p.city || '')));
      const pRooms = Number(p.rooms ?? p.rooms_count ?? 0) || null;
      const pPrice = Number(p.price ?? 0) || null;

      // 1. Location (40 pts — awarded only on actual match)
      if (mentionedDistricts.size > 0) {
        const hit = Array.from(mentionedDistricts).some((d) => stripAl(normAr(d)) === pDistrict || pText.includes(stripAl(normAr(d))));
        if (hit) { score += 40; reasons.push(`تطابق الحي (${p.district || 'مذكور'})`); }
        else gaps.push(`الحي مختلف (${p.district || 'غير محدد'})`);
      } else if (mentionedCities.size > 0) {
        const hit = Array.from(mentionedCities).some((c) => stripAl(normAr(c)) === pCity);
        if (hit) { score += 25; reasons.push(`تطابق المدينة (${p.city})`); }
      }

      // 2. Property type (35 pts — awarded only on actual match)
      if (intent.propertyTypes.length > 0) {
        const hit = intent.propertyTypes.some((t) => pText.includes(stripAl(normAr(t))));
        if (hit) { score += 35; reasons.push(`تطابق نوع العقار (${intent.propertyTypes[0]})`); }
        else gaps.push(`نوع العقار مختلف (${p.property_type || 'غير محدد'})`);
      }

      // 3. Rooms (10 pts)
      if (intent.rooms && pRooms) {
        if (pRooms >= intent.rooms && pRooms <= intent.rooms + 1) {
          score += 10; reasons.push(`عدد الغرف مناسب (${pRooms})`);
        } else {
          gaps.push(`الغرف: ${pRooms} مقابل المطلوب ${intent.rooms}`);
        }
      }

      // 4. Budget (15 pts)
      if (intent.budget && pPrice) {
        const diffRatio = Math.abs(pPrice - intent.budget) / intent.budget;
        if (pPrice <= intent.budget && pPrice >= intent.budget * 0.5) {
          score += 15; reasons.push(`السعر ضمن الميزانية (${pPrice.toLocaleString()} ر.س)`);
        } else if (diffRatio <= 0.15) {
          score += 10; reasons.push(`السعر قريب من الميزانية (${pPrice.toLocaleString()} ر.س)`);
        } else {
          gaps.push(`السعر خارج النطاق (${pPrice.toLocaleString()} ر.س)`);
        }
      }

      const finalScore = Math.min(100, Math.round(score));
      const tier =
        finalScore >= 80
          ? 'qualified_ready_for_viewing'
          : finalScore >= 55
          ? 'needs_review_or_negotiation'
          : 'needs_realignment_or_alternatives';
      const labelAr =
        finalScore >= 80
          ? 'مؤهلة بقوة وجاهزة للمعاينة'
          : finalScore >= 55
          ? 'تحتاج مراجعة أو تفاوض'
          : 'تحتاج بدائل';

      return { p, score: finalScore, tier, labelAr, reasons, gaps };
    })
    .filter((x) => x.score >= 55 && x.reasons.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const { data: leadRow } = await client
    .from('crm_leads')
    .select('lead_type, preferred_property_type, preferred_district, preferred_city, budget_max')
    .eq('id', params.leadId)
    .maybeSingle();

  if (leadRow) {
    const patch: Record<string, unknown> = {};
    if ((!leadRow.lead_type || leadRow.lead_type === 'UNSPECIFIED') && intent.purpose) {
      patch.lead_type = intent.purpose === 'rent' ? 'TENANT' : 'BUYER';
    }
    if (!leadRow.preferred_property_type && intent.propertyTypes[0]) {
      patch.preferred_property_type = intent.propertyTypes[0];
    }
    if (!leadRow.preferred_district && mentionedDistricts.size > 0) {
      patch.preferred_district = Array.from(mentionedDistricts).join('، ');
    }
    if (!leadRow.preferred_city && mentionedCities.size > 0) {
      patch.preferred_city = Array.from(mentionedCities)[0];
    }
    if (!leadRow.budget_max && intent.budget) {
      patch.budget_max = intent.budget;
    }
    if (Object.keys(patch).length > 0) {
      await client.from('crm_leads').update(patch).eq('id', params.leadId);
    }
  }

  if (scored.length === 0) return { matched: 0 };

  const evalRows = scored.map((m) => ({
    opportunity_source: 'crm_lead',
    opportunity_id: params.leadId,
    property_id: m.p.id,
    match_score: m.score,
    qualification_tier: m.tier,
    qualification_label_ar: m.labelAr,
    matched_reasons_json: m.reasons,
    gaps_json: m.gaps,
    needs_confirmation_json: [],
    evaluated_at: new Date().toISOString(),
  }));
  await client
    .from('opportunity_match_evaluations')
    .upsert(evalRows, { onConflict: 'opportunity_source,opportunity_id,property_id' });

  const lines = scored.map(
    (m, i) =>
      `${i + 1}) ${m.p.property_name || 'عقار'} — ${m.p.district || m.p.city || 'غير محدد'} | السعر: ${m.p.price ? Number(m.p.price).toLocaleString() + ' ر.س' : 'غير محدد'} | التطابق: ${m.score}% (${m.reasons.join('، ') || m.labelAr})`
  );
  await client.from('crm_activities').insert({
    lead_id: params.leadId,
    lead_or_client_name: params.leadName,
    activity_type: 'NOTE',
    title: `ترشيح آلي من هاتف (${scored.length} عقارات مطابقة)`,
    notes: `تم تحليل طلب العميل تلقائياً وترشيح أفضل العقارات:\n${lines.join('\n')}`,
    due_date: new Date().toISOString().slice(0, 10),
    status: 'COMPLETED',
    created_by_name: 'محرك المطابقة الآلي · هاتف',
  });

  // Auto-reply ONLY when explicitly enabled AND top match >= 75% (district + type confirmed)
  let autoReplySent = false;
  if (
    process.env.HATIF_AUTO_REPLY_ENABLED === 'true' && !(process.env.GEMINI_API_KEY || '').trim() &&
    params.kind === 'WHATSAPP' &&
    params.phone &&
    scored[0].score >= 75
  ) {
    const cooldownAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recentReply } = await client
      .from('crm_activities')
      .select('id')
      .eq('lead_id', params.leadId)
      .eq('created_by_name', 'رد آلي · هاتف')
      .gte('created_at', cooldownAgo)
      .limit(1);

    if (!recentReply || recentReply.length === 0) {
      const replyLines = scored.map(
        (m, i) =>
          `${i + 1}) ${m.p.property_name || 'عقار'} — ${m.p.district || m.p.city || 'جدة'}${m.p.price ? ' | ' + Number(m.p.price).toLocaleString() + ' ر.س' : ''}`
      );
      const replyText = [
        'حياك الله في *كحل العقارية* 🏡',
        'بناءً على طلبك، هذه أقرب العقارات المتاحة لدينا حالياً:',
        '',
        ...replyLines,
        '',
        'أرسل رقم العقار المناسب لك وسيتواصل معك مستشارنا فوراً للتفاصيل والمعاينة.',
      ].join('\n');

      try {
        await sendHatifWhatsAppText({
          toNumber: params.phone,
          text: replyText,
          openConversation: false,
        });
        autoReplySent = true;
        await client.from('crm_activities').insert({
          lead_id: params.leadId,
          lead_or_client_name: params.leadName,
          activity_type: 'WHATSAPP',
          title: `رد آلي عبر هاتف (${scored.length} عقارات)`,
          notes: replyText,
          due_date: new Date().toISOString().slice(0, 10),
          status: 'COMPLETED',
          created_by_name: 'رد آلي · هاتف',
        });
      } catch (err) {
        console.error('hatifAutoReply error:', err);
      }
    }
  }

  return { matched: scored.length, topScore: scored[0].score, autoReplySent };
}
