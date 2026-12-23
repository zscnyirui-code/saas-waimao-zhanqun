import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { EXTENSION_CATALOG } from '@/server/r4-partner-extensions-store'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const VALID_CODES = new Set([...EXTENSION_CATALOG.map((c) => c.code), 'C9_08_GSC_SYNC', 'D4_07_CARD_OCR'])
const ADMIN_ROLES = new Set(['OWNER', 'ADMIN'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }
  const session = await currentSession()
  if (!session) {
    return NextResponse.redirect(new URL('/login', url.origin), 303)
  }

  const form = await request.formData()
  const action = String(form.get('action') ?? '')
  const returnTo = String(form.get('returnTo') ?? '/partners')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/partners'

  const db = await getDb()
  let forbidden = false
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if (action === 'authorize_partner' || action === 'revoke_partner') {
      const roleRes = await tx.query<{ role: string }>(
        `SELECT role FROM membership
          WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'
          LIMIT 1`,
        [session.tenantId, session.userId],
      )
      const role = roleRes.rows[0]?.role ?? ''
      if (!ADMIN_ROLES.has(role)) {
        forbidden = true
        return
      }
    }

    if (action === 'authorize_partner') {
      const agencyName = String(form.get('agencyName') ?? '').trim()
      const agencyEmail = String(form.get('agencyContactEmail') ?? '')
        .trim()
        .toLowerCase()
      const scope = String(form.get('accessScope') ?? 'OPERATE_NO_PAYOUT')
      const whiteLabel =
        String(form.get('whiteLabelDomain') ?? '')
          .trim()
          .toLowerCase() || null
      if (agencyName && agencyEmail.includes('@')) {
        await tx.query(
          `INSERT INTO partner_agency_link (tenant_id, agency_name, agency_contact_email, access_scope, white_label_domain)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            session.tenantId,
            agencyName,
            agencyEmail,
            ['CONTENT_ONLY', 'OPERATE_NO_PAYOUT', 'FULL_DELEGATED'].includes(scope) ? scope : 'OPERATE_NO_PAYOUT',
            whiteLabel,
          ],
        )
      }
    } else if (action === 'revoke_partner') {
      const linkId = String(form.get('linkId') ?? '').trim()
      if (UUID_RE.test(linkId)) {
        await tx.query(
          `UPDATE partner_agency_link
              SET status = 'REVOKED'
            WHERE tenant_id = $1::uuid
              AND id = $2::uuid`,
          [session.tenantId, linkId],
        )
      }
    } else if (action === 'add_brand') {
      const brandName = String(form.get('brandName') ?? '').trim()
      const tone = String(form.get('tone') ?? 'TECHNICAL')
      if (brandName) {
        const code =
          brandName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 24) || `brand-${Date.now().toString(36)}`
        await tx.query(
          `INSERT INTO tenant_brand_profile (tenant_id, brand_code, brand_name, tone)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, brand_code) DO UPDATE SET brand_name = EXCLUDED.brand_name, tone = EXCLUDED.tone`,
          [session.tenantId, code, brandName, ['INDUSTRIAL', 'PREMIUM', 'FRIENDLY', 'TECHNICAL'].includes(tone) ? tone : 'TECHNICAL'],
        )
      }
    } else if (action === 'toggle_extension') {
      const code = String(form.get('capabilityCode') ?? '')
      const nextEnabled = form.get('nextEnabled') === 'true'
      if (VALID_CODES.has(code)) {
        await tx.query(
          `INSERT INTO tenant_extension_capability (tenant_id, capability_code, enabled, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (tenant_id, capability_code) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
          [session.tenantId, code, nextEnabled],
        )
      }
    }
  })

  if (forbidden) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
