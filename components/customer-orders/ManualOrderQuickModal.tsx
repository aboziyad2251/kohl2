'use client';

import React, { useEffect, useState } from 'react';
import { X, Plus, Loader2 } from 'lucide-react';
import { portalRequest } from '@/lib/portal/client';

interface ManualOrderQuickModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

type OrderType = 'إيجار' | 'شراء' | 'استثمار';
type CategoryType = 'سكني' | 'تجاري' | 'أرض';
type UrgencyTier = 'HOT' | 'WARM' | 'COLD';

const BUILDING_OPTIONS: Record<CategoryType, string[]> = {
  سكني: ['شقة', 'فيلا', 'دوبلكس', 'دور', 'ملحق / روف', 'عمارة سكنية'],
  تجاري: ['محل تجاري', 'مكتب', 'معرض', 'عمارة تجارية', 'مستودع'],
  أرض: ['أرض سكنية', 'أرض تجارية', 'أرض استثمارية', 'مخطط خام'],
};

const CITIES = ['جدة', 'الطائف', 'رابغ', 'مكة المكرمة', 'الرياض'];

export default function ManualOrderQuickModal({
  open,
  onClose,
  onCreated,
}: ManualOrderQuickModalProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [orderType, setOrderType] = useState<OrderType>('إيجار');
  const [category, setCategory] = useState<CategoryType>('سكني');
  const [buildingType, setBuildingType] = useState<string>('شقة');
  const [city, setCity] = useState('جدة');
  const [desiredArea, setDesiredArea] = useState('');
  const [roomsMin, setRoomsMin] = useState('');
  const [budgetMin, setBudgetMin] = useState('');
  const [budgetMax, setBudgetMax] = useState('');
  const [urgencyTier, setUrgencyTier] = useState<UrgencyTier>('WARM');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const opts = BUILDING_OPTIONS[category];
    if (!opts.includes(buildingType)) {
      setBuildingType(opts[0]);
    }
  }, [category, buildingType]);

  if (!open) return null;

  const resetForm = () => {
    setCustomerName('');
    setCustomerPhone('');
    setOrderType('إيجار');
    setCategory('سكني');
    setBuildingType('شقة');
    setCity('جدة');
    setDesiredArea('');
    setRoomsMin('');
    setBudgetMin('');
    setBudgetMax('');
    setUrgencyTier('WARM');
    setNotes('');
    setErrorMsg('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (customerName.trim().length < 2) {
      setErrorMsg('يرجى إدخال اسم العميل (حرفين على الأقل)');
      return;
    }
    if (customerPhone.replace(/\D/g, '').length < 8) {
      setErrorMsg('يرجى إدخال رقم جوال صحيح');
      return;
    }
    if (!desiredArea.trim()) {
      setErrorMsg('يرجى تحديد الحي أو النطاق المطلوب');
      return;
    }

    const parsedRooms = roomsMin.trim() ? Number(roomsMin) : null;
    const parsedMin = budgetMin.trim() ? Number(budgetMin) : 0;
    const parsedMax = budgetMax.trim() ? Number(budgetMax) : 0;

    if (parsedMin < 0 || parsedMax < 0 || (parsedMax > 0 && parsedMin > parsedMax)) {
      setErrorMsg('يرجى التحقق من نطاق الميزانية (الحد الأدنى والأعلى)');
      return;
    }

    setSubmitting(true);
    try {
      await portalRequest('/api/customer-orders/radar', {
        method: 'POST',
        body: JSON.stringify({
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim(),
          order_type: orderType,
          category,
          building_type: buildingType.trim() || BUILDING_OPTIONS[category][0],
          city: city.trim() || 'جدة',
          desired_area: desiredArea.trim(),
          budget_min: parsedMin,
          budget_max: parsedMax,
          rooms_min: parsedRooms !== null && !Number.isNaN(parsedRooms) ? Math.max(0, Math.floor(parsedRooms)) : null,
          urgency_tier: urgencyTier,
          notes: notes.trim() || undefined,
        }),
      });
      resetForm();
      onCreated();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر حفظ الطلب اليدوي');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-slate-900 border border-slate-800 text-slate-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/95">
          <div>
            <h2 className="text-base font-extrabold text-white">إضافة طلب عميل يدوي</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              يُحفظ الطلب مباشرة كطلب مؤكد مع قفل الحقول المدخلة يدوياً من التعديل الآلي
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 transition"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto text-xs">
          {errorMsg && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 px-3.5 py-2.5 font-semibold">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">اسم العميل *</label>
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="مثال: عبدالله القحطاني"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">رقم الجوال *</label>
              <input
                type="tel"
                required
                dir="ltr"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="05XXXXXXXX"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white text-left font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">الغرض *</label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as OrderType)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              >
                <option value="إيجار">إيجار</option>
                <option value="شراء">شراء</option>
                <option value="استثمار">استثمار</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">التصنيف *</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as CategoryType)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              >
                <option value="سكني">سكني</option>
                <option value="تجاري">تجاري</option>
                <option value="أرض">أرض</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">نوع العقار *</label>
              <select
                value={buildingType}
                onChange={(e) => setBuildingType(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              >
                {BUILDING_OPTIONS[category].map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">المدينة</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-slate-300 font-bold mb-1.5">الأحياء المطلوبة (افصل بفاصلة) *</label>
              <input
                type="text"
                required
                value={desiredArea}
                onChange={(e) => setDesiredArea(e.target.value)}
                placeholder="مثال: السلامة، الروضة، الزهراء"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">الميزانية الأدنى</label>
              <input
                type="number"
                min={0}
                value={budgetMin}
                onChange={(e) => setBudgetMin(e.target.value)}
                placeholder="0"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">الميزانية الأعلى</label>
              <input
                type="number"
                min={0}
                value={budgetMax}
                onChange={(e) => setBudgetMax(e.target.value)}
                placeholder="مثال: 45000"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">أقل عدد غرف</label>
              <input
                type="number"
                min={0}
                value={roomsMin}
                onChange={(e) => setRoomsMin(e.target.value)}
                placeholder="اختياري"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-300 font-bold mb-1.5">الأولوية</label>
              <select
                value={urgencyTier}
                onChange={(e) => setUrgencyTier(e.target.value as UrgencyTier)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white"
              >
                <option value="HOT">HOT (عاجل)</option>
                <option value="WARM">WARM (متوسط)</option>
                <option value="COLD">COLD (هادئ)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-slate-300 font-bold mb-1.5">ملاحظات وتفاصيل إضافية</label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="طريقة الدفع المفضلة، الدور المطلوب، شروط خاصة..."
              className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-500 outline-none px-3 py-2 text-white resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 font-bold transition"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 px-5 py-2 font-extrabold transition"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {submitting ? 'جاري الحفظ...' : 'حفظ الطلب'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
