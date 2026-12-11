'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Flame, Sparkles, HelpCircle, Home, Clock, MessageCircle, Plus, RefreshCw, LayoutGrid, Table2, Search } from 'lucide-react';
import { portalRequest } from '@/lib/portal/client';
import ManualOrderQuickModal from '@/components/customer-orders/ManualOrderQuickModal';
import OrderIntelligenceDrawer from '@/components/customer-orders/OrderIntelligenceDrawer';

type TabKey = 'active' | 'ai_inbox' | 'missing' | 'owners' | 'filtered';
export default function CustomerOrdersRadarPage() {
  const [data, setData] = useState<{ orders: any[]; signals: any[]; employees: any[]; kpis: any }>({ orders: [], signals: [], employees: [], kpis: {} });
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [tab, setTab] = useState<TabKey>('active');
  const [view, setView] = useState<'board' | 'table'>('board');
  const [q, setQ] = useState('');
  const [fPurpose, setFPurpose] = useState('ALL');
  const [fUrgency, setFUrgency] = useState('ALL');
  const [fAdvisor, setFAdvisor] = useState('ALL');
  const [only24h, setOnly24h] = useState(false);
  const [onlyStale, setOnlyStale] = useState(false);
  const [onlyMatched, setOnlyMatched] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [selectedSignal, setSelectedSignal] = useState<any | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [toast, setToast] = useState('');
  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4000); };
  const load = useCallback(async () => {
    setLoading(true);
    try { const res: any = await portalRequest('/api/customer-orders/radar'); setData(res); }
    catch (e: any) { notify(e?.message || 'تعذر تحميل الرادار'); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const runScan = async () => {
    setScanning(true);
    try {
      const r: any = await portalRequest('/api/customer-orders/backfill', { method: 'POST', body: JSON.stringify({ dryRun: false, limit: 20, runArchiveSweep: true }) });
      notify(`تم فحص ${r.queued || 0} سجل جديد وأرشفة ${r.archivedCold || 0} طلب بارد`);
      await load();
    } catch (e: any) { notify(e?.message || 'تعذر تشغيل الفحص الذكي'); } finally { setScanning(false); }
  };
  const overrideRole = async (sigId: string, new_role: string) => {
    try { await portalRequest(`/api/customer-orders/signals/${sigId}/override`, { method: 'POST', body: JSON.stringify({ new_role }) }); notify('تم تحديث التصنيف بنجاح'); await load(); }
    catch (e: any) { notify(e?.message || 'تعذر التعديل'); }
  };
  const filteredOrders = useMemo(() => {
    return (data.orders || []).filter((o: any) => {
      if (tab === 'active' && !['CONFIRMED', 'AUTO_CONFIRMED', 'IN_PROGRESS', 'MATCHED'].includes(o.sensing_status)) return false;
      if (tab === 'ai_inbox' && o.sensing_status !== 'AI_SENSED_PENDING') return false;
      if (tab === 'missing' && (['WON', 'CLOSED', 'DISMISSED_NOISE'].includes(o.sensing_status) || !(o.missing_fields || []).length)) return false;
      if (fPurpose !== 'ALL' && o.order_type !== fPurpose) return false;
      if (fUrgency !== 'ALL' && o.urgency_tier !== fUrgency) return false;
      if (fAdvisor !== 'ALL' && (o.assigned_agent_name || '') !== fAdvisor) return false;
      if (only24h && o.whatsapp_window_status !== 'IN_24H') return false;
      if (onlyStale && !o.is_stale_48h) return false;
      if (onlyMatched && !(o.match_count > 0)) return false;
      if (q && !`${o.customer_name} ${o.canonical_phone} ${o.desired_area} ${o.building_type} ${o.ai_summary_ar}`.toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    });
  }, [data.orders, tab, fPurpose, fUrgency, fAdvisor, only24h, onlyStale, onlyMatched, q]);
  const ownerSignals = useMemo(() => (data.signals || []).filter((s: any) => s.contact_role === 'OWNER_LANDLORD' && (!q || `${s.customer_name} ${s.canonical_phone} ${JSON.stringify(s.ai_payload)}`.toLowerCase().includes(q.toLowerCase()))), [data.signals, q]);
  const filteredSignals = useMemo(() => (data.signals || []).filter((s: any) => ['BROKER', 'EXISTING_TENANT_SUPPORT', 'NOISE_OR_GREETING'].includes(s.contact_role) && (!q || `${s.customer_name} ${s.canonical_phone}`.includes(q))), [data.signals, q]);
  const resetQuick = () => { setOnly24h(false); setOnlyStale(false); setOnlyMatched(false); };
  const k = data.kpis || {};
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-6 space-y-5" dir="rtl">
      {toast && <div className="fixed bottom-5 left-5 z-50 rounded-xl bg-emerald-500 text-slate-950 font-bold px-4 py-2.5 text-sm shadow-2xl">{toast}</div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-white">رادار طلبات العملاء الذكي</h1>
          <p className="text-xs text-slate-400 mt-1">تصنيف آلي لمكالمات وواتساب هاتف · التأكيد المتوازن (85/55) · تحويل الملاك لاتفاقيات الوساطة</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-900 border border-slate-800 p-1 text-xs">
            <button onClick={() => setView('board')} className={`px-3 py-1.5 rounded-lg flex items-center gap-1 ${view === 'board' ? 'bg-amber-500 text-slate-950 font-bold' : 'text-slate-400'}`}><LayoutGrid className="w-3.5 h-3.5" />بطاقات</button>
            <button onClick={() => setView('table')} className={`px-3 py-1.5 rounded-lg flex items-center gap-1 ${view === 'table' ? 'bg-amber-500 text-slate-950 font-bold' : 'text-slate-400'}`}><Table2 className="w-3.5 h-3.5" />جدول</button>
          </div>
          <button disabled={scanning} onClick={runScan} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/20 border border-indigo-400/40 hover:bg-indigo-500/30 text-indigo-200 px-3.5 py-2 text-xs font-bold"><RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />{scanning ? 'جاري الفحص...' : 'فحص السجلات (AI)'}</button>
          <button onClick={() => setManualOpen(true)} className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 px-4 py-2 text-xs font-bold"><Plus className="w-4 h-4" />طلب يدوي</button>
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'جاهز للمطابقة', val: k.readyToMatch || 0, icon: Flame, cls: 'border-emerald-500/40 text-emerald-300', click: () => { resetQuick(); setTab('active'); setOnlyMatched(true); } },
          { label: 'صندوق الرصد AI', val: k.aiInbox || 0, icon: Sparkles, cls: 'border-sky-500/40 text-sky-300', click: () => { resetQuick(); setTab('ai_inbox'); } },
          { label: 'ناقص البيانات', val: k.needsQual || 0, icon: HelpCircle, cls: 'border-amber-500/40 text-amber-300', click: () => { resetQuick(); setTab('missing'); } },
          { label: 'ملاك وعروض', val: k.ownerSupply || 0, icon: Home, cls: 'border-purple-500/40 text-purple-300', click: () => { resetQuick(); setTab('owners'); } },
          { label: 'متأخر >48س', val: k.stale48h || 0, icon: Clock, cls: 'border-rose-500/40 text-rose-300', click: () => { resetQuick(); setTab('active'); setOnlyStale(true); } },
          { label: 'واتساب 24س', val: k.in24h || 0, icon: MessageCircle, cls: 'border-teal-500/40 text-teal-300', click: () => { resetQuick(); setTab('active'); setOnly24h(true); } },
        ].map((card, idx) => (
          <button key={idx} onClick={card.click} className={`rounded-2xl bg-slate-900/90 border ${card.cls} p-3.5 text-right hover:bg-slate-800/80 transition`}>
            <div className="flex items-center justify-between"><card.icon className="w-4 h-4" /><span className="text-2xl font-extrabold text-white">{card.val}</span></div>
            <p className="text-xs mt-2 font-semibold">{card.label}</p>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex flex-wrap gap-2 text-xs font-bold">
          {([['active', 'الطلبات النشطة'], ['ai_inbox', 'صندوق الرصد الذكي (AI)'], ['missing', 'استكمال البيانات'], ['owners', `ملاك وعروض واردة (${ownerSignals.length})`], ['filtered', `المستبعدون (${filteredSignals.length})`]] as [TabKey, string][]).map(([key, lbl]) => (
            <button key={key} onClick={() => { resetQuick(); setTab(key); }} className={`px-3.5 py-2 rounded-xl border ${tab === key ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'}`}>{lbl}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative"><Search className="w-3.5 h-3.5 absolute right-2.5 top-2.5 text-slate-400" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالاسم، الجوال، الحي..." className="rounded-xl bg-slate-900 border border-slate-800 pr-8 pl-3 py-2 w-52" /></div>
          {['active', 'ai_inbox', 'missing'].includes(tab) && (
            <>
              <select value={fPurpose} onChange={(e) => setFPurpose(e.target.value)} className="rounded-xl bg-slate-900 border border-slate-800 px-2.5 py-2"><option value="ALL">كل الأغراض</option><option value="إيجار">إيجار</option><option value="شراء">شراء</option><option value="استثمار">استثمار</option></select>
              <select value={fUrgency} onChange={(e) => setFUrgency(e.target.value)} className="rounded-xl bg-slate-900 border border-slate-800 px-2.5 py-2"><option value="ALL">كل الأولويات</option><option value="HOT">HOT</option><option value="WARM">WARM</option><option value="COLD">COLD</option></select>
              <select value={fAdvisor} onChange={(e) => setFAdvisor(e.target.value)} className="rounded-xl bg-slate-900 border border-slate-800 px-2.5 py-2"><option value="ALL">كل المستشارين</option><option value="أرجوان إبراهيم سخاخني">أرجوان</option><option value="محمد أبو طرقة">محمد</option></select>
            </>
          )}
        </div>
      </div>
      {loading ? <div className="py-16 text-center text-slate-400">جاري تحميل رادار الطلبات...</div> : (
        <>
          {['active', 'ai_inbox', 'missing'].includes(tab) && view === 'board' && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredOrders.map((o: any) => (
                <div key={o.id} onClick={() => { setSelectedSignal(null); setSelectedOrder(o); }} className="cursor-pointer rounded-2xl bg-slate-900/90 border border-slate-800 hover:border-amber-500/60 p-4 space-y-3 transition">
                  <div className="flex items-start justify-between gap-2">
                    <div><h3 className="font-bold text-white text-sm">{o.customer_name}</h3><p className="text-[11px] text-slate-400 font-mono" dir="ltr">+{o.canonical_phone || o.customer_phone}</p></div>
                    <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${o.urgency_tier === 'HOT' ? 'bg-rose-500/20 text-rose-300' : o.urgency_tier === 'WARM' ? 'bg-amber-500/20 text-amber-300' : 'bg-slate-800 text-slate-400'}`}>{o.urgency_tier}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300">{o.order_type} · {o.building_type}</span>
                    {o.sensing_status === 'AUTO_CONFIRMED' && <span className="px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300">تأكيد ذكي تلقائي</span>}
                    {(o.missing_fields || []).includes('budget') && <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300">ناقص الميزانية</span>}
                    {(o.policy_flags || []).map((pf: any, i: number) => <span key={i} className="px-2 py-0.5 rounded-md bg-rose-500/25 text-rose-200 font-bold">{pf.label_ar}</span>)}
                    {o.whatsapp_window_status === 'IN_24H' && <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300">🟢 24س</span>}
                  </div>
                  <p className="text-xs text-slate-300 line-clamp-2">{o.ai_summary_ar || o.notes || o.desired_area}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-800 pt-2.5">
                    <span>📍 {o.desired_area || o.city || 'غير محدد'}</span>
                    <span className="text-emerald-400 font-bold">{o.match_count || 0} عقار مطابق</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {['active', 'ai_inbox', 'missing'].includes(tab) && view === 'table' && (
            <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-800/80 text-slate-300"><tr><th className="p-3">العميل</th><th className="p-3">الغرض والنوع</th><th className="p-3">الحي</th><th className="p-3">الميزانية</th><th className="p-3">الحالة</th><th className="p-3">المستشار</th><th className="p-3">مطابقة</th></tr></thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredOrders.map((o: any) => (
                    <tr key={o.id} onClick={() => { setSelectedSignal(null); setSelectedOrder(o); }} className="hover:bg-slate-800/60 cursor-pointer">
                      <td className="p-3 font-bold text-white">{o.customer_name}<div className="text-[10px] text-slate-400 font-mono" dir="ltr">+{o.canonical_phone}</div></td>
                      <td className="p-3">{o.order_type} · {o.building_type}</td><td className="p-3">{o.desired_area}</td>
                      <td className="p-3">{Number(o.budget_max) > 0 ? Number(o.budget_max).toLocaleString() : 'ناقص'}</td>
                      <td className="p-3">{o.sensing_status}</td><td className="p-3">{o.assigned_agent_name || '-'}</td>
                      <td className="p-3 text-emerald-400 font-bold">{o.match_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'owners' && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {ownerSignals.map((s: any) => {
                const ai = s.ai_payload || {};
                return (
                  <div key={s.id} onClick={() => { setSelectedOrder(null); setSelectedSignal(s); }} className="cursor-pointer rounded-2xl bg-slate-900 border border-purple-500/40 hover:border-amber-400 p-4 space-y-2.5">
                    <div className="flex justify-between"><h3 className="font-bold text-white text-sm">{s.customer_name || s.canonical_phone}</h3><span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${s.routed_brokerage_agreement_id ? 'bg-emerald-500/20 text-emerald-300' : 'bg-purple-500/20 text-purple-300'}`}>{s.routed_brokerage_agreement_id ? 'تم التحويل للوساطة' : 'عرض مالك جديد'}</span></div>
                    <p className="text-xs text-slate-300 line-clamp-2">{ai.owner_summary_ar || 'مالك يعرض عقاراً'}</p>
                    <div className="flex justify-between text-[11px] text-amber-300 border-t border-slate-800 pt-2"><span>{ai.offered_purpose || '-'} · {ai.offered_district || ai.offered_city || '-'}</span><span>{ai.asking_price ? `${Number(ai.asking_price).toLocaleString()} ر.س` : 'السعر عند التواصل'}</span></div>
                  </div>
                );
              })}
            </div>
          )}
          {tab === 'filtered' && (
            <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-800/80 text-slate-300"><tr><th className="p-3">الرقم والاسم</th><th className="p-3">التصنيف</th><th className="p-3">الملخص</th><th className="p-3">استعادة بضغطة واحدة</th></tr></thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredSignals.map((s: any) => (
                    <tr key={s.id}><td className="p-3 font-bold">{s.customer_name || s.canonical_phone}<div className="text-[10px] text-slate-400 font-mono" dir="ltr">+{s.canonical_phone}</div></td><td className="p-3">{s.contact_role}</td><td className="p-3 text-slate-400">{(s.ai_payload?.ai_summary_ar || '').slice(0, 90)}</td><td className="p-3 flex gap-1.5"><button onClick={() => overrideRole(s.id, 'TENANT')} className="rounded-lg bg-sky-500/20 text-sky-300 px-2.5 py-1">مستأجر</button><button onClick={() => overrideRole(s.id, 'BUYER')} className="rounded-lg bg-emerald-500/20 text-emerald-300 px-2.5 py-1">مشتري</button><button onClick={() => overrideRole(s.id, 'OWNER_LANDLORD')} className="rounded-lg bg-purple-500/20 text-purple-300 px-2.5 py-1">مالك</button></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <ManualOrderQuickModal open={manualOpen} onClose={() => setManualOpen(false)} onCreated={() => { notify('تمت إضافة الطلب اليدوي'); load(); }} />
      <OrderIntelligenceDrawer order={selectedOrder} signal={selectedSignal} employees={data.employees} onClose={() => { setSelectedOrder(null); setSelectedSignal(null); }} onRefresh={load} onToast={notify} />
    </div>
  );
}
