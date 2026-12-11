'use client';

export default function EliteMatchPage() {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl glass-panel border border-slate-800 px-4 py-3">
        <div>
          <h1 className="text-base font-bold text-white">محرك ترشيح النخبة (Top 20)</h1>
          <p className="text-xs text-slate-400">ترشيح أفضل 20 عميلاً للصفقات الخاصة وخطط التفاوض وحماية السعر</p>
        </div>
        <a
          href="https://match.kohlestate-ksa.online"
          target="_blank"
          rel="noopener noreferrer"
          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition"
        >
          فتح في نافذة مستقلة ↗
        </a>
      </div>
      <iframe
        src="https://match.kohlestate-ksa.online"
        title="محرك ترشيح النخبة - كحل العقارية"
        allow="clipboard-write"
        className="w-full h-[calc(100vh-12rem)] min-h-[720px] rounded-2xl border border-slate-800 bg-[#070b14]"
      />
    </div>
  );
}
