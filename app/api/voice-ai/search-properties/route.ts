import { NextRequest } from 'next/server';
import { withAudit } from '@/lib/audit/server';
import { adminClient } from '@/lib/portal/server';
import {
  buildSpokenSummaryAr,
  collectAvailableDistricts,
  filterAndRankProperties,
  findAlternativeProperties,
  getRiyadhDateString,
  normalizePurposeInput,
  parseOptionalNumber,
  unwrapToolPayload,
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

function buildFiltersFromRecord(body: Record<string, unknown>): VoiceSearchFilters {
  return {
    purpose: normalizePurposeInput(
      firstString(body.purpose, body.deal_type, body.listing_type, body.intent, body.category)
    ),
    city: firstString(body.city, body.region),
    district: firstString(body.district, body.neighborhood, body.area_name, body.location),
    propertyType: firstString(body.property_type, body.propertyType, body.type, body.property_kind),
    rooms: parseOptionalNumber(body.rooms ?? body.min_rooms ?? body.bedrooms),
    minPrice: parseOptionalNumber(body.min_price ?? body.budget_min),
    maxPrice: parseOptionalNumber(body.max_price ?? body.max_budget ?? body.budget_max ?? body.budget ?? body.price_max),
    query: firstString(body.query, body.q, body.keyword, body.search, body.text),
    limit: parseOptionalNumber(body.limit) ?? 3,
  };
}

async function fetchActiveContractPropertyIds(client: ReturnType<typeof adminClient>): Promise<Set<string>> {
  const occupied = new Set<string>();
  try {
    const today = getRiyadhDateString();
    const { data, error } = await client
      .from('contracts')
      .select('property_id, status, start_date, end_date')
      .limit(1000);
    if (error || !Array.isArray(data)) return occupied;
    for (const row of data) {
      const status = String(row.status || '').trim().toLowerCase();
      const startDate = typeof row.start_date === 'string' ? row.start_date.slice(0, 10) : '';
      const endDate = typeof row.end_date === 'string' ? row.end_date.slice(0, 10) : '';
      if (status === 'active' && row.property_id && startDate && endDate && startDate <= today && endDate > today) {
        occupied.add(String(row.property_id));
      }
    }
  } catch {
    // Gracefully skip occupancy filtering if contracts query is unavailable
  }
  return occupied;
}

async function handleSearch(req: NextRequest, body: Record<string, unknown>) {
  const unwrapped = unwrapToolPayload(body);
  const filters = buildFiltersFromRecord(unwrapped);

  try {
    const client = adminClient();
    // Use select('*') so PostgreSQL never fails with 42703 on optional/legacy columns
    // and spreadsheet_details / building_name / region are always available.
    const { data, error } = await client
      .from('properties')
      .select('*')
      .limit(1000);

    if (error) {
      console.error('[voice-ai/search-properties] query failed:', error.code, error.message);
      return Response.json(
        {
          ok: false,
          error: 'Failed to search properties',
          spoken_summary_ar:
            'معليش صارت مشكلة مؤقتة في النظام الحين. عطني اسمك ورقم جوالك وأخلي مستشارنا العقاري يتواصل معك على طول.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const catalog = (data || []) as VoicePropertyRecord[];
    const occupiedPropertyIds = await fetchActiveContractPropertyIds(client);
    const searchOpts = { occupiedPropertyIds };

    const matches = filterAndRankProperties(catalog, filters, searchOpts);
    const alternatives =
      matches.length === 0 ? findAlternativeProperties(catalog, filters, searchOpts) : [];
    const availableDistricts = collectAvailableDistricts(catalog, filters, searchOpts);
    const spokenSummaryAr = buildSpokenSummaryAr(matches, filters, alternatives);

    return Response.json(
      {
        ok: true,
        count: matches.length,
        total_catalog_checked: catalog.length,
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
        alternatives,
        available_districts: availableDistricts,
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
          'معليش تعذر الوصول لقائمة العقارات الحين. تحب أسجل رقم جوالك عشان يتواصل معك مستشارنا العقاري؟',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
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

  // Also merge any query parameters (excluding auth tokens) so hybrid calls work seamlessly
  try {
    const url = new URL(req.url);
    url.searchParams.forEach((value, key) => {
      if (key !== 'token' && key !== 'secret' && body[key] === undefined) {
        body[key] = value;
      }
    });
  } catch {
    // Ignore malformed URL
  }

  return handleSearch(req, body);
}

async function GETHandler(req: NextRequest) {
  const auth = verifyVoiceAiAuth(req);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const body: Record<string, unknown> = {};
  try {
    const url = new URL(req.url);
    url.searchParams.forEach((value, key) => {
      if (key !== 'token' && key !== 'secret') {
        body[key] = value;
      }
    });
  } catch {
    // Ignore malformed URL
  }

  return handleSearch(req, body);
}

export const POST = withAudit(POSTHandler);
export const GET = withAudit(GETHandler);
