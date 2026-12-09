'use client';

import React from 'react';

export default function DailyOperationsDashboardPage() {
  const url = 'https://dashboard.kohlestate-ksa.online';
  return (
    <div className="flex flex-col h-[calc(100vh-5rem)] w-full gap-2">
      <div className="flex items-center justify-between px-3 py-2 bg-white border border-slate-200 rounded-xl shadow-sm">
        <div>
          <h1 className="text-base font-bold text-slate-800">Dashboard Daily Operations</h1>
          <p className="text-xs text-slate-500">لوحة العمل اليومي · متزامنة مع هاتف ونظام كحل</p>
        </div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition"
        >
          فتح في نافذة مستقلة ↗
        </a>
      </div>
      <iframe
        src={url}
        title="Dashboard Daily Operations"
        className="w-full flex-1 rounded-xl border border-slate-200 bg-white shadow-sm"
        allow="clipboard-read; clipboard-write"
      />
    </div>
  );
}
