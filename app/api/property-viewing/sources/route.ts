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

function isPlaceholderName(name: string): boolean {
  const s = (name || '').trim();
  if (!s) return true;
  return /^(عميل|عميل هاتف|\+?966|05|\d{7,})/.test(s);
}

interface UnifiedContact {
  id: string;
  name: string;
  phone: string;
  canonical_phone: string;
  channel: string;
  is_hatif: boolean;
  last_activity_at: string;
  linked_property_id: string | null;
  preferred_city: string | null;
  preferred_district: string | null;
  preferred_property_type: string | null;
  budget_max: number | null;
  notes: string | null;
}

async function safeSelect<T>(promise: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  try {
    const res = await promise;
    return Array.isArray(res.data) ? res.data : [];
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

    const [
      leads,
      acts,
      orders,
      signals,
      tenants,
      lessors,
      contracts,
      agreements,
      managed,
      employees,
      properties,
    ] = await Promise.all([
      safeSelect<any>(
        client
          .from('crm_leads')
          .select('id, lead_code, name, phone, source, preferred_city, preferred_district, preferred_property_type, budget_max, notes, created_at')
          .not('phone', 'is', null)
          .order('created_at', { ascending: false })
          .limit(3000)
      ),
      safeSelect<any>(
        client
          .from('crm_activities')
          .select('lead_id, activity_type, created_at')
          .in('activity_type', ['CALL', 'WHATSAPP'])
          .order('created_at', { ascending: false })
          .limit(2000)
      ),
      safeSelect<any>(
        client
          .from('customer_orders')
          .select('id, customer_name, customer_phone, canonical_phone, order_type, building_type, city, desired_area, budget_max, notes, created_at')
          .order('created_at', { ascending: false })
          .limit(2000)
      ),
      safeSelect<any>(
        client
          .from('customer_order_signals')
          .select('id, customer_name, canonical_phone, contact_role, last_processed_activity_at')
          .limit(2000)
      ),
      safeSelect<any>(
        client.from('tenants').select('id, name, phone, notes, created_at').not('phone', 'is', null).limit(2000)
      ),
      safeSelect<any>(
        client.from('lessors').select('id, name, phone, created_at').not('phone', 'is', null).limit(2000)
      ),
      safeSelect<any>(
        client
          .from('contracts')
          .select('id, tenant_name, tenant_phone, property_id, property_name, rent_amount, created_at')
          .not('tenant_phone', 'is', null)
          .limit(2000)
      ),
      safeSelect<any>(
        client
          .from('brokerage_agreements')
          .select('id, client_name, client_phone, lessor_name, property_id, property_name, deal_amount, created_at')
          .not('client_phone', 'is', null)
          .limit(2000)
      ),
      safeSelect<any>(
        client
          .from('managed_properties')
          .select('id, owner_name, owner_phone, property_id, property_name, created_at')
          .not('owner_phone', 'is', null)
          .limit(2000)
      ),
      safeSelect<any>(
        client.from('employees').select('id, name, phone, job_title, created_at').not('phone', 'is', null).limit(500)
      ),
      safeSelect<any>(
        client
          .from('properties')
          .select(
            'id, property_name, property_code, license_number, property_type, property_kind, city, district, address, price, price_period, rooms, rooms_count, lounges, bathrooms, unit_number, building_name, latitude, longitude, map_purposes, status, notes, spreadsheet_details'
          )
          .order('created_at', { ascending: false })
          .limit(1000)
      ),
    ]);

    const hatifLeadAct = new Map<string, { channel: string; lastAt: string }>();
    for (const a of acts) {
      if (a.lead_id && !hatifLeadAct.has(a.lead_id)) {
        hatifLeadAct.set(a.lead_id, {
          channel: a.activity_type === 'CALL' ? 'مكالمة هاتف' : 'واتساب هاتف',
          lastAt: a.created_at || '',
        });
      }
    }

    const byPhone = new Map<string, UnifiedContact>();

    const upsert = (entry: Partial<UnifiedContact> & { rawPhone: string; channel: string }) => {
      const canonical = normalizePhone(entry.rawPhone);
      if (!canonical || canonical.length < 8) return;
      const existing = byPhone.get(canonical);
      const cleanName = String(entry.name || '').trim();
      if (!existing) {
        byPhone.set(canonical, {
          id: entry.id || `ph-${canonical}`,
          name: cleanName || `عميل ${canonical.slice(-4)}`,
          phone: String(entry.rawPhone || `+${canonical}`).trim(),
          canonical_phone: canonical,
          channel: entry.channel,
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
        if (isPlaceholderName(existing.name) && cleanName && !isPlaceholderName(cleanName)) {
          existing.name = cleanName;
        }
        if (entry.is_hatif && !existing.is_hatif) {
          existing.is_hatif = true;
          existing.channel = entry.channel;
        }
        if (!existing.linked_property_id && entry.linked_property_id) {
          existing.linked_property_id = entry.linked_property_id;
        }
        if (!existing.preferred_city && entry.preferred_city) existing.preferred_city = entry.preferred_city;
        if (!existing.preferred_district && entry.preferred_district) existing.preferred_district = entry.preferred_district;
        if (!existing.preferred_property_type && entry.preferred_property_type) {
          existing.preferred_property_type = entry.preferred_property_type;
        }
        if (!existing.budget_max && entry.budget_max) existing.budget_max = Number(entry.budget_max);
        if (!existing.notes && entry.notes) existing.notes = entry.notes;
      }
    };

    for (const l of leads) {
      const act = hatifLeadAct.get(l.id);
      const isHatif =
        String(l.lead_code || '').startsWith('HT-') ||
        ['PHONE', 'WHATSAPP'].includes(String(l.source || '').toUpperCase()) ||
        Boolean(act);
      upsert({
        id: l.id,
        name: l.name,
        rawPhone: l.phone,
        channel: act?.channel || (l.source === 'PHONE' ? 'مكالمة هاتف' : l.source === 'WHATSAPP' ? 'واتساب هاتف' : 'عميل CRM'),
        is_hatif: isHatif,
        last_activity_at: act?.lastAt || l.created_at || '',
        preferred_city: l.preferred_city,
        preferred_district: l.preferred_district,
        preferred_property_type: l.preferred_property_type,
        budget_max: l.budget_max,
        notes: l.notes,
      });
    }

    for (const o of orders) {
      upsert({
        id: `ord-${o.id}`,
        name: o.customer_name,
        rawPhone: o.customer_phone || o.canonical_phone || '',
        channel: 'رادار الطلبات',
        is_hatif: true,
        last_activity_at: o.created_at || '',
        preferred_city: o.city,
        preferred_district: o.desired_area,
        preferred_property_type: [o.building_type, o.order_type].filter(Boolean).join(' - ') || null,
        budget_max: o.budget_max,
        notes: o.notes,
      });
    }

    for (const s of signals) {
      upsert({
        id: `sig-${s.id}`,
        name: s.customer_name,
        rawPhone: s.canonical_phone || '',
        channel: 'إشارات هاتف',
        is_hatif: true,
        last_activity_at: s.last_processed_activity_at || '',
      });
    }

    for (const c of contracts) {
      upsert({
        id: `cnt-${c.id}`,
        name: c.tenant_name,
        rawPhone: c.tenant_phone,
        channel: 'عقد إيجار',
        linked_property_id: c.property_id,
        budget_max: c.rent_amount,
        last_activity_at: c.created_at || '',
      });
    }

    for (const b of agreements) {
      upsert({
        id: `brk-${b.id}`,
        name: b.client_name || b.lessor_name,
        rawPhone: b.client_phone,
        channel: 'اتفاقية وساطة',
        linked_property_id: b.property_id,
        budget_max: b.deal_amount,
        last_activity_at: b.created_at || '',
      });
    }

    for (const m of managed) {
      upsert({
        id: `mng-${m.id}`,
        name: m.owner_name,
        rawPhone: m.owner_phone,
        channel: 'إدارة أملاك',
        linked_property_id: m.property_id,
        last_activity_at: m.created_at || '',
      });
    }

    for (const t of tenants) {
      upsert({ id: `tnt-${t.id}`, name: t.name, rawPhone: t.phone, channel: 'مستأجر', notes: t.notes, last_activity_at: t.created_at || '' });
    }

    for (const lr of lessors) {
      upsert({ id: `lsr-${lr.id}`, name: lr.name, rawPhone: lr.phone, channel: 'مالك / مؤجر', last_activity_at: lr.created_at || '' });
    }

    for (const e of employees) {
      upsert({ id: `emp-${e.id}`, name: e.name, rawPhone: e.phone, channel: e.job_title || 'موظف', last_activity_at: e.created_at || '' });
    }

    const contacts = Array.from(byPhone.values()).sort((a, b) => {
      if (Number(b.is_hatif) !== Number(a.is_hatif)) return Number(b.is_hatif) - Number(a.is_hatif);
      return (b.last_activity_at || '').localeCompare(a.last_activity_at || '');
    });

    return json({ contacts, properties, totalContacts: contacts.length });
  } catch (err) {
    return apiError(err);
  }
}
