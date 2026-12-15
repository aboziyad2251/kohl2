import { canonicalSaudiPhone, normalizeSaudiPhone } from '@/lib/phone';
'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Check,
  Copy,
  ExternalLink,
  FileText,
  MapPin,
  Phone,
  Printer,
  RefreshCw,
  Search,
  Share2,
  User,
  X,
} from 'lucide-react';
import { portalRequest } from '@/lib/portal/client';
import { useData } from '@/context/DataContext';

interface HatifContact {
  id: string;
  name: string;
  phone: string;
  canonical_phone: string;
  channel: string;
  is_hatif: boolean;
  last_activity_at: string;
  linked_property_id?: string | null;
  preferred_city?: string | null;
  preferred_district?: string | null;
  preferred_property_type?: string | null;
  budget_max?: number | null;
  notes?: string | null;
}

interface PropertyItem {
  id: string;
  property_name: string | null;
  property_code: string | null;
  license_number: string | null;
  property_type: string | null;
  property_kind: string | null;
  city: string | null;
  district: string | null;
  address: string | null;
  price: number | string | null;
  price_period: string | null;
  rooms: number | null;
  rooms_count: number | null;
  lounges: number | null;
  bathrooms: number | null;
  unit_number: string | null;
  building_name: string | null;
  latitude: number | null;
  longitude: number | null;
  map_purposes: string[] | null;
  status: string | null;
  notes: string | null;
  spreadsheet_details: Record<string, unknown> | null;
}

function normAr(val: string): string {
  return (val || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLowerCase()
    .trim();
}

function normalizeWhatsAppPhone(raw: string): string {
  const d = normAr(raw).replace(/\D/g, '');
  if (/^009665\d{8}$/.test(d)) return d.slice(2);
  if (/^9665\d{8}$/.test(d)) return d;
  if (/^05\d{8}$/.test(d)) return '966' + d.slice(1);
  if (/^5\d{8}$/.test(d)) return '966' + d;
  return d;
}

function parseGoogleMapsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase();
    const validHost =
      host === 'maps.google.com' ||
      host === 'www.google.com' ||
      host === 'google.com' ||
      host === 'maps.app.goo.gl' ||
      host === 'goo.gl' ||
      host.endsWith('.google.com') ||
      host.endsWith('.google.com.sa');
    return validHost ? u.toString() : null;
  } catch {
    return null;
  }
}

export default function PropertyViewingPage() {
  const dataCtx = useData() as Record<string, any>;
  const DRAFT_KEY = 'kohl:property-viewing:draft:v1';

  const [postDecisionStatus, setPostDecisionStatus] = useState<'بانتظار القرار' | 'مهتم / جاد' | 'تم الحجز / الاتفاق' | 'مرفوض / غير مناسب' | 'تأجيل / متابعة'>('بانتظار القرار');
  const [viewingRating, setViewingRating] = useState<number>(4);
  const [decisionNotes, setDecisionNotes] = useState<string>('');
  const [extraViewingInfo, setExtraViewingInfo] = useState<string>('');
  const [previousViewings, setPreviousViewings] = useState<Array<{ id: string; date: string; status: string; outcome: string; rating?: number; decisionNote?: string }>>([]);

  const [hydrated, setHydrated] = useState(false);
  const [apiContacts, setApiContacts] = useState<HatifContact[]>([]);
  const [apiProperties, setApiProperties] = useState<PropertyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Form fields
  const [clientName, setClientName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [address, setAddress] = useState('');
  const [mapsUrl, setMapsUrl] = useState('');

  // Property fields
  const [propertyMode, setPropertyMode] = useState<'database' | 'manual'>('database');
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [propertySearch, setPropertySearch] = useState('');
  const [propertyType, setPropertyType] = useState('');
  const [district, setDistrict] = useState('');
  const [area, setArea] = useState('');
  const [price, setPrice] = useState('');
  const [unitOrAdNumber, setUnitOrAdNumber] = useState('');
  const [notes, setNotes] = useState('');

  // Hatif dropdown state
  const [hatifOpen, setHatifOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const loadSources = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await portalRequest<{ contacts: HatifContact[]; properties: PropertyItem[] }>(
        '/api/property-viewing/sources'
      );
      setApiContacts(res.contacts || []);
      setApiProperties(res.properties || []);
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'تعذر تحميل بيانات هاتف والعقارات');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSources();
  }, []);

  const properties = useMemo<PropertyItem[]>(() => {
    const map = new Map<string, PropertyItem>();
    for (const pr of apiProperties) map.set(pr.id, pr);
    for (const pr of (dataCtx?.properties || [])) {
      if (pr?.id && !map.has(pr.id)) {
        map.set(pr.id, { ...pr, property_name: pr.property_name || pr.title || null });
      }
    }
    return Array.from(map.values());
  }, [apiProperties, dataCtx?.properties]);

  const contacts = useMemo<HatifContact[]>(() => {
    const map = new Map<string, HatifContact>();
    const canon = (raw: string) => {
      const d = normAr(raw).replace(/\D/g, '');
      if (/^009665\d{8}$/.test(d)) return d.slice(2);
      if (/^9665\d{8}$/.test(d)) return d;
      if (/^05\d{8}$/.test(d)) return '966' + d.slice(1);
      if (/^5\d{8}$/.test(d)) return '966' + d;
      return d;
    };
    const add = (c: HatifContact) => {
      const k = canon(c.canonical_phone || c.phone);
      if (!k || k.length < 8) return;
      if (!map.has(k)) map.set(k, { ...c, canonical_phone: k });
    };
    for (const c of apiContacts) add(c);
    for (const l of (dataCtx?.crmLeads || [])) {
      if (l?.phone) add({ id: l.id, name: l.name || l.phone, phone: l.phone, canonical_phone: canon(l.phone), channel: l.source === 'PHONE' ? 'مكالمة هاتف' : l.source === 'WHATSAPP' ? 'واتساب هاتف' : 'عميل CRM', is_hatif: true, last_activity_at: l.created_at || '', preferred_city: l.preferred_city, preferred_district: l.preferred_district, preferred_property_type: l.preferred_property_type, budget_max: l.budget_max, notes: l.notes });
    }
    for (const t of (dataCtx?.tenants || [])) {
      if (t?.phone) add({ id: `ctx-t-${t.id}`, name: t.name || t.phone, phone: t.phone, canonical_phone: canon(t.phone), channel: 'مستأجر', is_hatif: false, last_activity_at: t.created_at || '', notes: t.notes });
    }
    for (const lr of (dataCtx?.lessors || [])) {
      if (lr?.phone) add({ id: `ctx-l-${lr.id}`, name: lr.name || lr.phone, phone: lr.phone, canonical_phone: canon(lr.phone), channel: 'مالك', is_hatif: false, last_activity_at: lr.created_at || '' });
    }
    for (const ct of (dataCtx?.contracts || [])) {
      if (ct?.tenant_phone) add({ id: `ctx-c-${ct.id}`, name: ct.tenant_name || ct.tenant_phone, phone: ct.tenant_phone, canonical_phone: canon(ct.tenant_phone), channel: 'عقد إيجار', is_hatif: false, last_activity_at: ct.created_at || '', linked_property_id: ct.property_id, budget_max: ct.rent_amount });
    }
    return Array.from(map.values());
  }, [apiContacts, dataCtx?.crmLeads, dataCtx?.tenants, dataCtx?.lessors, dataCtx?.contracts]);

  // Restore saved draft when returning from another page
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (typeof d.clientName === 'string') setClientName(d.clientName);
        if (typeof d.phoneNumber === 'string') setPhoneNumber(d.phoneNumber);
        if (typeof d.address === 'string') setAddress(d.address);
        if (typeof d.mapsUrl === 'string') setMapsUrl(d.mapsUrl);
        if (d.propertyMode === 'database' || d.propertyMode === 'manual') setPropertyMode(d.propertyMode);
        if (typeof d.selectedPropertyId === 'string') setSelectedPropertyId(d.selectedPropertyId);
        if (typeof d.propertyType === 'string') setPropertyType(d.propertyType);
        if (typeof d.district === 'string') setDistrict(d.district);
        if (typeof d.area === 'string') setArea(d.area);
        if (typeof d.price === 'string') setPrice(d.price);
        if (typeof d.unitOrAdNumber === 'string') setUnitOrAdNumber(d.unitOrAdNumber);
        if (typeof d.notes === 'string') setNotes(d.notes);
      }
    } catch {}
    setHydrated(true);
  }, []);

  // Auto-save draft on every change
  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify({
        clientName, phoneNumber, address, mapsUrl, propertyMode,
        selectedPropertyId, propertyType, district, area, price, unitOrAdNumber, notes,
      }));
    } catch {}
  }, [hydrated, clientName, phoneNumber, address, mapsUrl, propertyMode, selectedPropertyId, propertyType, district, area, price, unitOrAdNumber, notes]);

  const handleClearDraft = () => {
    setClientName(''); setPhoneNumber(''); setAddress(''); setMapsUrl('');
    setSelectedPropertyId(''); setPropertyType(''); setDistrict('');
    setArea(''); setPrice(''); setUnitOrAdNumber(''); setNotes('');
    try { window.localStorage.removeItem(DRAFT_KEY); } catch {}
  };


  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setHatifOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);
  const corePhoneDigits = (raw: string) => {
    let d = normAr(raw).replace(/\D/g, '');
    if (d.startsWith('00966')) d = d.slice(5);
    else if (d.startsWith('966')) d = d.slice(3);
    if (d.startsWith('0')) d = d.slice(1);
    return d;
  };

  const filteredContacts = useMemo(() => {
    const q = normAr(phoneNumber);
    if (!q) return contacts.slice(0, 80);
    const digits = q.replace(/\D/g, '');
    const coreQ = corePhoneDigits(q);
    return contacts
      .filter((c) => {
        const nameHit = normAr(c.name).includes(q) || normAr(c.channel).includes(q);
        const cCore = corePhoneDigits(c.canonical_phone || c.phone);
        const phoneHit =
          (digits ? c.canonical_phone.includes(digits) || normAr(c.phone).includes(digits) : false) ||
          (coreQ.length >= 3 ? cCore.includes(coreQ) : false);
        return nameHit || phoneHit;
      })
      .slice(0, 80);
  }, [contacts, phoneNumber]);

  const filteredProperties = useMemo(() => {
    const q = normAr(propertySearch);
    if (!q) return properties;
    return properties.filter((p) =>
      normAr(
        `${p.property_name || ''} ${p.district || ''} ${p.city || ''} ${p.property_code || ''} ${p.license_number || ''} ${p.unit_number || ''}`
      ).includes(q)
    );
  }, [properties, propertySearch]);

  const validMapsUrl = useMemo(() => parseGoogleMapsUrl(mapsUrl), [mapsUrl]);

  const selectHatifContact = (c: HatifContact) => {
    setPhoneNumber(c.phone || `+${c.canonical_phone}`);
    if (c.name) setClientName(c.name);
    if (c.linked_property_id && properties.some((pr) => pr.id === c.linked_property_id)) {
      setPropertyMode('database');
      selectDatabaseProperty(c.linked_property_id);
    } else {
      const loc = [c.preferred_city, c.preferred_district].filter(Boolean).join(' - ');
      if (loc && !district.trim()) setDistrict(loc);
      if (loc && !address.trim()) setAddress(loc);
      if (c.preferred_property_type && !propertyType.trim()) setPropertyType(c.preferred_property_type);
      if (c.budget_max && Number(c.budget_max) > 0 && !price.trim()) {
        setPrice(`${Number(c.budget_max).toLocaleString('en-US')} ر.س`);
      }
      if (c.notes && !notes.trim()) setNotes(c.notes);
    }
    setHatifOpen(false);
  };

  const selectDatabaseProperty = (propId: string) => {
    setSelectedPropertyId(propId);
    const p = properties.find((item) => item.id === propId);
    if (!p) return;

    const kindMap: Record<string, string> = {
      APARTMENT: 'شقة',
      VILLA: 'فيلا',
      LAND: 'أرض',
      BUILDING: 'عمارة',
      OFFICE: 'مكتب',
      SHOP: 'محل تجاري',
      FLOOR: 'دور',
    };
    const kindLabel = kindMap[String(p.property_kind || '').toUpperCase()] || p.property_kind || p.property_type || '';
    const purposes = Array.isArray(p.map_purposes) ? p.map_purposes : [];
    const purposeAr = purposes.includes('SALE') && purposes.includes('RENT')
      ? 'بيع وإيجار'
      : purposes.includes('SALE')
      ? 'للبيع'
      : purposes.includes('RENT')
      ? 'للإيجار'
      : '';

    setPropertyType([kindLabel, purposeAr].filter(Boolean).join(' - ') || p.property_name || '');
    setDistrict([p.city, p.district].filter(Boolean).join(' - '));
    const fullAddr = [p.city, p.district, p.address].filter(Boolean).join('، ');
    if (fullAddr) setAddress(fullAddr);

    const sheet = p.spreadsheet_details || {};
    const areaVal = sheet.area ?? sheet.land_area ?? '';
    setArea(areaVal ? String(areaVal) : '');

    const numPrice = Number(p.price || 0);
    setPrice(
      numPrice > 0
        ? `${numPrice.toLocaleString('en-US')} ر.س${p.price_period ? ` (${p.price_period})` : ''}`
        : ''
    );
    setUnitOrAdNumber(p.unit_number || p.license_number || p.property_code || '');

    const specParts: string[] = [];
    if (p.property_name) specParts.push(p.property_name);
    const rooms = p.rooms ?? p.rooms_count;
    if (rooms) specParts.push(`الغرف: ${rooms}`);
    if (p.lounges) specParts.push(`الصالات: ${p.lounges}`);
    if (p.bathrooms) specParts.push(`دورات المياه: ${p.bathrooms}`);
    if (p.notes) specParts.push(p.notes);
    setNotes(specParts.join(' | '));

    if (p.latitude && p.longitude && !mapsUrl.trim()) {
      setMapsUrl(`https://www.google.com/maps?q=${p.latitude},${p.longitude}`);
    }
  };

  const buildWhatsAppSummary = () => {
    const lines = [
      '🏡 *بطاقة معاينة عقار — شركة كحل العقارية*',
      '━━━━━━━━━━━━━━━',
      clientName ? `👤 *العميل:* ${clientName}` : null,
      phoneNumber ? `📱 *الجوال:* ${phoneNumber}` : null,
      propertyType ? `🏢 *نوع العقار:* ${propertyType}` : null,
      district ? `📍 *الحي / المدينة:* ${district}` : null,
      area ? `📐 *المساحة:* ${area}` : null,
      price ? `💰 *السعر:* ${price}` : null,
      unitOrAdNumber ? `🔖 *رقم الوحدة / الإعلان:* ${unitOrAdNumber}` : null,
      address ? `🗺️ *العنوان:* ${address}` : null,
      notes ? `📝 *ملاحظات:* ${notes}` : null,
      validMapsUrl ? `\n📌 *الموقع على خرائط قوقل (اضغط للاتجاهات):*\n${validMapsUrl}` : null,
      '\nنسعد بخدمتكم — *شركة كحل العقارية*',
    ].filter(Boolean);
    return lines.join('\n');
  };

  const handleWhatsAppShare = () => {
    const text = buildWhatsAppSummary();
    const waPhone = normalizeWhatsAppPhone(phoneNumber);
    const url = waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(buildWhatsAppSummary());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const todayFormatted = new Intl.DateTimeFormat('ar-SA', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date());

  const qrImageUrl = validMapsUrl
    ? `https://api.qrserver.com/v1/create-qr-code/?size=160x160&margin=4&data=${encodeURIComponent(validMapsUrl)}`
    : '';
  
      {/* قائمة المعاينات السابقة */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3" dir="rtl">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">قائمة المعاينات السابقة</h3>
          <button
            type="button"
            onClick={() =>
              setPreviousViewings((prev) => [
                {
                  id: String(Date.now()),
                  date: new Date().toISOString().slice(0, 10),
                  status: postDecisionStatus,
                  outcome: extraViewingInfo.trim() || decisionNotes.trim() || `تقييم ${viewingRating}/5 — ${postDecisionStatus}`,
                  rating: viewingRating,
                  decisionNote: decisionNotes.trim(),
                },
                ...prev,
              ])
            }
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            إضافة المعاينة الحالية إلى السجل
          </button>
        </div>
        {previousViewings.length === 0 ? (
          <p className="text-xs text-slate-500">لا توجد معاينات سابقة مسجلة بعد لهذا العميل أو العقار.</p>
        ) : (
          <div className="divide-y divide-slate-100 text-xs">
            {previousViewings.map((item) => (
              <div key={item.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">{item.date}</span>
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-800 border border-amber-200">{item.status}</span>
                <span className="text-slate-600 flex-1 min-w-[180px]">{item.outcome}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ما بعد المعاينة والقرار + معلومات إضافية للمعاينة */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3" dir="rtl">
        <h3 className="text-sm font-bold text-slate-900">ما بعد المعاينة والقرار</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">حالة القرار</span>
            <select
              value={postDecisionStatus}
              onChange={(e) => setPostDecisionStatus(e.target.value as typeof postDecisionStatus)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-slate-900"
            >
              <option value="بانتظار القرار">بانتظار القرار</option>
              <option value="مهتم / جاد">مهتم / جاد</option>
              <option value="تم الحجز / الاتفاق">تم الحجز / الاتفاق</option>
              <option value="مرفوض / غير مناسب">مرفوض / غير مناسب</option>
              <option value="تأجيل / متابعة">تأجيل / متابعة</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">تقييم المعاينة (1 - 5)</span>
            <select
              value={viewingRating}
              onChange={(e) => setViewingRating(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-slate-900"
            >
              <option value={5}>5 / 5 — ممتاز جداً</option>
              <option value={4}>4 / 5 — جيد جداً</option>
              <option value={3}>3 / 5 — مقبول / متوسط</option>
              <option value={2}>2 / 5 — ضعيف</option>
              <option value={1}>1 / 5 — غير مناسب</option>
            </select>
          </label>
        </div>
        <label className="block space-y-1 text-xs">
          <span className="font-semibold text-slate-700">ملاحظات القرار</span>
          <textarea
            rows={2}
            value={decisionNotes}
            onChange={(e) => setDecisionNotes(e.target.value)}
            placeholder="اذكر تفاصيل قرار العميل أو شروط التفاوض أو سبب الرفض..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-slate-900"
          />
        </label>
        <label className="block space-y-1 text-xs">
          <span className="font-semibold text-slate-700">معلومات إضافية للمعاينة</span>
          <textarea
            rows={3}
            value={extraViewingInfo}
            onChange={(e) => setExtraViewingInfo(e.target.value)}
            placeholder="تفاصيل المكالمة أو الملاحظات الميدانية كما وردت في هاتف..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-slate-900"
          />
        </label>
      </section>

return (
    <div dir="rtl" className="min-h-screen space-y-6 pb-12">
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 10mm; }
          html, body {
            background: #ffffff !important;
            color: #0f172a !important;
            margin: 0 !important;
            padding: 0 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          aside, nav, header, footer, .no-print {
            display: none !important;
          }
          main, #__next {
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            max-width: 100% !important;
            background: #ffffff !important;
          }
          .print-sheet {
            display: block !important;
            box-shadow: none !important;
            border: 1.5px solid #cbd5e1 !important;
            margin: 0 !important;
            width: 100% !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>

      {/* Top Action Bar (Hidden on Print) */}
      <div className="no-print flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <MapPin className="w-5 h-5 text-amber-400" />
            <span>معاينة العقار</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            إعداد بطاقة معاينة احترافية مع سحب أرقام العملاء من «هاتف» ورابط موقع قوقل القابل للنقر في ملف PDF
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadSources}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث أرقام هاتف</span>
          </button>
          <button
            type="button"
            onClick={handleClearDraft}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition"
          >
            <X className="w-3.5 h-3.5" />
            <span>مسح النموذج</span>
          </button>
          <button
            type="button"
            onClick={handleCopySummary}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'تم النسخ' : 'نسخ الملخص'}</span>
          </button>
          <button
            type="button"
            onClick={handleWhatsAppShare}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white transition"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>مشاركة عبر واتساب</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 transition"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة / حفظ PDF</span>
          </button>
        </div>
      </div>

      {loadError && (
        <div className="no-print rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
          {loadError}
        </div>
      )}

      {/* Workspace Grid: Left = Form (no-print), Right = Live A4 Printable Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Form Panel */}
        <div className="no-print xl:col-span-6 space-y-5 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
          {/* Section 1 & 2: Client & Hatif Phone Autocomplete */}
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-amber-400 flex items-center gap-2 border-b border-slate-800 pb-2">
              <User className="w-4 h-4" />
              <span>بيانات العميل / المعاين (مرتبط بهاتف)</span>
            </h2>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                اختيار سريع من عملاء CRM / هاتف ({contacts.length} رقم متاح)
              </label>
              <select
                value=""
                onChange={(e) => {
                  const found = contacts.find((c) => c.id === e.target.value);
                  if (found) selectHatifContact(found);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
              >
                <option value="">— اختر عميلاً من الـ CRM أو هاتف لتعبئة بياناته تلقائياً ({contacts.length}) —</option>
                {contacts.slice(0, 300).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.phone || `+${c.canonical_phone}`} ({c.channel})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Searchable Hatif Phone Input */}
              <div className="relative" ref={dropdownRef}>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  رقم الجوال (بحث من هاتف أو إدخال يدوي)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    dir="ltr"
                    value={phoneNumber}
                    onFocus={() => setHatifOpen(true)}
                    onChange={(e) => {
                      setPhoneNumber(e.target.value);
                      setHatifOpen(true);
                    }}
                    placeholder="05XXXXXXXX أو ابحث بالاسم"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 pr-9 pl-8 py-2 text-xs text-slate-900 text-right focus:border-amber-500 focus:outline-none"
                  />
                  {phoneNumber && (
                    <button
                      type="button"
                      onClick={() => setPhoneNumber('')}
                      className="absolute left-2.5 top-2.5 text-slate-400 hover:text-white"
                      aria-label="مسح"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {hatifOpen && (
                  <div className="absolute z-30 mt-1.5 max-h-60 w-full overflow-y-auto rounded-xl border border-slate-700 bg-white text-slate-900 shadow-2xl">
                    <div className="sticky top-0 bg-slate-100 px-3 py-1.5 text-[10px] text-slate-600 border-b border-slate-800 flex justify-between">
                      <span>أرقام CRM وهاتف ({filteredContacts.length} من {contacts.length})</span>
                      <span>اختر للتعبئة التلقائية</span>
                    </div>
                    {filteredContacts.length === 0 ? (
                      <div className="p-3 text-xs text-slate-400 text-center">
                        لا توجد نتائج مطابقة — يمكنك الإدخال يدوياً
                      </div>
                    ) : (
                      filteredContacts.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => selectHatifContact(c)}
                          className="w-full px-3 py-2 text-right hover:bg-amber-50 border-b border-slate-200 flex items-center justify-between gap-2 transition"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 truncate">{c.name}</p>
                            <p className="text-[11px] text-slate-400 font-mono" dir="ltr">
                              {c.phone || `+${c.canonical_phone}`}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              c.is_hatif
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {c.channel}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Client Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">الاسم</label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="اسم العميل أو المعاين"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Section 3 & 4: Address & Google Maps Link */}
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-amber-400 flex items-center gap-2 border-b border-slate-800 pb-2">
              <MapPin className="w-4 h-4" />
              <span>العنوان والموقع على خرائط قوقل</span>
            </h2>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">العنوان التفصيلي</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="المدينة، الحي، اسم الشارع أو وصف قريب"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                الموقع على خرائط قوقل (Google Maps URL)
              </label>
              <div className="flex gap-2">
                <input
                  type="url"
                  dir="ltr"
                  value={mapsUrl}
                  onChange={(e) => setMapsUrl(e.target.value)}
                  placeholder="https://maps.app.goo.gl/... أو https://maps.google.com/?q=..."
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                />
                {validMapsUrl && (
                  <a
                    href={validMapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 px-3 py-2 text-xs font-bold text-white transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>فتح الموقع</span>
                  </a>
                )}
              </div>
              {mapsUrl.trim() && !validMapsUrl && (
                <p className="mt-1 text-[11px] text-amber-400">
                  يرجى إدخال رابط خرائط قوقل صحيح (maps.google.com أو maps.app.goo.gl أو goo.gl/maps)
                </p>
              )}
            </div>
          </div>

          {/* Section 5: Property Data */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
              <h2 className="text-sm font-bold text-amber-400 flex items-center gap-2">
                <Building2 className="w-4 h-4" />
                <span>بيانات العقار</span>
              </h2>
              <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setPropertyMode('database')}
                  className={`rounded-md px-2.5 py-1 transition ${
                    propertyMode === 'database' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
                  }`}
                >
                  اختيار من عقارات النظام
                </button>
                <button
                  type="button"
                  onClick={() => setPropertyMode('manual')}
                  className={`rounded-md px-2.5 py-1 transition ${
                    propertyMode === 'manual' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
                  }`}
                >
                  إدخال يدوي
                </button>
              </div>
            </div>

            {propertyMode === 'database' && (
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
                  <input
                    type="text"
                    value={propertySearch}
                    onChange={(e) => setPropertySearch(e.target.value)}
                    placeholder="ابحث باسم العقار، الحي، الكود أو رقم الترخيص..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 pr-8 pl-3 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <select
                  value={selectedPropertyId}
                  onChange={(e) => selectDatabaseProperty(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                >
                  <option value="">— اختر عقاراً لتعبئة البيانات تلقائياً ({filteredProperties.length}) —</option>
                  {filteredProperties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.property_name || 'عقار'} {p.district ? `· ${p.district}` : ''}{' '}
                      {p.price ? `· ${Number(p.price).toLocaleString('en-US')} ر.س` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">نوع العقار</label>
                <input
                  type="text"
                  value={propertyType}
                  onChange={(e) => setPropertyType(e.target.value)}
                  placeholder="مثال: شقة للإيجار / فيلا للبيع"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الحي / المدينة</label>
                <input
                  type="text"
                  value={district}
                  onChange={(e) => setDistrict(e.target.value)}
                  placeholder="مثال: جدة - حي السلامة"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">المساحة</label>
                <input
                  type="text"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  placeholder="مثال: 180 م²"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">السعر</label>
                <input
                  type="text"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="مثال: 55,000 ر.س سنوياً"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1">رقم الوحدة / رقم الإعلان</label>
                <input
                  type="text"
                  value={unitOrAdNumber}
                  onChange={(e) => setUnitOrAdNumber(e.target.value)}
                  placeholder="مثال: وحدة 12 أو رقم ترخيص فال"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات إضافية</label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="تفاصيل الغرف، المداخل، شروط المعاينة أو وقت الزيارة..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-900"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Printable A4 Sheet Preview */}
        <div className="xl:col-span-6">
          <div className="print-sheet rounded-2xl bg-white text-slate-900 shadow-2xl border border-slate-200 overflow-hidden">
            {/* Branded Header */}
            <div className="bg-slate-900 text-white px-7 py-6 flex items-center justify-between border-b-4 border-amber-500">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center font-black text-xl tracking-tight">
                  كحل
                </div>
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight">شركة كحل العقارية</h2>
                  <p className="text-xs text-amber-300 font-semibold">بطاقة معاينة عقار · Property Viewing Sheet</p>
                </div>
              </div>
              <div className="text-left text-xs text-slate-300">
                <p className="font-bold text-white">تاريخ الإصدار</p>
                <p>{todayFormatted}</p>
              </div>
            </div>

            {/* Body */}
            <div className="p-7 space-y-6">
              {/* Client Info Box */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="text-xs font-extrabold text-slate-500 uppercase mb-3 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-amber-600" />
                  <span>بيانات العميل / المعاين</span>
                </h3>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="block text-[11px] text-slate-500">الاسم</span>
                    <span className="font-bold text-slate-900">{clientName || '—'}</span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-500">رقم الجوال</span>
                    <span className="font-bold text-slate-900 font-mono" dir="ltr">
                      {phoneNumber || '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Property Details Box */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                <h3 className="text-xs font-extrabold text-slate-500 uppercase flex items-center gap-1.5 border-b border-slate-100 pb-2">
                  <FileText className="w-3.5 h-3.5 text-amber-600" />
                  <span>بيانات العقار</span>
                </h3>
                <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-sm">
                  <div>
                    <span className="block text-[11px] text-slate-500">نوع العقار</span>
                    <span className="font-bold text-slate-900">{propertyType || '—'}</span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-500">الحي / المدينة</span>
                    <span className="font-bold text-slate-900">{district || '—'}</span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-500">المساحة</span>
                    <span className="font-bold text-slate-900">{area || '—'}</span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-500">السعر</span>
                    <span className="font-bold text-emerald-700">{price || '—'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="block text-[11px] text-slate-500">رقم الوحدة / الإعلان</span>
                    <span className="font-bold text-slate-900">{unitOrAdNumber || '—'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="block text-[11px] text-slate-500">العنوان</span>
                    <span className="font-semibold text-slate-800">{address || '—'}</span>
                  </div>
                  {notes && (
                    <div className="col-span-2 pt-2 border-t border-slate-100">
                      <span className="block text-[11px] text-slate-500 mb-1">ملاحظات إضافية</span>
                      <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-line">{notes}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Clickable Google Maps Location + QR Code */}
              <div className="rounded-xl border-2 border-amber-400/70 bg-amber-50/50 p-4 flex items-center justify-between gap-4">
                <div className="space-y-2 flex-1 min-w-0">
                  <h3 className="text-xs font-extrabold text-amber-800 flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-amber-600" />
                    <span>الموقع على خرائط قوقل (Google Maps)</span>
                  </h3>
                  {validMapsUrl ? (
                    <>
                      <p className="text-xs text-slate-700">
                        اضغط على الرابط أدناه لفتح الموقع مباشرة في خرائط قوقل، أو امسح رمز QR بكاميرا الجوال:
                      </p>
                      <a
                        href={validMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-amber-400 underline underline-offset-4"
                      >
                        <span>فتح موقع العقار على خرائط قوقل ↗</span>
                      </a>
                      <a
                        href={validMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        dir="ltr"
                        className="block text-[10px] text-sky-700 underline break-all"
                      >
                        {validMapsUrl}
                      </a>
                    </>
                  ) : (
                    <p className="text-xs text-slate-500">
                      لم يتم إدخال رابط موقع على خرائط قوقل بعد.
                    </p>
                  )}
                </div>

                {qrImageUrl && (
                  <div className="shrink-0 text-center bg-white p-2 rounded-xl border border-slate-200">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrImageUrl}
                      alt="QR Code لموقع العقار"
                      width={112}
                      height={112}
                      loading="eager"
                      className="w-28 h-28 object-contain"
                    />
                    <span className="block text-[10px] font-bold text-slate-600 mt-1">امسح للاتجاهات</span>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
                <span>شركة كحل العقارية · جدة، المملكة العربية السعودية</span>
                <span>بطاقة معاينة معتمدة</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
