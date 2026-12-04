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
  assert.equal(rentMatches[0].price_spoken, '38 ألف ريال في السنة');
}

// 3b. Real ERP schema features: spreadsheet_details, Arabic<->English cities, district hamza normalization, active contracts
{
  const erpProperties = [
    {
      id: 'p-excel-1',
      property_name: 'برج الحمراء — شقة 12',
      property_kind: 'APARTMENT',
      property_type: 'Residential',
      city: 'Jeddah',
      district: 'الحمراء',
      address: 'حي الحمراء - جدة',
      price: null,
      rooms: null,
      units_count: 1,
      map_purposes: ['RENT'],
      spreadsheet_details: {
        apartment_number: '12',
        rooms: 3,
        price_text: '42,000 سنوي',
        notes: 'شقة مجددة بالكامل',
      },
    },
    {
      id: 'p-occupied-1',
      property_name: 'شقة مؤجرة بعقد نشط',
      property_kind: 'APARTMENT',
      property_type: 'Residential',
      city: 'Jeddah',
      district: 'الحمراء',
      price: 36000,
      rooms: 3,
      units_count: 1,
      map_purposes: ['RENT'],
    },
    {
      id: 'p-building-1',
      property_name: 'عمارة السلامة السكنية',
      property_kind: 'BUILDING',
      property_type: 'Residential',
      city: 'جدة',
      district: 'السلامة',
      price: 45000,
      rooms: 4,
      units_count: 8,
      map_purposes: ['RENT'],
    },
  ];

  const occupied = new Set(['p-occupied-1', 'p-building-1']);
  const matches = voiceAi.filterAndRankProperties(
    erpProperties,
    { purpose: 'RENT', city: 'جدة', district: 'حي الحمرا', rooms: 3 },
    { occupiedPropertyIds: occupied }
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'p-excel-1');
  assert.equal(matches[0].rooms, 3);
  assert.equal(matches[0].price, 42000);
  assert.equal(matches[0].city, 'جدة');
  assert.equal(matches[0].price_spoken, '42 ألف ريال في السنة');

  // Multi-unit building stays available even with an active contract on one unit
  const multiUnitMatches = voiceAi.filterAndRankProperties(
    erpProperties,
    { purpose: 'RENT', city: 'Jeddah', district: 'السلامة' },
    { occupiedPropertyIds: occupied }
  );
  assert.equal(multiUnitMatches.length, 1);
  assert.equal(multiUnitMatches[0].id, 'p-building-1');

  // Nearby alternatives when requested district has 0 matches
  const noExact = voiceAi.filterAndRankProperties(
    erpProperties,
    { purpose: 'RENT', city: 'جدة', district: 'الشاطئ' },
    { occupiedPropertyIds: occupied }
  );
  assert.equal(noExact.length, 0);
  const alts = voiceAi.findAlternativeProperties(
    erpProperties,
    { purpose: 'RENT', city: 'جدة', district: 'الشاطئ' },
    { occupiedPropertyIds: occupied }
  );
  assert.equal(alts.length, 2);
  const districts = voiceAi.collectAvailableDistricts(
    erpProperties,
    { purpose: 'RENT', city: 'جدة' },
    { occupiedPropertyIds: occupied }
  );
  assert.ok(districts.includes('الحمراء'));
  assert.ok(districts.includes('السلامة'));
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
  const FORBIDDEN_NONEXISTENT_COLUMNS = ['price_period', 'rooms_count', 'status'];

  const mockSupabase = {
    from(table) {
      if (table === 'properties') {
        return {
          select(cols) {
            const colStr = String(cols || '');
            for (const badCol of FORBIDDEN_NONEXISTENT_COLUMNS) {
              if (colStr.split(/[\s,]+/).includes(badCol)) {
                return {
                  async limit() {
                    return {
                      data: null,
                      error: { code: '42703', message: `column properties.${badCol} does not exist` },
                    };
                  },
                };
              }
            }
            return {
              async limit() {
                return {
                  data: [
                    {
                      id: 'prop-1',
                      property_name: 'ZAD-19,20',
                      property_kind: 'APARTMENT',
                      property_type: 'Residential',
                      city: 'Jeddah',
                      district: 'السلامة',
                      address: 'حي السلامة - جدة',
                      price: 720000,
                      rooms: 4,
                      units_count: 1,
                      map_purposes: ['SALE'],
                    },
                    {
                      id: 'prop-rent-1',
                      property_name: 'عمارة النهضة — شقة 5',
                      property_kind: 'APARTMENT',
                      property_type: 'Residential',
                      city: 'جدة',
                      district: 'النهضة',
                      price: null,
                      rooms: null,
                      units_count: 1,
                      map_purposes: ['RENT'],
                      spreadsheet_details: {
                        rooms: 3,
                        price_text: '38,000 سنوي',
                        notes: 'قريبة من الخدمات',
                      },
                    },
                  ],
                  error: null,
                };
              },
            };
          },
        };
      }
      if (table === 'contracts') {
        return {
          select() {
            return {
              async limit() {
                return { data: [], error: null };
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

  // Authorized via Bearer succeeds with clean spoken_summary_ar & real schema query
  const searchRes = await searchRoute.POST(
    new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify({ purpose: 'SALE', city: 'جدة', district: 'السلامة' }),
    })
  );
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.ok, true);
  assert.equal(searchJson.count, 1);
  assert.equal(searchJson.total_catalog_checked, 2);
  assert.ok(!searchJson.spoken_summary_ar.includes('ZAD'));
  assert.ok(searchJson.spoken_summary_ar.includes('720 ألف ريال'));

  // Nested arguments payload + spreadsheet_details rental search works
  const nestedRes = await searchRoute.POST(
    new Request('https://app.kohlestate-ksa.online/api/voice-ai/search-properties', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': SECRET,
      },
      body: JSON.stringify({ arguments: { purpose: 'إيجار', district: 'النهضة' } }),
    })
  );
  assert.equal(nestedRes.status, 200);
  const nestedJson = await nestedRes.json();
  assert.equal(nestedJson.count, 1);
  assert.equal(nestedJson.properties[0].id, 'prop-rent-1');
  assert.equal(nestedJson.properties[0].price_spoken, '38 ألف ريال في السنة');

  // GET query params also supported
  const getRes = await searchRoute.GET(
    new Request(
      `https://app.kohlestate-ksa.online/api/voice-ai/search-properties?token=${encodeURIComponent(SECRET)}&purpose=RENT&district=${encodeURIComponent('الشاطئ')}`,
      { method: 'GET' }
    )
  );
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.count, 0);
  assert.equal(getJson.alternatives.length, 1);
  assert.ok(getJson.available_districts.includes('النهضة'));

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

  // Silent hours escalation (logs lead in CRM, sends NO WhatsApp, authentic Saudi phrasing)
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
  assert.ok(!silentJson.spoken_summary_ar.includes('حداشر'));
  assert.ok(silentJson.spoken_summary_ar.includes('أحدعش'));

  console.log(
    'PASS Voice AI suite: schema guard (no 42703), spreadsheet_details, Arabic/English cities, active contracts, GET/nested payloads, nearby alternatives, auth, Riyadh shift routing, and authentic Saudi phrasing verified.'
  );
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
