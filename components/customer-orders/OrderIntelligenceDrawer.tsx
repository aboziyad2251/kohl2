'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  X,
  CheckCircle2,
  RotateCcw,
  Trash2,
  Copy,
  Send,
  ExternalLink,
  Lock,
  Building2,
  Sparkles,
  UserCheck,
  FileSignature,
  AlertTriangle,
  Quote,
  Save,
  Loader2,
} from 'lucide-react';
import { portalRequest } from '@/lib/portal/client';
import { MOHAMMED_AGENT, ORJWAN_AGENT } from '@/lib/orders/types';

interface OrderIntelligenceDrawerProps {
  order: any | null;
  signal: any | null;
  employees: any[];
  onClose: () => void;
  onRefresh: () => Promise<void> | void;
  onToast: (msg: string) => void;
}

const MISSING_LABELS: Record<string, string> = {
  order_type: 'الغرض',
  property_type: 'نوع العقار',
  city: 'المدينة',
  district: 'الحي',
  budget: 'الميزانية',
};

const STATUS_LABELS: Record<string, string> = {
  AI_SENSED_PENDING: 'بانتظار اعتماد AI',
  AUTO_CONFIRMED: 'مؤكد تلقائياً (85/55)',
  CONFIRMED: 'مؤكد',
  IN_PROGRESS: 'قيد المتابعة',
  MATCHED: 'تمت المطابقة',
  WON: 'تم الإنجاز',
  CLOSED: 'مغلق',
  ROUTED_TO_SUPPLY: 'محول للوساطة (فال)',
  DISMISSED_NOISE: 'مستبعد',
};

function buildFallbackOrderDraft(order: any): string {
  const name = order?.customer_name ? ` ${order.customer_name}` : '';
  const missing: string[] = Array.isArray(order?.missing_fields) ? order.missing_fields : [];
  const asks = missing.map((m) => MISSING_LABELS[m] || m).filter(Boolean);
  if (asks.length > 0) {
    return `حياك الله${name}، معك شركة كحل العقارية بخصوص طلبكم (${order?.order_type || 'عقار'} - ${order?.building_type || 'عقار'}). لترشيح أنسب الخيارات المتاحة لدينا، نأمل إفادتنا بـ: ${asks.join('، ')}.`;
  }
  return `حياك الله${name}، معك شركة كحل العقارية بخصوص طلبكم (${order?.order_type || ''} ${order?.building_type || ''} في ${order?.desired_area || order?.city || 'جدة'}). نراجع حالياً الخيارات المطابقة وسنزودكم بالتفاصيل.`;
}

function buildFallbackOwnerDraft(signal: any): string {
  const ai = signal?.ai_payload || {};
  return (
    signal?.draft_whatsapp_reply_ar ||
    ai?.draft_owner_whatsapp_ar ||
    `السلام عليكم ${signal?.customer_name || 'أخي الكريم'}، معكم شركة كحل العقارية. يسعدنا تسويق عقاركم بشكل نظامي ومرتب، ونأمل تزويدنا برقم الصك الإلكتروني وصور العقار للمباشرة بإصدار اتفاقية الوساطة عبر منصة فال.`
  );
}

export default function OrderIntelligenceDrawer({
  order,
  signal,
  employees,
  onClose,
  onRefresh,
  onToast,
}: OrderIntelligenceDrawerProps) {
  const [liveOrder, setLiveOrder] = useState<any | null>(order);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Editable demand fields
  const [customerName, setCustomerName] = useState('');
  const [category, setCategory] = useState('سكني');
  const [buildingType, setBuildingType] = useState('');
  const [city, setCity] = useState('جدة');
  const [desiredArea, setDesiredArea] = useState('');
  const [roomsMin, setRoomsMin] = useState('');
  const [budgetMin, setBudgetMin] = useState('');
  const [budgetMax, setBudgetMax] = useState('');
  const [urgencyTier, setUrgencyTier] = useState('WARM');
  const [notes, setNotes] = useState('');
  const [waDraft, setWaDraft] = useState('');

  // Owner handoff state
  const [handoffResult, setHandoffResult] = useState<{
    agreement_number?: string;
    brokerage_agreement_id?: string;
    deep_link?: string;
    alreadyRouted?: boolean;
  } | null>(null);
  const [ownerWaScript, setOwnerWaScript] = useState('');
  const [hatifSent, setHatifSent] = useState<{ order?: string; owner?: string }>({});

  useEffect(() => {
    setLiveOrder(order);
    setHatifSent({});
    if (order) {
      setCustomerName(order.customer_name || '');
      setCategory(order.category || 'سكني');
      setBuildingType(order.building_type || '');
      setCity(order.city || 'جدة');
      setDesiredArea(order.desired_area || '');
      setRoomsMin(order.rooms_min != null ? String(order.rooms_min) : '');
      setBudgetMin(order.budget_min != null ? String(order.budget_min) : '0');
      setBudgetMax(order.budget_max != null ? String(order.budget_max) : '0');
      setUrgencyTier(order.urgency_tier || 'WARM');
      setNotes(order.notes || '');
      setWaDraft(order.draft_whatsapp_reply_ar || buildFallbackOrderDraft(order));
    }
  }, [order]);

  useEffect(() => {
    if (signal) {
      setHandoffResult(
        signal.routed_brokerage_agreement_id
          ? {
              brokerage_agreement_id: signal.routed_brokerage_agreement_id,
              deep_link: '/brokerage-agreements',
              alreadyRouted: true,
            }
          : null
      );
      setOwnerWaScript(buildFallbackOwnerDraft(signal));
    }
  }, [signal]);

  const advisorOptions = useMemo(() => {
    const map = new Map<string, { id: string | null; name: string }>();
    map.set(ORJWAN_AGENT.name, { id: ORJWAN_AGENT.id, name: ORJWAN_AGENT.name });
    map.set(MOHAMMED_AGENT.name, { id: MOHAMMED_AGENT.id, name: MOHAMMED_AGENT.name });
    for (const emp of employees || []) {
      if (emp?.name) {
        map.set(emp.name, { id: emp.id || null, name: emp.name });
      }
    }
    return Array.from(map.values());
  }, [employees]);

  if (!liveOrder && !signal) return null;

  const copyText = async (text: string, label = 'تم نسخ النص') => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(label);
    } catch {
      onToast('تعذر النسخ التلقائي — يرجى تحديد النص ونسخه');
    }
  };

  const patchOrder = async (key: string, payload: Record<string, any>, successMsg: string) => {
    if (!liveOrder?.id) return;
    setBusyAction(key);
    try {
      const res: any = await portalRequest(`/api/customer-orders/radar/${liveOrder.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      if (res?.order) {
        setLiveOrder((prev: any) => ({ ...prev, ...res.order }));
      }
      onToast(successMsg);
      await onRefresh();
      if (payload.action === 'dismiss_noise') {
        onClose();
      }
    } catch (err: any) {
      onToast(err?.message || 'تعذر تحديث الطلب');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSpecs = async (e: React.FormEvent) => {
    e.preventDefault();
    await patchOrder(
      'edit',
      {
        action: 'edit',
        fields: {
          customer_name: customerName.trim(),
          category,
          building_type: buildingType.trim() || 'غير محدد',
          city: city.trim() || 'جدة',
          desired_area: desiredArea.trim() || 'غير محدد',
          rooms_min: roomsMin.trim() ? Math.max(0, Math.floor(Number(roomsMin))) : null,
          budget_min: budgetMin.trim() ? Math.max(0, Number(budgetMin)) : 0,
          budget_max: budgetMax.trim() ? Math.max(0, Number(budgetMax)) : 0,
          urgency_tier: urgencyTier,
          notes: notes.trim() || null,
        },
      },
      'تم حفظ المواصفات وقفل الحقول من الكتابة الآلية'
    );
  };

  const handleAssignAdvisor = async (advisorName: string) => {
    if (!advisorName) {
      await patchOrder('assign', { action: 'assign', assigned_agent_id: null, assigned_agent_name: null }, 'تم إلغاء تعيين المستشار');
      return;
    }
    const found = advisorOptions.find((a) => a.name === advisorName);
    await patchOrder(
      'assign',
      {
        action: 'assign',
        assigned_agent_id: found?.id ?? null,
        assigned_agent_name: advisorName,
      },
      `تم إسناد الطلب إلى ${advisorName}`
    );
  };

  const handleSupplyHandoff = async () => {
    if (!signal?.id) return;
    setBusyAction('handoff');
    try {
      const res: any = await portalRequest(`/api/customer-orders/signals/${signal.id}/handoff-supply`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setHandoffResult({
        agreement_number: res.agreement_number,
        brokerage_agreement_id: res.brokerage_agreement_id,
        deep_link: res.deep_link || '/brokerage-agreements',
        alreadyRouted: res.alreadyRouted,
      });
      if (res.whatsapp_script) {
        setOwnerWaScript(res.whatsapp_script);
      }
      onToast(
        res.alreadyRouted
          ? 'العرض مرتبط مسبقاً بمسودة اتفاقية وساطة'
          : `تم إنشاء مسودة اتفاقية وساطة (${res.agreement_number || 'بانتظار الاعتماد'})`
      );
      await onRefresh();
    } catch (err: any) {
      onToast(err?.message || 'تعذر تحويل العرض للوساطة');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOverrideSignal = async (newRole: 'BUYER' | 'TENANT' | 'OWNER_LANDLORD' | 'NOISE_OR_GREETING') => {
    if (!signal?.id) return;
    setBusyAction(`override-${newRole}`);
    try {
      await portalRequest(`/api/customer-orders/signals/${signal.id}/override`, {
        method: 'POST',
        body: JSON.stringify({ new_role: newRole }),
      });
      onToast('تم تحديث تصنيف السجل بنجاح');
      await onRefresh();
      onClose();
    } catch (err: any) {
      onToast(err?.message || 'تعذر تعديل التصنيف');
    } finally {
      setBusyAction(null);
    }
  };

  const lockedSet = new Set<string>(liveOrder?.human_locked_fields || []);
  const lockBadge = (field: string) =>
    lockedSet.has(field) ? (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-400 font-normal mr-1" title="مقفل يدوياً">
        <Lock className="w-2.5 h-2.5" />
      </span>
    ) : null;

  const rawPhone = String(liveOrder?.canonical_phone || liveOrder?.customer_phone || signal?.canonical_phone || '').replace(/\D/g, '');
  const isIn24h = (liveOrder?.whatsapp_window_status || signal?.whatsapp_window_status) === 'IN_24H';
  const sendViaHatif = async (context: 'DEMAND_RADAR' | 'OWNER_SUPPLY', text: string) => {
    if (!rawPhone || !text.trim()) return;
    const key = context === 'OWNER_SUPPLY' ? 'hatif_owner' : 'hatif_order';
    setBusyAction(key);
    try {
      await portalRequest('/api/integrations/hatif/send-manual', {
        method: 'POST',
        body: JSON.stringify({
          phone: rawPhone, message: text.trim(),
          orderId: liveOrder?.id || null, leadId: liveOrder?.lead_id || signal?.lead_id || null,
          context, openConversation: true,
        }),
      });
      const ts = new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });
      setHatifSent((prev) => ({ ...prev, [context === 'OWNER_SUPPLY' ? 'owner' : 'order']: ts }));
      onToast('تم الإرسال المباشر عبر هاتف وتسجيل المتابعة ✓');
      await onRefresh();
    } catch (e: any) { onToast(e?.message || 'تعذر الإرسال عبر هاتف'); } finally { setBusyAction(null); }
  };
  const waHref = (text: string) =>
    rawPhone ? `https://wa.me/${rawPhone}?text=${encodeURIComponent(text)}` : '#';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/75 backdrop-blur-sm"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full bg-slate-900 border-r border-slate-800 text-slate-100 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-800 bg-slate-950/80">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-extrabold text-white">
                {liveOrder ? liveOrder.customer_name : signal?.customer_name || 'سجل مالك وارد'}
              </h2>
              {rawPhone && (
                <span className="text-xs font-mono text-slate-300 bg-slate-800 px-2 py-0.5 rounded-lg" dir="ltr">
                  +{rawPhone}
                </span>
              )}
              {liveOrder?.order_number && (
                <span className="text-[11px] font-mono text-slate-400">{liveOrder.order_number}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {liveOrder ? (
                <>
                  <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-bold">
                    {STATUS_LABELS[liveOrder.sensing_status] || liveOrder.sensing_status}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                    القناة: {liveOrder.source_channel || 'MANUAL'}
                  </span>
                  {liveOrder.whatsapp_window_status === 'IN_24H' && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold">
                      🟢 نافذة واتساب 24س نشطة
                    </span>
                  )}
                  {liveOrder.is_stale_48h && (
                    <span className="px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 font-bold">
                      متأخر &gt;48 ساعة
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className="px-2 py-0.5 rounded-md bg-purple-500/20 text-purple-300 font-bold">
                    عرض مالك / مؤجر ({signal?.contact_role})
                  </span>
                  {signal?.whatsapp_window_status === 'IN_24H' && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold">
                      🟢 نافذة واتساب 24س
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:text-white hover:bg-slate-800 transition"
            aria-label="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {liveOrder ? (
            <>
              {/* Confidence, Completeness & Policy Alerts */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                    <span>ثقة النية (AI Intent)</span>
                    <span className="font-bold text-sky-300">{liveOrder.intent_confidence ?? 100}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-sky-500"
                      style={{ width: `${Math.min(100, Math.max(0, Number(liveOrder.intent_confidence ?? 100)))}%` }}
                    />
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                    <span>اكتمال بيانات الطلب</span>
                    <span className="font-bold text-emerald-300">{liveOrder.completeness_score ?? 0}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500"
                      style={{ width: `${Math.min(100, Math.max(0, Number(liveOrder.completeness_score ?? 0)))}%` }}
                    />
                  </div>
                </div>
              </div>

              {((liveOrder.policy_flags || []).length > 0 || (liveOrder.missing_fields || []).length > 0) && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 space-y-2">
                  {(liveOrder.policy_flags || []).map((pf: any, idx: number) => (
                    <div key={idx} className="flex items-center gap-1.5 text-rose-300 font-bold">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{pf.label_ar}</span>
                    </div>
                  ))}
                  {(liveOrder.missing_fields || []).length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-amber-200 font-bold">النواقص المطلوب استكمالها:</span>
                      {(liveOrder.missing_fields || []).map((mf: string) => (
                        <span key={mf} className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-200 font-semibold">
                          {MISSING_LABELS[mf] || mf}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Quick Actions & Advisor Assignment */}
              <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-200 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    قرار الاعتماد ومسار المتابعة
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {liveOrder.sensing_status === 'AI_SENSED_PENDING' ? (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => patchOrder('confirm', { action: 'confirm' }, 'تم اعتماد الطلب ونقله للطلبات النشطة')}
                        className="inline-flex items-center gap-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 font-extrabold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        اعتماد الطلب
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => patchOrder('revoke', { action: 'revoke' }, 'تمت إعادة الطلب لصندوق المراجعة الذكي')}
                        className="inline-flex items-center gap-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 font-bold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        إرجاع للمراجعة
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => patchOrder('dismiss', { action: 'dismiss_noise' }, 'تم استبعاد السجل')}
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30 px-3 py-1.5 font-bold"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      استبعاد
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
                  <div>
                    <label className="block text-[11px] text-slate-400 font-semibold mb-1">مرحلة الطلب</label>
                    <select
                      value={liveOrder.sensing_status || 'CONFIRMED'}
                      disabled={busyAction !== null}
                      onChange={(e) =>
                        patchOrder(
                          'status',
                          { action: 'set_status', sensing_status: e.target.value },
                          'تم تحديث مرحلة الطلب'
                        )
                      }
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    >
                      <option value="AI_SENSED_PENDING">بانتظار اعتماد AI</option>
                      <option value="AUTO_CONFIRMED">مؤكد تلقائياً</option>
                      <option value="CONFIRMED">مؤكد</option>
                      <option value="IN_PROGRESS">قيد المتابعة</option>
                      <option value="MATCHED">تمت المطابقة</option>
                      <option value="WON">تم الإنجاز (WON)</option>
                      <option value="CLOSED">مغلق (CLOSED)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400 font-semibold mb-1 flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-sky-400" />
                      المستشار المسؤول {lockBadge('assigned_agent_name')}
                    </label>
                    <select
                      value={liveOrder.assigned_agent_name || ''}
                      disabled={busyAction !== null}
                      onChange={(e) => handleAssignAdvisor(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    >
                      <option value="">غير مسند</option>
                      {advisorOptions.map((adv) => (
                        <option key={adv.name} value={adv.name}>
                          {adv.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* AI Summary & Evidence Quotes */}
              {(liveOrder.ai_summary_ar || liveOrder.recommended_next_action_ar || (liveOrder.evidence_quotes || []).length > 0) && (
                <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 space-y-3">
                  <h3 className="font-bold text-white">ملخص الرصد الذكي والأدلة</h3>
                  {liveOrder.ai_summary_ar && (
                    <p className="text-slate-300 leading-relaxed">{liveOrder.ai_summary_ar}</p>
                  )}
                  {liveOrder.recommended_next_action_ar && (
                    <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 px-3 py-2">
                      <span className="font-bold">الخطوة المقترحة: </span>
                      {liveOrder.recommended_next_action_ar}
                    </div>
                  )}
                  {Array.isArray(liveOrder.evidence_quotes) && liveOrder.evidence_quotes.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] text-slate-400 font-semibold flex items-center gap-1">
                        <Quote className="w-3 h-3" /> مقتطفات من محادثة العميل:
                      </span>
                      {liveOrder.evidence_quotes.map((eq: any, idx: number) => (
                        <div key={idx} className="rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-slate-300">
                          <div className="text-[10px] text-slate-500 mb-0.5">
                            {eq.channel || 'WHATSAPP'} {eq.ts ? `· ${String(eq.ts).slice(0, 16)}` : ''}
                          </div>
                          <div>«{eq.quote}»</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Safe Draft WhatsApp Qualification Box (Copy / Manual wa.me only — zero auto-send) */}
              <div className="rounded-2xl bg-slate-950/70 border border-teal-500/30 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-teal-300">مسودة متابعة واستكمال بيانات (يدوية بدون إرسال تلقائي)</span>
                </div>
                <textarea
                  rows={3}
                  value={waDraft}
                  onChange={(e) => setWaDraft(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-800 focus:border-teal-400 outline-none p-3 text-slate-100 leading-relaxed"
                />
                <div className="flex flex-wrap items-center gap-2">
                  {isIn24h ? (
                    <button
                      type="button"
                      disabled={busyAction !== null || !waDraft.trim()}
                      onClick={() => sendViaHatif('DEMAND_RADAR', waDraft)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white px-4 py-2 font-extrabold"
                    >
                      {busyAction === 'hatif_order' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      {hatifSent.order ? `تم الإرسال عبر هاتف (${hatifSent.order}) ✓` : 'إرسال مباشر عبر هاتف'}
                    </button>
                  ) : (
                    <span className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-1.5">
                      انتهت نافذة 24س — استخدم النسخ أو واتساب ويب
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => copyText(waDraft, 'تم نسخ مسودة الواتساب')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white px-3.5 py-2 font-bold"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    نسخ النص
                  </button>
                  {rawPhone && (
                    <a
                      href={waHref(waDraft)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/40 text-teal-200 px-3.5 py-2 font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح في واتساب ويب
                    </a>
                  )}
                </div>
              </div>

              {/* Matched Inventory Preview */}
              <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-white flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-emerald-400" />
                    العقارات المطابقة ({(liveOrder.matched_properties || []).length})
                  </h3>
                  <Link href="/properties" className="text-[11px] text-amber-400 hover:underline font-bold">
                    استعراض المخزون ←
                  </Link>
                </div>
                {(liveOrder.matched_properties || []).length === 0 ? (
                  <p className="text-slate-400">لا توجد وحدات مطابقة حالياً ضمن معايير السعر والحي.</p>
                ) : (
                  <div className="space-y-2">
                    {(liveOrder.matched_properties || []).map((mp: any) => (
                      <div
                        key={mp.id}
                        className="flex items-center justify-between gap-3 rounded-xl bg-slate-900 border border-slate-800 p-3"
                      >
                        <div>
                          <div className="font-bold text-white">
                            {mp.title}
                            {mp.property_code && (
                              <span className="text-[10px] font-mono text-slate-400 mr-1.5">({mp.property_code})</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {mp.city} · {mp.district} {mp.rooms ? `· ${mp.rooms} غرف` : ''}
                          </div>
                        </div>
                        <div className="text-left shrink-0">
                          <div className="font-extrabold text-emerald-400">
                            {mp.price > 0 ? `${Number(mp.price).toLocaleString()} ر.س` : 'حسب العرض'}
                          </div>
                          <div className="text-[10px] text-amber-300 font-bold">تطابق {mp.score}%</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Editable & Human-Locked Specifications */}
              <form onSubmit={handleSaveSpecs} className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-white">تعديل مواصفات الطلب (يقفل الحقول من التحديث الآلي)</h3>
                  <span className="text-[10px] text-slate-400 flex items-center gap-1">
                    <Lock className="w-3 h-3 text-amber-400" /> مقفل يدوياً
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">اسم العميل {lockBadge('customer_name')}</label>
                    <input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">التصنيف {lockBadge('category')}</label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    >
                      <option value="سكني">سكني</option>
                      <option value="تجاري">تجاري</option>
                      <option value="أرض">أرض</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">نوع العقار {lockBadge('building_type')}</label>
                    <input
                      value={buildingType}
                      onChange={(e) => setBuildingType(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">المدينة {lockBadge('city')}</label>
                    <input
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1">الأحياء المطلوبة {lockBadge('desired_area')}</label>
                    <input
                      value={desiredArea}
                      onChange={(e) => setDesiredArea(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">الميزانية الأدنى {lockBadge('budget_min')}</label>
                    <input
                      type="number"
                      min={0}
                      value={budgetMin}
                      onChange={(e) => setBudgetMin(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">الميزانية الأعلى {lockBadge('budget_max')}</label>
                    <input
                      type="number"
                      min={0}
                      value={budgetMax}
                      onChange={(e) => setBudgetMax(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">أقل عدد غرف {lockBadge('rooms_min')}</label>
                    <input
                      type="number"
                      min={0}
                      value={roomsMin}
                      onChange={(e) => setRoomsMin(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">الأولوية {lockBadge('urgency_tier')}</label>
                    <select
                      value={urgencyTier}
                      onChange={(e) => setUrgencyTier(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white"
                    >
                      <option value="HOT">HOT</option>
                      <option value="WARM">WARM</option>
                      <option value="COLD">COLD</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1">ملاحظات {lockBadge('notes')}</label>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      className="w-full rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-white resize-none"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 px-4 py-2 font-extrabold"
                  >
                    {busyAction === 'edit' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    حفظ المواصفات وقفل الحقول
                  </button>
                </div>
              </form>
            </>
          ) : (
            /* Mode B: Owner Supply / Signal Intelligence View */
            <>
              <div className="rounded-2xl bg-slate-950/70 border border-purple-500/30 p-4 space-y-3">
                <h3 className="font-bold text-white">تفاصيل العرض العقاري المرصود من المالك</h3>
                <p className="text-slate-300 leading-relaxed">
                  {signal?.ai_payload?.owner_summary_ar || 'مالك يرغب في عرض عقاره عبر شركة كحل العقارية.'}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  <div className="rounded-xl bg-slate-900 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">نوع التعامل</div>
                    <div className="font-bold text-amber-300 mt-0.5">{signal?.ai_payload?.offered_purpose || 'غير محدد'}</div>
                  </div>
                  <div className="rounded-xl bg-slate-900 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">نوع العقار</div>
                    <div className="font-bold text-white mt-0.5">{signal?.ai_payload?.offered_property_type || 'عقار'}</div>
                  </div>
                  <div className="rounded-xl bg-slate-900 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">الموقع</div>
                    <div className="font-bold text-white mt-0.5">
                      {signal?.ai_payload?.offered_district || signal?.ai_payload?.offered_city || 'غير محدد'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-900 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">السعر المطلوب</div>
                    <div className="font-bold text-emerald-400 mt-0.5">
                      {signal?.ai_payload?.asking_price
                        ? `${Number(signal.ai_payload.asking_price).toLocaleString()} ر.س`
                        : 'عند التواصل'}
                    </div>
                  </div>
                </div>

                {Array.isArray(signal?.evidence_quotes) && signal.evidence_quotes.length > 0 && (
                  <div className="space-y-1.5 pt-2">
                    <span className="text-[11px] text-slate-400 font-semibold">مقتطفات المالك:</span>
                    {signal.evidence_quotes.map((eq: any, idx: number) => (
                      <div key={idx} className="rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-slate-300">
                        «{eq.quote}»
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* REGA / FAL Compliant 1-Click Supply Handoff */}
              <div className="rounded-2xl bg-purple-500/10 border border-purple-500/40 p-4 space-y-3">
                <div className="space-y-1">
                  <h3 className="font-extrabold text-purple-200 flex items-center gap-1.5">
                    <FileSignature className="w-4 h-4" />
                    الاستقطاب النظامي للعروض (متوافق مع فال / الهيئة العامة للعقار)
                  </h3>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    لا يتم إدراج أي عقار غير موثق في المخزون المباشر. يقوم هذا الإجراء بتسجيل المالك وإنشاء{' '}
                    <strong className="text-white">مسودة اتفاقية وساطة (بانتظار الاعتماد / UNLINKED)</strong> لحين استلام الصك الإلكتروني وموافقة فال.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleSupplyHandoff}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 px-4 py-2 font-extrabold"
                  >
                    {busyAction === 'handoff' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileSignature className="w-4 h-4" />
                    )}
                    {handoffResult
                      ? 'تحديث / عرض مسودة اتفاقية الوساطة'
                      : 'تحويل العرض لمسودة اتفاقية وساطة (فال)'}
                  </button>

                  {handoffResult && (
                    <Link
                      href={handoffResult.deep_link || '/brokerage-agreements'}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 px-3.5 py-2 font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح اتفاقيات الوساطة {handoffResult.agreement_number ? `(${handoffResult.agreement_number})` : ''}
                    </Link>
                  )}
                </div>
              </div>

              {/* Manual Owner WhatsApp Deed/FAL Script */}
              <div className="rounded-2xl bg-slate-950/70 border border-teal-500/30 p-4 space-y-2.5">
                <span className="font-bold text-teal-300 block">
                  مسودة طلب الصك الإلكتروني وموافقة فال (نسخ يدوي بدون إرسال تلقائي)
                </span>
                <textarea
                  rows={3}
                  value={ownerWaScript}
                  onChange={(e) => setOwnerWaScript(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-800 focus:border-teal-400 outline-none p-3 text-slate-100 leading-relaxed"
                />
                <div className="flex flex-wrap items-center gap-2">
                  {isIn24h ? (
                    <button
                      type="button"
                      disabled={busyAction !== null || !ownerWaScript.trim()}
                      onClick={() => sendViaHatif('OWNER_SUPPLY', ownerWaScript)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white px-4 py-2 font-extrabold"
                    >
                      {busyAction === 'hatif_owner' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      {hatifSent.owner ? `تم الإرسال عبر هاتف (${hatifSent.owner}) ✓` : 'إرسال مباشر عبر هاتف'}
                    </button>
                  ) : (
                    <span className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-1.5">
                      انتهت نافذة 24س — استخدم النسخ أو واتساب ويب
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => copyText(ownerWaScript, 'تم نسخ رسالة طلب الصك وموافقة فال')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white px-3.5 py-2 font-bold"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    نسخ الرسالة
                  </button>
                  {rawPhone && (
                    <a
                      href={waHref(ownerWaScript)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/40 text-teal-200 px-3.5 py-2 font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح في واتساب ويب
                    </a>
                  )}
                </div>
              </div>

              {/* Reclassification Override */}
              <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-4 space-y-2.5">
                <span className="font-bold text-slate-300 block">إعادة تصنيف السجل يدوياً</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleOverrideSignal('TENANT')}
                    className="rounded-xl bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 px-3 py-1.5 font-bold"
                  >
                    تحويل لطلب مستأجر
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleOverrideSignal('BUYER')}
                    className="rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 px-3 py-1.5 font-bold"
                  >
                    تحويل لطلب مشتري
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleOverrideSignal('NOISE_OR_GREETING')}
                    className="rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 px-3 py-1.5 font-bold"
                  >
                    استبعاد كضوضاء
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
