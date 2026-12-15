import { canonicalSaudiPhone, normalizeSaudiPhone } from '@/lib/phone';
import { NextRequest } from 'next/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

function normalizePhone(raw: string): string {
  const digits = (raw || '')
    .replace(/[٠-٩۰-۹]/g, (d) =>
      String('٠١٢٣٤٥٦٧٨٩'.includes(d) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(d) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    )
    .replace(/\D/g, '');
  if (/^009665\d{8}$/.test(digits)) return digits.slice(2);
  if (/^9665\d{8}$/.test(digits)) return digits;
  if (/^05\d{8}$/.test(digits)) return '966' + digits.slice(1);
  if (/^5\d{8}$/.test(digits)) return '966' + digits;
  return digits;
}

async function safeSelect<T>(p: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  try {
    const r = await p;
    return Array.isArray(r.data) ? r.data : [];
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  try {
    const { profile } = await requireIdentity(req);
    if (String(profile.account.role || '').toUpperCase() === 'TENANT') {
      throw new PortalError(403, 'صلاحية غير كافية');
    }

    const client = adminClient();
    const [leads, acts, orders, signals, tenants, lessors, contracts, agreements, properties] = await Promise.all([
      safeSelect<any>(client.from('crm_leads').select('*').order('created_at', { ascending: false }).limit(3000)),
      safeSelect<any>(client.from('crm_activities').select('lead_id, activity_type, created_at').in('activity_type', ['CALL', 'WHATSAPP']).order('created_at', { ascending: false }).limit(2000)),
      safeSelect<any>(client.from('customer_orders').select('*').order('created_at', { ascending: false }).limit(2000)),
      safeSelect<any>(client.from('customer_order_signals').select('*').limit(2000)),
      safeSelect<any>(client.from('tenants').select('*').limit(2000)),
      safeSelect<any>(client.from('lessors').select('*').limit(2000)),
      safeSelect<any>(client.from('contracts').select('*').limit(2000)),
      safeSelect<any>(client.from('brokerage_agreements').select('*').limit(2000)),
      safeSelect<any>(client.from('properties').select('*').order('created_at', { ascending: false }).limit(1000)),
    ]);

    const actMap = new Map<string, { channel: string; lastAt: string }>();
    for (const a of acts) {
      if (a.lead_id && !actMap.has(a.lead_id)) {
        actMap.set(a.lead_id, {
          channel: a.activity_type === 'CALL' ? 'مكالمة هاتف' : 'واتساب هاتف',
          lastAt: a.created_at || '',
        });
      }
    }

    const byPhone = new Map<string, any>();
    const upsert = (entry: any) => {
      const canonical = normalizePhone(String(entry.rawPhone || ''));
      if (!canonical || canonical.length < 8) return;
      const cur = byPhone.get(canonical);
      const cleanName = String(entry.name || '').trim();
      const placeholder = !cleanName || /^(عميل|عميل هاتف|\+?966|05|\d{7,})/.test(cleanName);
      if (!cur) {
        byPhone.set(canonical, {
          id: entry.id || `ph-${canonical}`,
          name: cleanName || `عميل ${canonical.slice(-4)}`,
          phone: String(entry.rawPhone || `+${canonical}`).trim(),
          canonical_phone: canonical,
          channel: entry.channel || 'CRM',
          is_hatif: Boolean(entry.is_hatif),
          last_activity_at: entry.last_activity_at || '',
          linked_property_id: entry.linked_property_id || null,
          preferred_city: entry.preferred_city || null,
          preferred_district: entry.preferred_district || null,
          preferred_property_type: entry.preferred_property_type || null,
          budget_max: entry.budget_max ? Number(entry.budget_max) : null,
          notes: entry.notes || null,
        });
      } else {
        if (/^(عميل|عميل هاتف|\+?966|05|\d{7,})/.test(cur.name) && !placeholder) cur.name = cleanName;
        if (entry.is_hatif && !cur.is_hatif) { cur.is_hatif = true; cur.channel = entry.channel; }
        if (!cur.linked_property_id && entry.linked_property_id) cur.linked_property_id = entry.linked_property_id;
        if (!cur.preferred_city && entry.preferred_city) cur.preferred_city = entry.preferred_city;
        if (!cur.preferred_district && entry.preferred_district) cur.preferred_district = entry.preferred_district;
        if (!cur.preferred_property_type && entry.preferred_property_type) cur.preferred_property_type = entry.preferred_property_type;
        if (!cur.budget_max && entry.budget_max) cur.budget_max = Number(entry.budget_max);
        if (!cur.notes && entry.notes) cur.notes = entry.notes;
      }
    };

    for (const l of leads) {
      const act = actMap.get(l.id);
      const isHatif = String(l.lead_code || '').startsWith('HT-') || ['PHONE', 'WHATSAPP'].includes(String(l.source || '').toUpperCase()) || Boolean(act);
      upsert({ id: l.id, name: l.name, rawPhone: l.phone, channel: act?.channel || 'عميل CRM', is_hatif: isHatif, last_activity_at: act?.lastAt || l.created_at, preferred_city: l.preferred_city, preferred_district: l.preferred_district, preferred_property_type: l.preferred_property_type, budget_max: l.budget_max, notes: l.notes });
    }
    for (const o of orders) upsert({ id: `ord-${o.id}`, name: o.customer_name, rawPhone: o.customer_phone || o.canonical_phone, channel: 'رادار الطلبات', is_hatif: true, last_activity_at: o.created_at, preferred_city: o.city, preferred_district: o.desired_area, preferred_property_type: [o.building_type, o.order_type].filter(Boolean).join(' - '), budget_max: o.budget_max, notes: o.notes });
    for (const s of signals) upsert({ id: `sig-${s.id}`, name: s.customer_name, rawPhone: s.canonical_phone, channel: 'إشارات هاتف', is_hatif: true, last_activity_at: s.last_processed_activity_at });
    for (const c of contracts) upsert({ id: `cnt-${c.id}`, name: c.tenant_name, rawPhone: c.tenant_phone, channel: 'عقد إيجار', linked_property_id: c.property_id, budget_max: c.rent_amount, last_activity_at: c.created_at });
    for (const b of agreements) upsert({ id: `brk-${b.id}`, name: b.client_name || b.lessor_name, rawPhone: b.client_phone, channel: 'اتفاقية وساطة', linked_property_id: b.property_id, budget_max: b.deal_amount, last_activity_at: b.created_at });
    for (const t of tenants) upsert({ id: `tnt-${t.id}`, name: t.name, rawPhone: t.phone, channel: 'مستأجر', notes: t.notes, last_activity_at: t.created_at });
    for (const lr of lessors) upsert({ id: `lsr-${lr.id}`, name: lr.name, rawPhone: lr.phone, channel: 'مالك / مؤجر', last_activity_at: lr.created_at });

    const contacts = Array.from(byPhone.values()).sort((a, b) => Number(b.is_hatif) - Number(a.is_hatif) || (b.last_activity_at || '').localeCompare(a.last_activity_at || ''));
    return json({ contacts, properties });
  } catch (err) {
    return apiError(err);
  }
}
