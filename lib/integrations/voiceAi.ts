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

export interface VoicePropertyRecord {
  id: string;
  property_name?: string | null;
  property_type?: string | null;
  property_kind?: string | null;
  city?: string | null;
  district?: string | null;
  address?: string | null;
  price?: number | string | null;
  price_period?: string | null;
  rooms?: number | string | null;
  rooms_count?: number | string | null;
  area?: number | string | null;
  status?: string | null;
  notes?: string | null;
  map_purposes?: string[] | null;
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

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Verifies LiveKit / Voice AI tool requests against VOICE_AI_SECRET.
 * Accepts Authorization: Bearer <secret>, x-voice-ai-secret header, or ?token=<secret>.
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
    const headerSecret = (req.headers.get('x-voice-ai-secret') || '').trim();
    if (headerSecret) candidate = headerSecret;
  }

  if (!candidate) {
    try {
      const url = new URL(req.url);
      const queryToken = (url.searchParams.get('token') || '').trim();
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

export function normAr(text: string): string {
  return (text || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .toLowerCase()
    .trim();
}

export function stripAl(word: string): string {
  return word.startsWith('ال') && word.length > 3 ? word.slice(2) : word;
}

export function normalizePurposeInput(value?: string | null): VoiceAiPurpose | null {
  const n = normAr(String(value || ''));
  if (!n) return null;
  if (/(^|[\s_-])(sale|buy|purchase|own|ownership)([\s_-]|$)/.test(n) || /(بيع|للبيع|شراء|تمليك|مشتري)/.test(n)) {
    return 'SALE';
  }
  if (/(^|[\s_-])(rent|rental|lease)([\s_-]|$)/.test(n) || /(ايجار|للايجار|استئجار|اجار|مستاجر|شهري|سنوي|يومي)/.test(n)) {
    return 'RENT';
  }
  return null;
}

export function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const cleaned = normAr(value).replace(/[,،\s]/g, '');
    if (!cleaned) return null;
    const million = cleaned.match(/^(\d+(?:\.\d+)?)مليون$/);
    if (million) return Math.round(parseFloat(million[1]) * 1_000_000);
    const thousand = cleaned.match(/^(\d+(?:\.\d+)?)(الف|الاف|k)$/);
    if (thousand) return Math.round(parseFloat(thousand[1]) * 1_000);
    const num = Number(cleaned.replace(/[^\d.]/g, ''));
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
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
    `${p.property_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${p.price_period || ''} ${p.notes || ''}`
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

  const price = Number(p.price ?? 0);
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
  if (/(سنوي|annual|year)/.test(periodNorm)) periodSuffix = ' سنوياً';
  else if (/(شهري|month)/.test(periodNorm)) periodSuffix = ' شهرياً';
  else if (/(يومي|day|daily)/.test(periodNorm)) periodSuffix = ' يومياً';
  else if (purpose === 'RENT' && rounded >= 10_000) periodSuffix = ' سنوياً';

  return `${amountText}${periodSuffix}`;
}

function formatRoomsForSpeech(rooms: number | null): string {
  if (!rooms || rooms <= 0) return '';
  if (rooms === 1) return 'غرفة واحدة';
  if (rooms === 2) return 'غرفتين';
  if (rooms >= 3 && rooms <= 10) return `${rooms} غرف`;
  return `${rooms} غرفة`;
}

function formatLocationForSpeech(district?: string | null, city?: string | null): string {
  const cleanDistrict = (district || '').trim();
  const cleanCity = (city || '').trim();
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
    const normDistrict = match.district ? stripAl(normAr(match.district)) : '';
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
  filters: VoiceSearchFilters
): string {
  if (matches.length === 0) {
    const purposeWord = filters.purpose === 'SALE' ? 'للبيع' : filters.purpose === 'RENT' ? 'للإيجار' : '';
    const loc = formatLocationForSpeech(filters.district, filters.city);
    const target = [purposeWord, loc].filter(Boolean).join(' ');
    if (target) {
      return `حالياً ما عندنا عقار مطابق تماماً ${target} بنفس المواصفات، لكن نقدر نبحث لك في الأحياء القريبة أو نسجل طلبك ليتواصل معك المستشار العقاري فور توفر خيار مناسب.`;
    }
    return 'حالياً ما لقيت عقار مطابق تماماً لهذا الطلب، تقدر تحدد لي الحي أو الميزانية التقريبية أو أسجل بياناتك ليتواصل معك مستشارنا العقاري؟';
  }

  if (matches.length === 1) {
    return `عندنا خيار متاح حالياً: ${describeMatchForSpeech(matches[0])}. تحب أرتب لك معاينة أو يتواصل معك المستشار العقاري؟`;
  }

  const ordinals = ['الأول', 'الثاني', 'الثالث'];
  const items = matches
    .slice(0, 3)
    .map((m, idx) => `${ordinals[idx] || `رقم ${idx + 1}`}: ${describeMatchForSpeech(m)}`)
    .join('؛ و');

  const countLabel = matches.length === 2 ? 'خيارين متاحين' : `${Math.min(matches.length, 3)} خيارات متاحة`;
  return `عندنا ${countLabel} حالياً: ${items}. أي خيار يناسبك أكثر، أو تحب يتواصل معك مستشارنا للتفاصيل والمعاينة؟`;
}

export function filterAndRankProperties(
  properties: VoicePropertyRecord[],
  filters: VoiceSearchFilters
): VoicePropertyMatch[] {
  const limit = Math.max(1, Math.min(filters.limit || 3, 5));
  const normDistrict = filters.district ? stripAl(normAr(filters.district)) : '';
  const normCity = filters.city ? stripAl(normAr(filters.city)) : '';
  const normType = filters.propertyType ? stripAl(normAr(filters.propertyType)) : '';
  const normQuery = filters.query ? normAr(filters.query) : '';

  const scored: VoicePropertyMatch[] = [];

  for (const p of properties) {
    // Skip unavailable listings
    if (/(مباع|مؤجر|محجوز|sold|rented|archived|unavailable)/i.test(String(p.status || ''))) {
      continue;
    }

    const classification = classifyPropertyPurpose(p);

    // Strict SALE vs RENT separation
    if (filters.purpose === 'SALE' && !classification.isSale) continue;
    if (filters.purpose === 'RENT' && !classification.isRent) continue;

    const pDistrict = stripAl(normAr(String(p.district || '')));
    const pCity = stripAl(normAr(String(p.city || '')));
    const pAddress = normAr(String(p.address || ''));
    const pText = normAr(
      `${p.property_name || ''} ${p.property_type || ''} ${p.property_kind || ''} ${p.district || ''} ${p.city || ''} ${p.address || ''} ${p.notes || ''}`
    );
    const pKindAr = stripAl(normAr(resolveSpokenPropertyKind(p.property_kind, p.property_type, p.property_name)));
    const pRooms = Number(p.rooms ?? p.rooms_count ?? 0) || null;
    const pArea = Number(p.area ?? 0) || null;
    const pPrice = Number(p.price ?? 0) || null;

    let score = 10;

    // District filter (hard match if specified)
    if (normDistrict) {
      const districtHit =
        (pDistrict && (pDistrict === normDistrict || pDistrict.includes(normDistrict) || normDistrict.includes(pDistrict))) ||
        pAddress.includes(normDistrict) ||
        pText.includes(normDistrict);
      if (!districtHit) continue;
      score += pDistrict === normDistrict ? 40 : 30;
    }

    // City filter (hard match if specified)
    if (normCity) {
      const cityHit =
        (pCity && (pCity === normCity || pCity.includes(normCity) || normCity.includes(pCity))) ||
        pAddress.includes(normCity) ||
        pText.includes(normCity);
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
      const hitCount = tokens.filter((t) => pText.includes(t)).length;
      if (tokens.length > 0 && hitCount === 0) continue;
      score += hitCount * 10;
    }

    // Prefer listings with explicit price
    if (pPrice) score += 5;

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
      city: p.city || null,
      district: p.district || null,
      rooms: pRooms,
      area: pArea,
      price: pPrice,
      price_spoken: formatPriceForSpeech(pPrice, p.price_period, effectivePurpose),
      score,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || (a.price ?? Number.MAX_SAFE_INTEGER) - (b.price ?? Number.MAX_SAFE_INTEGER))
    .slice(0, limit);
}
