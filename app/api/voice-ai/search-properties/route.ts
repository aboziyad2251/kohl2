import { NextRequest } from 'next/server';
import { withAudit } from '@/lib/audit/server';
import { adminClient } from '@/lib/portal/server';
import {
  buildSpokenSummaryAr,
  filterAndRankProperties,
  normalizePurposeInput,
  parseOptionalNumber,
  verifyVoiceAiAuth,
  type VoicePropertyRecord,
  type VoiceSearchFilters,
} from '@/lib/integrations/voiceAi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function firstString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

async function POSTHandler(req: NextRequest) {
  const auth = verifyVoiceAiAuth(req);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      } else {
        return Response.json(
          { ok: false, error: 'Request body must be a JSON object' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
      }
    }
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON payload' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const filters: VoiceSearchFilters = {
    purpose: normalizePurposeInput(firstString(body.purpose, body.deal_type, body.intent)),
    city: firstString(body.city),
    district: firstString(body.district, body.neighborhood, body.area_name),
    propertyType: firstString(body.property_type, body.propertyType, body.type, body.property_kind),
    rooms: parseOptionalNumber(body.rooms ?? body.min_rooms ?? body.bedrooms),
    minPrice: parseOptionalNumber(body.min_price ?? body.budget_min),
    maxPrice: parseOptionalNumber(body.max_price ?? body.budget_max ?? body.budget ?? body.price_max),
    query: firstString(body.query, body.q, body.keyword),
    limit: parseOptionalNumber(body.limit) ?? 3,
  };

  try {
    const client = adminClient();
    const { data, error } = await client
      .from('properties')
      .select(
        'id, property_name, property_type, property_kind, city, district, address, price, price_period, rooms, rooms_count, status, notes, map_purposes'
      )
      .limit(200);

    if (error) {
      console.error('[voice-ai/search-properties] query failed:', error.code, error.message);
      return Response.json(
        {
          ok: false,
          error: 'Failed to search properties',
          spoken_summary_ar:
            'عذراً، واجهت مشكلة مؤقتة في البحث عن العقارات حالياً. تقدر تعطيني اسمك ورقم جوالك حتى يتواصل معك مستشارنا العقاري فوراً؟',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const matches = filterAndRankProperties((data || []) as VoicePropertyRecord[], filters);
    const spokenSummaryAr = buildSpokenSummaryAr(matches, filters);

    return Response.json(
      {
        ok: true,
        count: matches.length,
        filters: {
          purpose: filters.purpose,
          city: filters.city,
          district: filters.district,
          property_type: filters.propertyType,
          rooms: filters.rooms,
          min_price: filters.minPrice,
          max_price: filters.maxPrice,
        },
        spoken_summary_ar: spokenSummaryAr,
        properties: matches,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[voice-ai/search-properties] unexpected error:', err);
    return Response.json(
      {
        ok: false,
        error: 'Voice AI search service unavailable',
        spoken_summary_ar:
          'عذراً، تعذر الوصول لقائمة العقارات في هذه اللحظة. تحب أسجل رقم جوالك ليتواصل معك المستشار العقاري؟',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export const POST = withAudit(POSTHandler);
