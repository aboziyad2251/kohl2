import { createHash, timingSafeEqual } from 'crypto';

export type VoiceAiPurpose = 'SALE' | 'RENT';

export interface VoiceAiAuthResult {
  ok: boolean;
  status: number;
  error?: string;
}

export interface VoiceAiShiftAdvisor {
  name: 'Orjwan' | 'Mohammed';
  crmName: string;
  employeeId: string | null;
  phone: string;
}

export interface VoiceAiScheduleState {
  active: boolean;
  weekday: string;
  hour: number;
  shift: VoiceAiShiftAdvisor | null;
}

export interface VoiceSpreadsheetDetails {
  apartment_number?: string | null;
  rooms?: number | string | null;
  living_rooms?: number | string | null;
  bathrooms?: number | string | null;
  entrances?: number | string | null;
  notes?: string | null;
  price_text?: string | null;
}

export interface VoicePropertyRecord {
  id: string;
  property_name?: string | null;
  property_type?: string | null;
  property_kind?: string | null;
  property_use?: string | null;
  building_name?: string | null;
  unit_number?: string | null;
  region?: string | null;
  city?: string | null;
  district?: string | null;
  address?: string | null;
  price?: number | string | null;
  price_edited?: boolean | null;
  price_period?: string | null;
  rooms?: number | string | null;
  rooms_edited?: boolean | null;
  rooms_count?: number | string | null;
  lounges?: number | string | null;
  bathrooms?: number | string | null;
  units_count?: number | string | null;
  area?: number | string | null;
  status?: string | null;
  notes?: string | null;
  map_purposes?: string[] | null;
  spreadsheet_details?: VoiceSpreadsheetDetails | null;
}

export interface VoicePropertyMatch {
  id: string;
  title: string;
  spoken_title: string;
  purpose: VoiceAiPurpose | 'BOTH' | 'UNSPECIFIED';
  purpose_ar: string;
  property_type: string;
  city: string | null;
  district: string | null;
  rooms: number | null;
  area: number | null;
  price: number | null;
  price_spoken: string;
  score: number;
}

export interface VoiceSearchFilters {
  purpose?: VoiceAiPurpose | null;
  city?: string | null;
  district?: string | null;
  propertyType?: string | null;
  rooms?: number | null;
  minPrice?: number | null;
  maxPrice?: number | null;
  query?: string | null;
  limit?: number;
}

export interface VoiceSearchOptions {
  occupiedPropertyIds?: Set<string>;
}

const CITY_ALIASES: Array<{ key: string; ar: string; patterns: string[] }> = [
  { key: 'jeddah', ar: 'جدة', patterns: ['jeddah', 'jiddah', 'جده', 'جدة'] },
  { key: 'rabigh', ar: 'رابغ', patterns: ['rabigh', 'رابغ'] },
  { key: 'taif', ar: 'الطائف', patterns: ['taif', 'altaif', 'al taif', 'طائف', 'طايف', 'الطائف', 'الطايف'] },
  { key: 'riyadh', ar: 'الرياض', patterns: ['riyadh', 'alriyadh', 'الرياض', 'رياض'] },
  { key: 'makkah', ar: 'مكة', patterns: ['makkah', 'mecca', 'مكه', 'مكة', 'مكه المكرمه', 'مكة المكرمة'] },
  { key: 'madinah', ar: 'المدينة', patterns: ['madinah', 'medina', 'المدينه', 'المدينة', 'المدينه المنوره', 'المدينة المنورة'] },
  { key: 'dammam', ar: 'الدمام', patterns: ['dammam', 'الدمام', 'دمام'] },
  { key: 'khobar', ar: 'الخبر', patterns: ['khobar', 'alkhobar', 'al khobar', 'الخبر', 'خبر'] },
  { key: 'yanbu', ar: 'ينبع', patterns: ['yanbu', 'ينبع'] },
  { key: 'abha', ar: 'أبها', patterns: ['abha', 'ابها', 'أبها'] },
];

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Verifies LiveKit / Voice AI tool requests against VOICE_AI_SECRET.
 * Accepts Authorization: Bearer <secret>, x-voice-ai-secret, x-api-key, or ?token=/?secret=.
 */
export function verifyVoiceAiAuth(req: Request): VoiceAiAuthResult {
  const expected = (process.env.VOICE_AI_SECRET || '').trim();
  if (!expected || expected.length < 16 || expected.includes('•')) {
    return { ok: false, status: 503, error: 'Voice AI integration is not configured' };
  }

  let candidate = '';
  const authHeader = req.headers.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch && bearerMatch[1].trim()) {
    candidate = bearerMatch[1].trim();
  }

  if (!candidate) {
    const headerSecret = (req.headers.get('x-voice-ai-secret') || req.headers.get('x-api-key') || '').trim();
    if (headerSecret) candidate = headerSecret;
  }

  if (!candidate) {
    try {
      const url = new URL(req.url);
      const queryToken = (url.searchParams.get('token') || url.searchParams.get('secret') || '').trim();
      if (queryToken) candidate = queryToken;
    } catch {
      // Ignore malformed URLs and fall through to 401
    }
  }

  if (!candidate) {
    return { ok: false, status: 401, error: 'Missing Voice AI credentials' };
  }

  const matched = timingSafeEqual(sha256Buffer(candidate), sha256Buffer(expected));
  if (!matched) {
    return { ok: false, status: 401, error: 'Invalid Voice AI credentials' };
  }

  return { ok: true, status: 200 };
}

/**
 * Unwraps nested tool payloads (e.g., { arguments: {...} }, { params: {...} }, { input: {...} })
 * that some voice/agent platforms send around action parameters.
 */
export function unwrapToolPayload(raw: Record<string, unknown>): Record<string, unknown> {
  for (const wrapperKey of ['arguments', 'parameters', 'params', 'input', 'data']) {
    const nested = raw[wrapperKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return { ...raw, ...(nested as Record<string, unknown>) };
    }
    if (typeof nested === 'string' && nested.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(nested);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { ...raw, ...(parsed as Record<string, unknown>) };
        }
      } catch {
        // Ignore non-JSON string
      }
    }
  }
  return raw;
}

export function normAr(text: string): string {
  return (text || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ئ/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .toLowerCase()
    .trim();
}

export function stripAl(word: string): string {
  return word.startsWith('ال') && word.length > 3 ? word.slice(2) : word;
}

export function normalizeDistrictKey(value?: string | null): string {
  let n = normAr(String(value || ''))
    .replace(/^(حي|مخطط|شارع)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!n) return '';
  n = stripAl(n).replace(/اء$/, 'ا').replace(/ء$/, '');
  return n.trim();
}

export function normalizeCityKey(value?: string | null): string {
  const n = normAr(String(value || ''))
    .replace(/^(مدينه|مدينة|محافظه|محافظة)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!n) return '';
  const stripped = stripAl(n);
  for (const entry of CITY_ALIASES) {
    for (const pat of entry.patterns) {
      const pNorm = normAr(pat);
      if (n === pNorm || stripped === stripAl(pNorm)) {
        return entry.key;
      }
    }
  }
  return stripped;
}

export function formatCityForSpeech(city?: string | null): string {
  const raw = (city || '').trim();
  if (!raw) return '';
  const key = normalizeCityKey(raw);
  const known = CITY_ALIASES.find((c) => c.key === key);
  if (known) return known.ar;
  return raw;
}

export function normalizePurposeInput(value?: string | null): VoiceAiPurpose | null {
  const n = normAr(String(value || ''));
  if (!n) return null;
  if (
    /(^|[\s_-])(sale|buy|purchase|own|ownership)([\s_-]|$)/.test(n) ||
    /(بيع|للبيع|شراء|شرا|اشتري|تمليك|تملك|مشتري)/.test(n)
  ) {
    return 'SALE';
  }
  if (
    /(^|[\s_-])(rent|rental|lease)([\s_-]|$)/.test(n) ||
    /(ايجار|للايجار|استيجار|استاجر|اجار|تاجير|مستاجر|شهري|سنوي|يومي)/.test(n)
  ) {
    return 'RENT';
  }
  return null;
}

export function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const cleaned = normAr(value).replace(/[,،٬\s]/g, '');
    if (!cleaned) return null;
    const million = cleaned.match(/(\d+(?:\.\d+)?)مليون/);
    if (million) return Math.round(parseFloat(million[1]) * 1_000_000);
    const thousand = cleaned.match(/(\d+(?:\.\d+)?)(الف|الاف|k)/);
    if (thousand) return Math.round(parseFloat(thousand[1]) * 1_000);
    const plain = cleaned.match(/\d+(?:\.\d+)?/);
    if (plain) {
      const num = Number(plain[0]);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  return null;
}

export function resolvePropertyRooms(p: VoicePropertyRecord): number | null {
  if (p.rooms_edited) {
    return parseOptionalNumber(p.rooms);
  }
  return parseOptionalNumber(p.rooms ?? p.rooms_count ?? p.spreadsheet_details?.rooms);
}

export function resolvePropertyPrice(p: VoicePropertyRecord): number | null {
  if (p.price_edited) {
    return parseOptionalNumber(p.price);
  }
  const direct = parseOptionalNumber(p.price);
  if (direct !== null) return direct;
  return parseOptionalNumber(p.spreadsheet_details?.price_text);
}

export function resolvePropertyPricePeriod(p: VoicePropertyRecord): string | null {
  const parts = [p.price_period, p.spreadsheet_details?.price_text]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return parts.length > 0 ? parts.join(' ') : null;
}

export function resolvePropertyNotes(p: VoicePropertyRecord): string {
  return [p.notes, p.spreadsheet_details?.notes]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
}

export function getRiyadhShiftState(now: Date = new Date()): VoiceAiScheduleState {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh',
    weekday: 'short',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = hourRaw === 24 ? 0 : hourRaw;

  if (weekday === 'Fri' || hour < 10 || hour >= 23) {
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

export function getRiyadhDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function classifyPropertyPurpose(p: VoicePropertyRecord): {
  isSale: boolean;
  isRent: boolean;
  purpose: VoiceAiPurpose | 'BOTH' | 'UNSPECIFIED';
  purposeAr: string;
} {
  const mapPurposes = Array.isArray(p.map_purposes)
    ? p.map_purposes.map((item) => String(item).toUpperCase())
    : [];

  if (mapPurposes.includes('SALE') && mapPurposes.includes('RENT')) {
    return { isSale: true, isRent: true, purpose: 'BOTH', purposeAr: 'للبيع أو الإيجار' };
  }
  if (mapPurposes.includes('SALE')) {
    return { isSale: true, isRent: false, purpose: 'SALE', purposeAr: 'للبيع' };
  }
  if (mapPurposes.includes('RENT')) {
    return { isSale: false, isRent: true, purpose: 'RENT', purposeAr: 'للإيجار' };
  }

  const kind = String(p.property_kind || p.property_type || '').toUpperCase();
  if (kind === 'LAND') {
    return { isSale: true, isRent: false, purpose: 'SALE', purposeAr: 'للبيع' };
  }

  const txt = normAr(
    `${p.property_name || ''} ${p.building_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${resolvePropertyPricePeriod(p) || ''} ${resolvePropertyNotes(p)}`
  );
  const hasRent = /(ايجار|سنوي|شهري|يومي|مفروش|استديو|استوديو)/.test(txt);
  const hasSale = /(بيع|للبيع|تمليك)/.test(txt);

  if (hasSale && hasRent) {
    return { isSale: true, isRent: true, purpose: 'BOTH', purposeAr: 'للبيع أو الإيجار' };
  }
  if (hasRent) {
    return { isSale: false, isRent: true, purpose: 'RENT', purposeAr: 'للإيجار' };
  }
  if (hasSale) {
    return { isSale: true, isRent: false, purpose: 'SALE', purposeAr: 'للبيع' };
  }

  const price = resolvePropertyPrice(p) ?? 0;
  if (price > 0) {
    return price < 300_000
      ? { isSale: false, isRent: true, purpose: 'RENT', purposeAr: 'للإيجار' }
      : { isSale: true, isRent: false, purpose: 'SALE', purposeAr: 'للبيع' };
  }

  return { isSale: false, isRent: false, purpose: 'UNSPECIFIED', purposeAr: '' };
}

export function resolveSpokenPropertyKind(
  propertyKind?: string | null,
  propertyType?: string | null,
  propertyName?: string | null
): string {
  const combined = normAr(`${propertyKind || ''} ${propertyType || ''} ${propertyName || ''}`);
  if (/(استديو|استوديو|ستديو|studio)/.test(combined)) return 'استوديو';
  if (/(apartment|شقه|شقق)/.test(combined)) return 'شقة';
  if (/(villa|فيلا|فله|فلل)/.test(combined)) return 'فيلا';
  if (/(land|ارض|اراضي)/.test(combined)) return 'أرض';
  if (/(building|عماره|عماير)/.test(combined)) return 'عمارة';
  if (/(floor|دور|ادوار)/.test(combined)) return 'دور';
  if (/(showroom|معرض)/.test(combined)) return 'معرض';
  if (/(shop|محل|محلات)/.test(combined)) return 'محل تجاري';
  if (/(office|مكتب|مكاتب)/.test(combined)) return 'مكتب';
  if (/(kiosk|كشك)/.test(combined)) return 'كشك';
  if (/(food\s*truck|فود\s*ترك)/.test(combined)) return 'فود ترك';
  return 'عقار';
}

/**
 * Strips internal reference codes (e.g., "ZAD-19,20", "KR-12", "APT-201")
 * so property descriptions sound natural when read aloud by Arabic TTS.
 */
export function cleanTitleForSpeech(
  rawTitle?: string | null,
  propertyKind?: string | null,
  propertyType?: string | null
): string {
  const fallbackKind = resolveSpokenPropertyKind(propertyKind, propertyType, rawTitle);
  let text = String(rawTitle || '').trim();
  if (!text) return fallbackKind;

  // Remove parenthesized/bracketed code tags containing Latin letters or code digits
  text = text.replace(/[(\[{][^)\]}]*[A-Za-z0-9_-][^)\]}]*[)\]}]/g, ' ');

  // Remove internal alphanumeric reference codes like ZAD-19,20 / B-12 / A1-04 / APT 201 / #105
  text = text.replace(/\b[A-Za-z]{1,12}[\s\-_/.]*\d+(?:[\s,،\-_/]+\d+)*\b/g, ' ');
  text = text.replace(/#\s*[A-Za-z0-9\-_,]+/g, ' ');

  // Remove standalone Latin abbreviations/codes (e.g., ZAD, KR, VIP, REF)
  text = text.replace(/\b[A-Za-z]{2,12}\b/g, ' ');

  // Remove dangling numeric unit codes after separators (e.g., "— 201", "- 19,20")
  text = text.replace(/[—–\-|/:]+\s*\d+(?:[\s,،\-_/]+\d+)*\b/g, ' ');
  text = text.replace(/(?:^|\s)\d+(?:[,،\-_/]\d+)+(?=\s|$)/g, ' ');

  // Replace separators with spaces and collapse repeated whitespace
  text = text
    .replace(/[—–_|/*]+/g, ' ')
    .replace(/^\s*[,،.\-:]+\s*|\s*[,،.\-:]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Require meaningful Arabic wording; otherwise fall back to the clean spoken property kind
  const arabicLetters = text.match(/[\u0621-\u064A]/g) || [];
  if (arabicLetters.length < 3) {
    return fallbackKind;
  }

  // Avoid generic single-word labels like "مشروع" or "وحدة" alone
  const normalized = normAr(text);
  if (/^(عقار|وحده|مشروع|مبني|شقه|فيلا|ارض|عماره|دور|محل|مكتب|معرض)$/.test(normalized)) {
    return fallbackKind;
  }

  // If the cleaned title already mentions the property kind, return it directly; otherwise prefix kind
  const normKind = stripAl(normAr(fallbackKind.split(' ')[0]));
  if (normKind.length >= 2 && normalized.includes(normKind)) {
    return text;
  }

  return `${fallbackKind} في ${text}`;
}

export function formatPriceForSpeech(
  price?: number | null,
  pricePeriod?: string | null,
  purpose?: VoiceAiPurpose | 'BOTH' | 'UNSPECIFIED'
): string {
  if (!price || !Number.isFinite(price) || price <= 0) {
    return 'السعر عند التواصل';
  }

  const rounded = Math.round(price);
  let amountText: string;

  if (rounded >= 1_000_000) {
    const millions = Math.floor(rounded / 1_000_000);
    const remainderThousands = Math.round((rounded % 1_000_000) / 1_000);
    const millionWord = millions === 1 ? 'مليون' : millions === 2 ? 'مليونين' : `${millions} مليون`;
    if (remainderThousands === 0) {
      amountText = `${millionWord} ريال`;
    } else if (remainderThousands < 1000) {
      amountText = `${millionWord} و${remainderThousands} ألف ريال`;
    } else {
      amountText = `${millions + 1} مليون ريال`;
    }
  } else if (rounded >= 1_000 && rounded % 1_000 === 0) {
    const thousands = rounded / 1_000;
    amountText = `${thousands} ألف ريال`;
  } else {
    amountText = `${rounded} ريال`;
  }

  const periodNorm = normAr(String(pricePeriod || ''));
  let periodSuffix = '';
  if (/(سنوي|annual|year)/.test(periodNorm)) periodSuffix = ' في السنة';
  else if (/(شهري|month)/.test(periodNorm)) periodSuffix = ' في الشهر';
  else if (/(يومي|day|daily)/.test(periodNorm)) periodSuffix = ' في اليوم';
  else if (purpose === 'RENT' && rounded >= 10_000) periodSuffix = ' في السنة';

  return `${amountText}${periodSuffix}`;
}

function formatRoomsForSpeech(rooms: number | null): string {
  if (!rooms || rooms <= 0) return '';
  if (rooms === 1) return 'غرفة وحدة';
  if (rooms === 2) return 'غرفتين';
  if (rooms >= 3 && rooms <= 10) return `${rooms} غرف`;
  return `${rooms} غرفة`;
}

function formatLocationForSpeech(district?: string | null, city?: string | null): string {
  const cleanDistrict = (district || '').trim();
  const cleanCity = formatCityForSpeech(city);
  if (cleanDistrict && cleanCity) {
    const districtLabel = cleanDistrict.startsWith('حي ') ? cleanDistrict : `حي ${cleanDistrict}`;
    return `في ${districtLabel} ب${cleanCity}`;
  }
  if (cleanDistrict) {
    return cleanDistrict.startsWith('حي ') ? `في ${cleanDistrict}` : `في حي ${cleanDistrict}`;
  }
  if (cleanCity) {
    return `في ${cleanCity}`;
  }
  return '';
}

function describeMatchForSpeech(match: VoicePropertyMatch): string {
  const parts: string[] = [];
  const baseTitle = match.spoken_title;
  const purposePart = match.purpose_ar ? ` ${match.purpose_ar}` : '';
  parts.push(`${baseTitle}${purposePart}`.trim());

  const location = formatLocationForSpeech(match.district, match.city);
  if (location) {
    const normTitle = normAr(baseTitle);
    const normDistrict = match.district ? normalizeDistrictKey(match.district) : '';
    if (!normDistrict || !normTitle.includes(normDistrict)) {
      parts.push(location);
    }
  }

  const roomsText = formatRoomsForSpeech(match.rooms);
  if (roomsText) {
    parts.push(roomsText);
  }

  if (match.price && match.price > 0) {
    parts.push(`بسعر ${match.price_spoken}`);
  } else {
    parts.push('والسعر عند التواصل');
  }

  return parts.join('، ');
}

export function buildSpokenSummaryAr(
  matches: VoicePropertyMatch[],
  filters: VoiceSearchFilters,
  alternatives: VoicePropertyMatch[] = []
): string {
  if (matches.length === 0) {
    const purposeWord = filters.purpose === 'SALE' ? 'للبيع' : filters.purpose === 'RENT' ? 'للإيجار' : '';
    const loc = formatLocationForSpeech(filters.district, filters.city);
    const target = [purposeWord, loc].filter(Boolean).join(' ');

    if (alternatives.length > 0) {
      const altItems = alternatives
        .slice(0, 2)
        .map((m) => describeMatchForSpeech(m))
        .join('، وعندنا بعد ');
      if (target) {
        return `الحين ما عندي شي متاح بنفس المواصفات ${target}، بس عندي لك خيارات قريبة متاحة: ${altItems}. تحب تعرف تفاصيل أكثر عنها ولا أسجل طلبك لمستشارنا العقاري؟`;
      }
      return `ما لقيت شي مطابق تماماً لطلبك، بس عندي لك خيارات قريبة متاحة: ${altItems}. تحب تسمع تفاصيل أكثر ولا أسجل طلبك لمستشارنا؟`;
    }

    if (target) {
      return `الحين ما عندنا شي متاح بنفس المواصفات ${target}، بس ولا يهمك، تقدر تعطيني اسمك ورقم جوالك وأسجل طلبك عشان يتواصل معك مستشارنا العقاري أول ما يتوفر خيار يناسبك.`;
    }
    return 'ما لقيت خيار مطابق لطلبك الحين، بس ولا يهمك، قل لي وش الحي أو الميزانية اللي في بالك، أو عطني رقم جوالك ويتواصل معك مستشارنا العقاري.';
  }

  if (matches.length === 1) {
    return `عندي لك خيار مناسب الحين، ${describeMatchForSpeech(matches[0])}. تحب نرتب لك معاينة ولا نخلي مستشارنا العقاري يتواصل معك؟`;
  }

  const ordinals = ['الأول', 'الثاني', 'الثالث'];
  const items = matches
    .slice(0, 3)
    .map((m, idx) => `${ordinals[idx] || `رقم ${idx + 1}`} ${describeMatchForSpeech(m)}`)
    .join('، و');

  const countLabel = matches.length === 2 ? 'خيارين مناسبين' : `${Math.min(matches.length, 3)} خيارات مناسبة`;
  return `عندي لك ${countLabel} الحين، ${items}. وش اللي يناسبك منها أكثر، ولا تحب يتواصل معك مستشارنا للتفاصيل والمعاينة؟`;
}

function isPropertyUnavailable(p: VoicePropertyRecord, occupiedPropertyIds?: Set<string>): boolean {
  if (/(مباع|مؤجر|محجوز|sold|rented|archived|unavailable)/i.test(String(p.status || ''))) {
    return true;
  }
  if (occupiedPropertyIds && occupiedPropertyIds.has(p.id)) {
    const unitsCount = Number(p.units_count ?? 1);
    if (!Number.isFinite(unitsCount) || unitsCount <= 1) {
      return true;
    }
  }
  return false;
}

export function filterAndRankProperties(
  properties: VoicePropertyRecord[],
  filters: VoiceSearchFilters,
  options: VoiceSearchOptions = {}
): VoicePropertyMatch[] {
  const limit = Math.max(1, Math.min(filters.limit || 3, 5));
  const normDistrict = normalizeDistrictKey(filters.district);
  const normCityKey = normalizeCityKey(filters.city);
  const normCityRaw = filters.city ? stripAl(normAr(filters.city)) : '';
  const normType = filters.propertyType ? stripAl(normAr(filters.propertyType)) : '';
  const normQuery = filters.query ? normAr(filters.query) : '';

  const scored: VoicePropertyMatch[] = [];

  for (const p of properties) {
    if (isPropertyUnavailable(p, options.occupiedPropertyIds)) {
      continue;
    }

    const classification = classifyPropertyPurpose(p);

    // Strict SALE vs RENT separation
    if (filters.purpose === 'SALE' && !classification.isSale) continue;
    if (filters.purpose === 'RENT' && !classification.isRent) continue;

    const pDistrict = normalizeDistrictKey(p.district);
    const pCityKey = normalizeCityKey(p.city);
    const pCityRaw = stripAl(normAr(String(p.city || '')));
    const pAddress = normAr(String(p.address || ''));
    const pNotes = resolvePropertyNotes(p);
    const pPricePeriod = resolvePropertyPricePeriod(p);
    const pText = normAr(
      `${p.property_name || ''} ${p.building_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${p.property_use || ''} ${p.district || ''} ${p.city || ''} ${p.region || ''} ${p.address || ''} ${pPricePeriod || ''} ${pNotes}`
    );
    const pTextDistrictNorm = pText.replace(/اء(?=\s|$)/g, 'ا');
    const pKindAr = stripAl(normAr(resolveSpokenPropertyKind(p.property_kind, p.property_type, p.property_name)));
    const pRooms = resolvePropertyRooms(p);
    const pArea = Number(p.area ?? 0) || null;
    const pPrice = resolvePropertyPrice(p);

    let score = 10;

    // District filter (hard match if specified)
    if (normDistrict) {
      const districtHit =
        (pDistrict && (pDistrict === normDistrict || pDistrict.includes(normDistrict) || normDistrict.includes(pDistrict))) ||
        pAddress.replace(/اء(?=\s|$)/g, 'ا').includes(normDistrict) ||
        pTextDistrictNorm.includes(normDistrict);
      if (!districtHit) continue;
      score += pDistrict === normDistrict ? 40 : 30;
    }

    // City filter (hard match if specified, supports Arabic <-> English aliases)
    if (normCityKey) {
      const cityHit =
        (pCityKey && pCityKey === normCityKey) ||
        (pCityRaw && normCityRaw && (pCityRaw === normCityRaw || pCityRaw.includes(normCityRaw) || normCityRaw.includes(pCityRaw))) ||
        (normCityRaw && (pAddress.includes(normCityRaw) || pText.includes(normCityRaw))) ||
        pText.includes(normCityKey);
      if (!cityHit) continue;
      score += 20;
    }

    // Property type filter (hard match if specified)
    if (normType) {
      const wantedKindAr = stripAl(normAr(resolveSpokenPropertyKind(filters.propertyType, filters.propertyType, filters.propertyType)));
      const typeHit =
        pText.includes(normType) ||
        (wantedKindAr !== 'عقار' && (pKindAr === wantedKindAr || pText.includes(wantedKindAr)));
      if (!typeHit) continue;
      score += 25;
    }

    // Rooms filter
    if (filters.rooms && filters.rooms > 0) {
      if (pRooms) {
        if (pRooms === filters.rooms) score += 15;
        else if (Math.abs(pRooms - filters.rooms) === 1) score += 8;
        else continue;
      }
    }

    // Budget filters (allow up to 15% tolerance above maxPrice with lower score)
    if (filters.maxPrice && filters.maxPrice > 0 && pPrice) {
      if (pPrice <= filters.maxPrice) {
        score += 15;
      } else if (pPrice <= filters.maxPrice * 1.15) {
        score += 5;
      } else {
        continue;
      }
    }
    if (filters.minPrice && filters.minPrice > 0 && pPrice) {
      if (pPrice >= filters.minPrice) {
        score += 10;
      } else if (pPrice >= filters.minPrice * 0.85) {
        score += 3;
      } else {
        continue;
      }
    }

    // Free-text query filter
    if (normQuery) {
      const tokens = normQuery
        .split(/\s+/)
        .map((t) => stripAl(t))
        .filter((t) => t.length >= 2);
      const hitCount = tokens.filter((t) => pTextDistrictNorm.includes(t.replace(/اء$/, 'ا'))).length;
      if (tokens.length > 0 && hitCount === 0) continue;
      score += hitCount * 10;
    }

    // Prefer listings with explicit price and rooms
    if (pPrice) score += 5;
    if (pRooms) score += 3;

    const spokenTitle = cleanTitleForSpeech(p.property_name, p.property_kind, p.property_type);
    const effectivePurpose =
      filters.purpose && classification.purpose === 'BOTH' ? filters.purpose : classification.purpose;
    const effectivePurposeAr =
      effectivePurpose === 'SALE'
        ? 'للبيع'
        : effectivePurpose === 'RENT'
        ? 'للإيجار'
        : classification.purposeAr;

    scored.push({
      id: p.id,
      title: p.property_name || spokenTitle,
      spoken_title: spokenTitle,
      purpose: effectivePurpose,
      purpose_ar: effectivePurposeAr,
      property_type: resolveSpokenPropertyKind(p.property_kind, p.property_type, p.property_name),
      city: p.city ? formatCityForSpeech(p.city) : null,
      district: p.district || null,
      rooms: pRooms,
      area: pArea,
      price: pPrice,
      price_spoken: formatPriceForSpeech(pPrice, pPricePeriod, effectivePurpose),
      score,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || (a.price ?? Number.MAX_SAFE_INTEGER) - (b.price ?? Number.MAX_SAFE_INTEGER))
    .slice(0, limit);
}

/**
 * When strict filtering returns 0 matches, suggests up to 2–3 real ERP alternatives
 * while strictly preserving SALE vs RENT separation (and city if available).
 */
export function findAlternativeProperties(
  properties: VoicePropertyRecord[],
  filters: VoiceSearchFilters,
  options: VoiceSearchOptions = {}
): VoicePropertyMatch[] {
  const hasNarrowFilters = Boolean(
    filters.district || filters.propertyType || filters.rooms || filters.maxPrice || filters.minPrice || filters.query
  );
  if (!hasNarrowFilters) return [];

  // First try same purpose + same city + same property type (relaxing district/budget/rooms)
  if (filters.city && filters.propertyType) {
    const sameTypeInCity = filterAndRankProperties(
      properties,
      { purpose: filters.purpose, city: filters.city, propertyType: filters.propertyType, limit: 3 },
      options
    );
    if (sameTypeInCity.length > 0) return sameTypeInCity;
  }

  // Next try same purpose + same city (relaxing district/type/budget/rooms)
  if (filters.city) {
    const sameCity = filterAndRankProperties(
      properties,
      { purpose: filters.purpose, city: filters.city, limit: 3 },
      options
    );
    if (sameCity.length > 0) return sameCity;
  }

  // Next try same purpose + same propertyType across catalog
  if (filters.propertyType) {
    const sameType = filterAndRankProperties(
      properties,
      { purpose: filters.purpose, propertyType: filters.propertyType, limit: 3 },
      options
    );
    if (sameType.length > 0) return sameType;
  }

  // Finally same purpose across catalog
  return filterAndRankProperties(
    properties,
    { purpose: filters.purpose, limit: 3 },
    options
  );
}

/**
 * Collects distinct available district names in the ERP for the requested purpose/city,
 * so the Voice AI can guide callers to neighborhoods that actually have inventory.
 */
export function collectAvailableDistricts(
  properties: VoicePropertyRecord[],
  filters: VoiceSearchFilters,
  options: VoiceSearchOptions = {}
): string[] {
  const normCityKey = normalizeCityKey(filters.city);
  const seen = new Map<string, string>();

  for (const p of properties) {
    if (isPropertyUnavailable(p, options.occupiedPropertyIds)) continue;
    const classification = classifyPropertyPurpose(p);
    if (filters.purpose === 'SALE' && !classification.isSale) continue;
    if (filters.purpose === 'RENT' && !classification.isRent) continue;
    if (normCityKey && normalizeCityKey(p.city) !== normCityKey) continue;

    const district = (p.district || '').trim();
    if (!district) continue;
    const key = normalizeDistrictKey(district);
    if (key && !seen.has(key)) {
      seen.set(key, district);
      if (seen.size >= 8) break;
    }
  }

  return Array.from(seen.values());
}
