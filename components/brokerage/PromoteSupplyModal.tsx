'use client';
import React, { useState, useEffect } from 'react';
import { X, Building2, ShieldCheck } from 'lucide-react';
import { portalRequest } from '@/lib/portal/client';
import { BrokerageAgreement, Lessor } from '@/lib/types';

interface Props {
  agreement: (BrokerageAgreement & { supply_intake_stage?: string | null; property_name?: string | null; deal_amount?: number | null }) | null;
  lessor?: Lessor;
  onClose: () => void;
  onPromoted: (agreementId: string, propertyId: string, propertyName: string) => void;
}

export default function PromoteSupplyModal({ agreement, lessor, onClose, onPromoted }: Props) {
  const [nationalIdOrCr, setNationalIdOrCr] = useState('');
  const [deedNumber, setDeedNumber] = useState('');
  const [city, setCity] = useState('جدة');
  const [district, setDistrict] = useState('');
  const [propertyType, setPropertyType] = useState<'Residential' | 'Commercial' | 'Land'>('Residential');
  const [price, setPrice] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!agreement) return;
    const rawId = String(lessor?.national_id_or_cr || '');
    setNationalIdOrCr(rawId.startsWith('PENDING-') ? '' : rawId);
    const clean = String(agreement.property_name || '').replace(/^\[عرض مالك وارد\]\s*/i, '');
    setDistrict(clean.includes('-') ? clean.split('-').slice(1).join('-').trim() : '');
    setPrice(agreement.deal_amount ? String(agreement.deal_amount) : '');
    setDeedNumber('');
    setError('');
  }, [agreement, lessor]);

  if (!agreement) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await portalRequest<{ property_id: string; property_name: string }>(
        `/api/brokerage-agreements/${agreement.id}/promote-property`,
        { method: 'POST', body: JSON.stringify({
          nationalIdOrCr: nationalIdOrCr.trim() || undefined,
          deedNumber: deedNumber.trim() || undefined,
          city: city.trim() || 'جدة', district: district.trim() || undefined,
          propertyType, price: price ? Number(price) : undefined, confirmVerified: true,
        }) }
      );
      onPromoted(agreement.id, res.property_id, res.property_name);
    } catch (err: any) { setError(err?.message || 'تعذر ترقية العقار'); } finally { setSaving(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" dir="rtl">
      <form onSubmit={handleSubmit} className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700 p-6 space-y-4 text-right">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 text-emerald-400 font-bold"><ShieldCheck className="w-5 h-5" /><span>ترقية عرض المالك إلى العقارات المتاحة</span></div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <p className="text-xs text-slate-300 bg-slate-800/70 p-3 rounded-xl">اتفاقية <span className="text-teal-400 font-bold">{agreement.agreement_number}</span> — بعد التحقق من الصك وهوية المالك سيُنشر العقار في قائمة العقارات المتاحة.</p>
        {error && <div className="text-xs text-rose-300 bg-rose-500/15 border border-rose-500/40 p-2.5 rounded-xl">{error}</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="block"><span className="text-slate-300 font-bold">هوية المالك / السجل التجاري *</span>
            <input required value={nationalIdOrCr} onChange={(e) => setNationalIdOrCr(e.target.value)} placeholder="10XXXXXXXX" className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
          <label className="block"><span className="text-slate-300 font-bold">رقم الصك الإلكتروني</span>
            <input value={deedNumber} onChange={(e) => setDeedNumber(e.target.value)} placeholder="اختياري أو رقم الصك" className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
          <label className="block"><span className="text-slate-300 font-bold">المدينة</span>
            <input value={city} onChange={(e) => setCity(e.target.value)} className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
          <label className="block"><span className="text-slate-300 font-bold">الحي</span>
            <input value={district} onChange={(e) => setDistrict(e.target.value)} className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
          <label className="block"><span className="text-slate-300 font-bold">تصنيف العقار</span>
            <select value={propertyType} onChange={(e) => setPropertyType(e.target.value as any)} className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white">
              <option value="Residential">سكني (Residential)</option><option value="Commercial">تجاري (Commercial)</option><option value="Land">أرض (Land)</option>
            </select></label>
          <label className="block"><span className="text-slate-300 font-bold">السعر (ر.س)</span>
            <input type="number" min="0" value={price} onChange={(e) => setPrice(e.target.value)} className="mt-1 w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300">إلغاء</button>
          <button disabled={saving} type="submit" className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white flex items-center gap-1.5">
            <Building2 className="w-4 h-4" /><span>{saving ? 'جاري الترقية...' : 'اعتماد وترقية للعقارات'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
