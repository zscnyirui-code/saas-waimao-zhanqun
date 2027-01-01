import { publicUrl } from '@platform/access-gate'
import { parseIndustry } from '@platform/core/industries'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }

  const session = await currentSession()
  if (!session) {
    return NextResponse.redirect(new URL('/login', url.origin), 303)
  }

  const db = await getDb()
  const refused = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    // The sample is a downlight with a lighting inquiry: no other trade gets it. Locked, so that the trade stays until the sample is in
    const shop = await tx.query<{ pack: string | null }>('SELECT industry_pack AS pack FROM tenant WHERE id = $1 FOR SHARE', [session.tenantId])
    if (parseIndustry(shop.rows[0]?.pack) !== 'lighting') return true

    const existingProd = await tx.query<{ id: string }>('SELECT id FROM product WHERE tenant_id = $1 LIMIT 1', [session.tenantId])
    let productId = existingProd.rows[0]?.id ?? null

    if (!productId) {
      const catRes = await tx.query<{ id: string }>(
        `INSERT INTO product_category (tenant_id, name_zh, slug, sort_order)
         VALUES ($1, '工程商业照明（示例）', 'commercial-led-fixtures', 1)
         ON CONFLICT (tenant_id, slug) DO UPDATE SET name_zh = EXCLUDED.name_zh
         RETURNING id`,
        [session.tenantId],
      )
      const prodRes = await tx.query<{ id: string }>(
        `INSERT INTO product (tenant_id, category_id, sku, model_no, name_zh, slug, status, sort_order)
         VALUES ($1, $2, 'DL-12-PRO', 'DL-12', '12W 防眩工程商业筒灯（示例样板）', 'dl-12-commercial-downlight', 'DRAFT', 1)
         ON CONFLICT (tenant_id, slug) DO UPDATE SET updated_at = now()
         RETURNING id`,
        [session.tenantId, catRes.rows[0]?.id ?? null],
      )
      productId = prodRes.rows[0]?.id ?? null
    }

    if (productId) {
      await tx.query(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status)
         SELECT $1, 'PRODUCT', $2, 'luminous_efficacy', '{"n":130}'::jsonb, 'lm/W', 'OWNER_INPUT', 'DRAFT'
         WHERE NOT EXISTS (
           SELECT 1 FROM fact WHERE tenant_id = $1 AND subject_type = 'PRODUCT' AND subject_id = $2 AND attribute_key = 'luminous_efficacy'
         )`,
        [session.tenantId, productId],
      )
    }

    const existingInq = await tx.query<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = $1 LIMIT 1', [session.tenantId])
    if (existingInq.rows.length === 0) {
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, language, subject, message)
         VALUES (
           $1,
           'WEB_FORM',
           ' Markus Weber ',
           'procurement@nordlicht-projekt.example',
           'Nordlicht Projektbau GmbH',
           'DE',
           'en',
           'RFQ: 2,400 pcs 12W DALI-2 Recessed Downlights (DL-12)',
           'Hello, we are specifying commercial lobby fixtures for a Munich office project. Please share FOB Ningbo tiered pricing, IES files, and ENEC certificate validity for 2,400 pcs DL-12.'
         )`,
        [session.tenantId],
      )
    }
    return false
  })
  if (refused) return NextResponse.json({ code: 'sample_not_for_industry' }, { status: 409 })

  return NextResponse.redirect(new URL('/', url.origin), 303)
}
