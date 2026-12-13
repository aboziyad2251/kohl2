import { NextRequest } from 'next/server';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const STAFF_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];

function normalizePhone(raw: string): string {
  const digits = (raw || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\D/g, '');
  if (/^009665\d{8}$/.test(digits)) return digits.slice(2);
  if (/^9665\d{8}$/.test(digits)) return digits;
  if (/^05\d{8}$/.test(digits)) return '966' + digits.slice(1);
  if (/^5\d{8}$/.test(digits)) return '966' + digits;
  return digits;
}

export async function GET(req: NextRequest) {
  try {
    const { profile } = await requireIdentity(req);
    if (!STAFF_ROLES.includes(profile.account.role)) {
      throw new PortalError(403, 'صلاحية غير كافية');
    }

    const client = adminClient();

    const [leadsRes, actsRes, propsRes] = await Promise.all([
      client
        .from('crm_leads')
        .select('id, lead_code, name, phone, source, stage, preferred_district, created_at')
        .not('phone', 'is', null)
        .order('created_at', { ascending: false })
        .limit(500),
      client
        .from('crm_activities')
        .select('lead_id, activity_type, created_by_name, created_at')
        .in('activity_type', ['CALL', 'WHATSAPP'])
        .order('created_at', { ascending: false })
        .limit(400),
      client
        .from('properties')
        .select(
          'id, property_name, property_code, license_number, property_type, property_kind, city, district, address, price, price_period, rooms, rooms_count, lounges, bathrooms, unit_number, building_name, latitude, longitude, map_purposes, status, notes, spreadsheet_details'
        )
        .order('created_at', { ascending: false })
        .limit(300),
    ]);

    const hatifLeadActivity = new Map<string, { channel: string; lastAt: string }>();
    for (const a of actsRes.data || []) {
      if (a.lead_id && !hatifLeadActivity.has(a.lead_id)) {
        hatifLeadActivity.set(a.lead_id, {
          channel: a.activity_type === 'CALL' ? 'مكالمة هاتف' : 'واتساب هاتف',
          lastAt: a.created_at,
        });
      }
    }

    const seenPhones = new Set<string>();
    const hatifContacts = (leadsRes.data || [])
      .map((l) => {
        const canonical = normalizePhone(String(l.phone || ''));
        const act = hatifLeadActivity.get(l.id);
        const isHatif =
          String(l.lead_code || '').startsWith('HT-') ||
          ['PHONE', 'WHATSAPP'].includes(String(l.source || '').toUpperCase()) ||
          Boolean(act);
        return {
          id: l.id,
          name: String(l.name || '').trim() || `عميل ${canonical.slice(-4)}`,
          phone: String(l.phone || '').trim(),
          canonical_phone: canonical,
          channel: act?.channel || (l.source === 'PHONE' ? 'مكالمة هاتف' : l.source === 'WHATSAPP' ? 'واتساب هاتف' : 'سجل CRM'),
          is_hatif: isHatif,
          last_activity_at: act?.lastAt || l.created_at,
        };
      })
      .filter((c) => {
        if (!c.canonical_phone || c.canonical_phone.length < 8) return false;
        if (seenPhones.has(c.canonical_phone)) return false;
        seenPhones.add(c.canonical_phone);
        return true;
      })
      .sort((a, b) => Number(b.is_hatif) - Number(a.is_hatif));

    return json({
      contacts: hatifContacts,
      properties: propsRes.data || [],
    });
  } catch (err) {
    return apiError(err);
  }
}
