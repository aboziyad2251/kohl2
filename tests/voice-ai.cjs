const assert = require('assert/strict');
const { loadTS } = require('./load-ts.cjs');

const SECRET = 'voice_ai_test_secret_1234567890';
process.env.VOICE_AI_SECRET = SECRET;

const voiceAi = loadTS('lib/integrations/voiceAi.ts');

// 1. Auth checks: Bearer, x-voice-ai-secret, ?token=, missing, invalid, unconfigured
{
  const bearerReq = new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SECRET}` },
  });
  assert.equal(voiceAi.verifyVoiceAiAuth(bearerReq).ok, true);

  const headerReq = new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
    method: 'POST',
    headers: { 'x-voice-ai-secret': SECRET },
  });
  assert.equal(voiceAi.verifyVoiceAiAuth(headerReq).ok, true);

  const queryReq = new Request(
    `https://app.kohlestate-ksa.online/api/voice-ai/search-properties?token=${encodeURIComponent(SECRET)}`,
    { method: 'POST' }
  );
  assert.equal(voiceAi.verifyVoiceAiAuth(queryReq).ok, true);

  const badReq = new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong_secret_value_0000' },
  });
  assert.equal(voiceAi.verifyVoiceAiAuth(badReq).status, 401);

  const missingReq = new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
    method: 'POST',
  });
  assert.equal(voiceAi.verifyVoiceAiAuth(missingReq).status, 401);

  process.env.VOICE_AI_SECRET = '';
  assert.equal(voiceAi.verifyVoiceAiAuth(bearerReq).status, 503);
  process.env.VOICE_AI_SECRET = SECRET;
}

// 2. Natural Arabic TTS title cleaning (strip internal codes like ZAD-19,20)
{
  const cleaned1 = voiceAi.cleanTitleForSpeech('ZAD-19,20', 'APARTMENT', 'شقة');
  assert.equal(cleaned1, 'شقة');
  assert.ok(!/ZAD|19|20/i.test(cleaned1));

  const cleaned2 = voiceAi.cleanTitleForSpeech('ZAD-19,20 — شقة فاخرة بالسلامة', 'APARTMENT', 'شقة');
  assert.ok(!/ZAD|19|20/i.test(cleaned2));
  assert.ok(cleaned2.includes('شقة'));

  const cleaned3 = voiceAi.cleanTitleForSpeech('مشروع السلامة (KR-04) - 201', 'VILLA', 'فيلا');
  assert.ok(!/KR|201/i.test(cleaned3));
  assert.ok(cleaned3.includes('فيلا'));
}

// 3. Strict SALE vs RENT filtering & natural spoken_summary_ar
{
  const sampleProperties = [
    {
      id: 'p-sale-1',
      property_name: 'ZAD-19,20',
      property_kind: 'APARTMENT',
      property_type: 'شقة',
      city: 'جدة',
      district: 'السلامة',
      price: 650000,
      rooms: 4,
      status: 'متاح',
      map_purposes: ['SALE'],
    },
    {
      id: 'p-rent-1',
      property_name: 'APT-105 السلامة',
      property_kind: 'APARTMENT',
      property_type: 'شقة',
      city: 'جدة',
      district: 'السلامة',
      price: 38000,
      price_period: 'سنوي',
      rooms: 3,
      status: 'متاح',
      map_purposes: ['RENT'],
    },
    {
      id: 'p-sold-1',
      property_name: 'فيلا السلامة',
      property_kind: 'VILLA',
      property_type: 'فيلا',
      city: 'جدة',
      district: 'السلامة',
      price: 1500000,
      rooms: 6,
      status: 'مباع',
      map_purposes: ['SALE'],
    },
  ];

  const saleMatches = voiceAi.filterAndRankProperties(sampleProperties, {
    purpose: 'SALE',
    district: 'السلامة',
  });
  assert.equal(saleMatches.length, 1);
  assert.equal(saleMatches[0].id, 'p-sale-1');
  assert.equal(saleMatches[0].spoken_title, 'شقة');
  assert.equal(saleMatches[0].price_spoken, '650 ألف ريال');

  const summary = voiceAi.buildSpokenSummaryAr(saleMatches, { purpose: 'SALE', district: 'السلامة' });
  assert.ok(!summary.includes('ZAD'));
  assert.ok(!summary.includes('ر.س'));
  assert.ok(summary.includes('السلامة'));
  assert.ok(summary.includes('650 ألف ريال'));

  const rentMatches = voiceAi.filterAndRankProperties(sampleProperties, {
    purpose: 'RENT',
    district: 'السلامة',
  });
  assert.equal(rentMatches.length, 1);
  assert.equal(rentMatches[0].id, 'p-rent-1');
  assert.equal(rentMatches[0].price_spoken, '38 ألف ريال سنوياً');
}

// 4. Riyadh shift schedule (Asia/Riyadh = UTC+3)
{
  // Saturday 11:00 Riyadh = Saturday 08:00 UTC -> Orjwan
  const satMorning = voiceAi.getRiyadhShiftState(new Date('2026-12-05T08:00:00Z'));
  assert.equal(satMorning.active, true);
  assert.equal(satMorning.shift.name, 'Orjwan');
  assert.equal(satMorning.shift.phone, '966549089049');

  // Saturday 19:00 Riyadh = Saturday 16:00 UTC -> Mohammed
  const satEvening = voiceAi.getRiyadhShiftState(new Date('2026-12-05T16:00:00Z'));
  assert.equal(satEvening.active, true);
  assert.equal(satEvening.shift.name, 'Mohammed');
  assert.equal(satEvening.shift.phone, '966530656998');

  // Friday 14:00 Riyadh = Friday 11:00 UTC -> Silent
  const friday = voiceAi.getRiyadhShiftState(new Date('2026-12-04T11:00:00Z'));
  assert.equal(friday.active, false);
  assert.equal(friday.shift, null);

  // Sunday 23:30 Riyadh = Sunday 20:30 UTC -> Silent
  const lateNight = voiceAi.getRiyadhShiftState(new Date('2026-12-06T20:30:00Z'));
  assert.equal(lateNight.active, false);
  assert.equal(lateNight.shift, null);
}

// 5. Route tests: /api/voice-ai/search-properties and /api/voice-ai/escalate
(async () => {
  const insertedLeads = [];
  const insertedActivities = [];
  const sentWhatsApps = [];

  const mockSupabase = {
    from(table) {
      if (table === 'properties') {
        return {
          select() {
            return {
              async limit() {
                return {
                  data: [
                    {
                      id: 'prop-1',
                      property_name: 'ZAD-19,20',
                      property_kind: 'APARTMENT',
                      property_type: 'شقة',
                      city: 'جدة',
                      district: 'السلامة',
                      price: 720000,
                      rooms: 4,
                      status: 'متاح',
                      map_purposes: ['SALE'],
                    },
                  ],
                  error: null,
                };
              },
            };
          },
        };
      }
      if (table === 'crm_leads') {
        return {
          select() {
            return {
              in() {
                return {
                  async limit() {
                    return { data: [], error: null };
                  },
                };
              },
            };
          },
          async insert(row) {
            insertedLeads.push(row);
            return { data: row, error: null };
          },
          update() {
            return {
              async eq() {
                return { data: null, error: null };
              },
            };
          },
        };
      }
      if (table === 'crm_activities') {
        return {
          async insert(row) {
            insertedActivities.push(row);
            return { data: row, error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };

  const hatifMock = {
    normalizeHatifPhone: (v) => {
      const n = String(v).replace(/\D+/g, '');
      if (/^05\d{8}$/.test(n)) return '+966' + n.slice(1);
      if (/^9665\d{8}$/.test(n)) return '+' + n;
      throw new Error('invalid');
    },
    sendHatifWhatsAppText: async (params) => {
      sentWhatsApps.push(params);
      return { ok: true };
    },
  };

  const searchRoute = loadTS('app/api/voice-ai/search-properties/route.ts', {
    '@/lib/audit/server': { withAudit: (h) => h },
    '@/lib/portal/server': { adminClient: () => mockSupabase },
    '@/lib/integrations/voiceAi': voiceAi,
  });

  // Unauthorized rejected
  const unauthRes = await searchRoute.POST(
    new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose: 'SALE', district: 'السلامة' }),
    })
  );
  assert.equal(unauthRes.status, 401);

  // Authorized via Bearer succeeds with clean spoken_summary_ar
  const searchRes = await searchRoute.POST(
    new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify({ purpose: 'SALE', district: 'السلامة' }),
    })
  );
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.ok, true);
  assert.equal(searchJson.count, 1);
  assert.ok(!searchJson.spoken_summary_ar.includes('ZAD'));
  assert.ok(searchJson.spoken_summary_ar.includes('720 ألف ريال'));

  // Escalate route during active shift (Orjwan) vs silent shift (Friday)
  const activeVoiceAi = {
    ...voiceAi,
    getRiyadhShiftState: () => ({
      active: true,
      weekday: 'Sat',
      hour: 12,
      shift: {
        name: 'Orjwan',
        crmName: 'أرجوان إبراهيم سخاخني',
        employeeId: '78179426-a303-4aea-9563-640606b51cb2',
        phone: '966549089049',
      },
    }),
  };

  const escalateActive = loadTS('app/api/voice-ai/escalate/route.ts', {
    '@/lib/audit/server': { withAudit: (h) => h },
    '@/lib/portal/server': { adminClient: () => mockSupabase },
    '@/lib/integrations/hatif': hatifMock,
    '@/lib/integrations/voiceAi': activeVoiceAi,
  });

  const escRes = await escalateActive.POST(
    new Request(
      `https://app.kohlestate-ksa.online/api/voice-ai/escalate?token=${encodeURIComponent(SECRET)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'أبو زياد',
          phone: '0501234567',
          purpose: 'SALE',
          district: 'السلامة',
          summary: 'يرغب في معاينة شقة غداً',
        }),
      }
    )
  );
  assert.equal(escRes.status, 200);
  const escJson = await escRes.json();
  assert.equal(escJson.ok, true);
  assert.equal(escJson.lead_created, true);
  assert.equal(escJson.notified_advisor, true);
  assert.equal(escJson.assigned_advisor.name, 'Orjwan');
  assert.equal(insertedLeads.length, 1);
  assert.equal(insertedLeads[0].phone, '+966501234567');
  assert.equal(sentWhatsApps.length, 1);
  assert.equal(sentWhatsApps[0].toNumber, '966549089049');

  // Silent hours escalation (logs lead in CRM, sends NO WhatsApp)
  const silentVoiceAi = {
    ...voiceAi,
    getRiyadhShiftState: () => ({ active: false, weekday: 'Fri', hour: 15, shift: null }),
  };
  const escalateSilent = loadTS('app/api/voice-ai/escalate/route.ts', {
    '@/lib/audit/server': { withAudit: (h) => h },
    '@/lib/portal/server': { adminClient: () => mockSupabase },
    '@/lib/integrations/hatif': hatifMock,
    '@/lib/integrations/voiceAi': silentVoiceAi,
  });

  const silentRes = await escalateSilent.POST(
    new Request('https://app.kohlestate-ksa.online/api/voice-ai/escalate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voice-ai-secret': SECRET,
      },
      body: JSON.stringify({
        name: 'سعود',
        phone: '0559998877',
        purpose: 'RENT',
        summary: 'استفسار شقة للإيجار',
      }),
    })
  );
  assert.equal(silentRes.status, 200);
  const silentJson = await silentRes.json();
  assert.equal(silentJson.ok, true);
  assert.equal(silentJson.shift_active, false);
  assert.equal(silentJson.notified_advisor, false);
  assert.equal(sentWhatsApps.length, 1); // unchanged — silent during Friday!

  console.log(
    'PASS Voice AI suite: auth (Bearer/header/query/401/503), TTS title cleanup, strict SALE/RENT search, Riyadh shift routing, CRM lead logging, and off-hours silence verified.'
  );
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
