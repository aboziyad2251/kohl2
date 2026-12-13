import { adminClient } from '@/lib/portal/server';

const normAr = (v?: string | null) =>
  (v || '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/(^|\s)حي\s+/g, ' ').trim();

export interface MatchedPropertyPreview {
  id: string; property_code: string | null; title: string; district: string;
  city: string; price: number; rooms: number | null; purposes: string[]; score: number;
}

export function matchPropertiesForOrder(order: Record<string, any>, props: Record<string, any>[]): MatchedPropertyPreview[] {
  const wantSale = order.order_type === 'شراء' || order.order_type === 'استثمار';
  const wantRent = order.order_type === 'إيجار';
  const dists = (Array.isArray(order.desired_districts) ? order.desired_districts : [])
    .concat(order.desired_area ? String(order.desired_area).split(/[،,]/) : []).map(normAr).filter((d) => d && d !== 'غير محدد');
  const budgetMax = Number(order.budget_max || 0);
  const roomsMin = Number(order.rooms_min || 0);
  const out: MatchedPropertyPreview[] = [];
  for (const p of props) {
    const purposes: string[] = Array.isArray(p.map_purposes) ? p.map_purposes : [];
    if (wantSale && purposes.length && !purposes.includes('SALE')) continue;
    if (wantRent && purposes.length && !purposes.includes('RENT')) continue;
    let score = 30;
    const pDist = normAr(p.district || p.address || '');
    const pCity = normAr(p.city || '');
    if (dists.some((d) => pDist.includes(d) || d.includes(pDist))) score += 30;
    else if (order.city && pCity.includes(normAr(order.city))) score += 10;
    const price = Number(p.price || 0);
    if (budgetMax > 0 && price > 0) {
      if (price <= budgetMax) score += 25;
      else if (price <= budgetMax * 1.15) score += 15;
      else continue;
    }
    const rooms = Number(p.rooms ?? p.rooms_count ?? 0) || null;
    if (roomsMin > 0 && rooms && rooms >= roomsMin) score += 15;
    if (score >= 45) out.push({ id: p.id, property_code: p.property_code || null, title: p.property_name || 'عقار', district: p.district || '-', city: p.city || '-', price, rooms, purposes, score: Math.min(100, score) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}
export async function loadRadarWorkspace() {
  const db = adminClient();
  const waCutoff = new Date(Date.now() - (23 * 60 + 50) * 60 * 1000).toISOString();
  const [ordRes, sigRes, viewRes, propRes, empRes, waInRes] = await Promise.all([
    db.from('customer_orders').select('*').order('updated_at', { ascending: false }).limit(500),
    db.from('customer_order_signals').select('*').order('updated_at', { ascending: false }).limit(600),
    db.from('v_unified_lead_intelligence').select('canonical_phone,whatsapp_window_status,last_interaction_at,total_interactions').limit(1000),
    db.from('properties').select('id,property_code,property_name,city,district,address,price,rooms,rooms_count,map_purposes,status').limit(400),
    db.from('employees').select('id,name,phone,job_title,status').eq('status', 'ACTIVE').order('name'),
    db.from('crm_activities').select('lead_id,created_at').eq('activity_type', 'WHATSAPP').eq('created_by_name', 'هاتف · ربط تلقائي').gte('created_at', waCutoff).order('created_at', { ascending: false }).limit(500),
  ]);
  const liveProps = (propRes.data || []).filter((p: any) => !/(sold|rented|archived|مباع|مؤجر)/i.test(String(p.status || '')));
  const intelMap = new Map((viewRes.data || []).map((v: any) => [v.canonical_phone, v]));
  const waLeadIds = Array.from(new Set((waInRes.data || []).map((a: any) => a.lead_id).filter(Boolean)));
  const waPhones = new Set<string>();
  if (waLeadIds.length) {
    const { data: waLeads } = await db.from('crm_leads').select('id,phone').in('id', waLeadIds);
    for (const l of waLeads || []) {
      const d = String(l.phone || '').replace(/\D/g, '');
      const c = d.startsWith('009665') ? d.slice(2) : d.startsWith('05') ? '966' + d.slice(1) : d.startsWith('5') && d.length === 9 ? '966' + d : d;
      if (c) waPhones.add(c);
    }
  }
  const now = Date.now();
  const orders = (ordRes.data || []).map((o: any) => {
    const intel: any = intelMap.get(o.canonical_phone) || {};
    const in24h = waPhones.has(o.canonical_phone);
    const matches = matchPropertiesForOrder(o, liveProps);
    const lastActMs = new Date(o.last_action_at || o.updated_at || o.created_at).getTime();
    const isStale48h = !['WON', 'CLOSED', 'DISMISSED_NOISE'].includes(o.sensing_status) && (now - lastActMs) > 48 * 3600000;
    const urgPts = o.urgency_tier === 'HOT' ? 40 : o.urgency_tier === 'WARM' ? 20 : 5;
    const actionScore = urgPts + (in24h ? 30 : 0) + Math.min(20, matches.length * 6) + (isStale48h ? 10 : 0);
    return { ...o, whatsapp_window_status: in24h ? 'IN_24H' : 'OUTSIDE_24H', total_interactions: intel.total_interactions || 1, is_stale_48h: isStale48h, match_count: matches.length, matched_properties: matches, action_score: actionScore };
  }).sort((a: any, b: any) => b.action_score - a.action_score);
  const signals = (sigRes.data || []).map((s: any) => {
    const intel: any = intelMap.get(s.canonical_phone) || {};
    return { ...s, whatsapp_window_status: waPhones.has(s.canonical_phone) ? 'IN_24H' : 'OUTSIDE_24H', total_interactions: intel.total_interactions || 1 };
  });
  const activeOrders = orders.filter((o: any) => ['CONFIRMED', 'AUTO_CONFIRMED', 'IN_PROGRESS', 'MATCHED'].includes(o.sensing_status));
  const kpis = {
    readyToMatch: activeOrders.filter((o: any) => o.match_count > 0 && o.completeness_score >= 55).length,
    aiInbox: orders.filter((o: any) => o.sensing_status === 'AI_SENSED_PENDING').length,
    needsQual: orders.filter((o: any) => !['WON', 'CLOSED', 'DISMISSED_NOISE'].includes(o.sensing_status) && Array.isArray(o.missing_fields) && o.missing_fields.length > 0).length,
    ownerSupply: signals.filter((s: any) => s.contact_role === 'OWNER_LANDLORD').length,
    stale48h: activeOrders.filter((o: any) => o.is_stale_48h).length,
    in24h: orders.filter((o: any) => o.whatsapp_window_status === 'IN_24H' && !['CLOSED', 'DISMISSED_NOISE'].includes(o.sensing_status)).length,
  };
  return { orders, signals, employees: empRes.data || [], kpis };
}
