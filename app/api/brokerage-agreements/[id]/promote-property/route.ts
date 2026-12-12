import { NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient, apiError, json, PortalError, requireIdentity } from '@/lib/portal/server';

const ALLOWED_ROLES = ['ADMIN', 'CEO', 'EMPLOYEE', 'LEASING'];
const bodySchema = z.object({
  nationalIdOrCr: z.string().trim().min(5).max(50).optional(),
  deedNumber: z.string().trim().min(3).max(100).optional(),
  city: z.string().trim().min(2).max(120).optional(),
  district: z.string().trim().max(150).optional(),
  propertyType: z.enum(['Residential', 'Commercial', 'Land']).optional(),
  price: z.number().finite().min(0).optional(),
  confirmVerified: z.boolean().optional().default(true),
});

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireIdentity(req);
    if (!ALLOWED_ROLES.includes(profile.account.role)) throw new PortalError(403, 'صلاحية غير كافية');
    const id = z.string().uuid().parse(params.id);
    const input = bodySchema.parse(await req.json().catch(() => ({})));
    const db = adminClient();
    const { data: ag, error: agErr } = await db.from('brokerage_agreements').select('*').eq('id', id).maybeSingle();
    if (agErr || !ag) throw new PortalError(404, 'اتفاقية الوساطة غير موجودة');
    if (ag.property_id) {
      return json({ alreadyPromoted: true, property_id: ag.property_id, deep_link: '/ownership-properties' });
    }
    let lessorId = ag.lessor_id as string | null;
    if (lessorId) {
      const { data: lessor } = await db.from('lessors').select('id,national_id_or_cr').eq('id', lessorId).maybeSingle();
      const currentId = String(lessor?.national_id_or_cr || '');
      if (currentId.startsWith('PENDING-') && !input.nationalIdOrCr) {
        throw new PortalError(400, 'يرجى إدخال رقم هوية المالك أو السجل التجاري قبل الترقية إلى العقارات');
      }
      if (input.nationalIdOrCr && currentId !== input.nationalIdOrCr) {
        const { error: lUpdErr } = await db.from('lessors').update({ national_id_or_cr: input.nationalIdOrCr }).eq('id', lessorId);
        if (lUpdErr) throw new PortalError(400, 'رقم الهوية/السجل مستخدم لمالك آخر أو غير صالح');
      }
    }
    const cleanTitle = String(ag.property_name || 'عقار مالك معتمد').replace(/^\[عرض مالك وارد\]\s*/i, '').trim();
    const inferredDistrict = input.district || (cleanTitle.includes('-') ? cleanTitle.split('-').slice(1).join('-').trim() : '');
    const city = input.city || 'جدة';
    const isSale = ag.deal_type === 'بيع' || ag.deal_type === 'Sale';
    const { data: prop, error: pErr } = await db.from('properties').insert({
      property_name: cleanTitle, property_type: input.propertyType || 'Residential',
      address: [city, inferredDistrict].filter(Boolean).join(' - ') || cleanTitle,
      city, district: inferredDistrict || null, deed_number: input.deedNumber || null,
      lessor_id: lessorId, status: 'Active', map_purposes: [isSale ? 'SALE' : 'RENT'], map_visible: true,
      price: input.price ?? Number(ag.deal_amount || 0),
      notes: `مُرقّى من اتفاقية الوساطة ${ag.agreement_number}\n${ag.notes || ''}`.trim(),
    }).select('id,property_name').single();
    if (pErr) throw new PortalError(400, pErr.message);
    await db.from('brokerage_agreements').update({
      property_id: prop.id, property_name: prop.property_name, ejar_status: 'معتمد في إيجار',
      supply_intake_stage: 'PROMOTED_TO_PROPERTY', updated_at: new Date().toISOString(),
    }).eq('id', id);
    return json({ alreadyPromoted: false, property_id: prop.id, property_name: prop.property_name, deep_link: '/ownership-properties' });
  } catch (err) { return apiError(err); }
}
