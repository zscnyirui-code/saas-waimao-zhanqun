import { publicUrl } from '@platform/access-gate'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { EXTENSION_CATALOG, loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const VALID_CODES = new Set(EXTENSION_CATALOG.map((c) => c.code))
const ADMIN_ROLES = new Set(['OWNER', 'ADMIN'])
const ALLOWED_SCOPES_NON_PAYOUT = ['CONTENT_ONLY', 'OPERATE_NO_PAYOUT'] as const
const ALLOWED_BRAND_TONES = ['INDUSTRIAL', 'PREMIUM', 'FRIENDLY', 'TECHNICAL'] as const
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }
  const snapshot = await loadR4PartnersAndExtensions(session)
  return NextResponse.json(snapshot, { headers: { 'Cache-Control': 'private, no-store' } })
}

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

  const form = await request.formData()
  const action = String(form.get('action') ?? '').trim()
  const returnTo = String(form.get('returnTo') ?? '/partners')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/partners'

  const db = await getDb()
  let errorResp: { readonly status: number; readonly body: { readonly code: string } } | null = null

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const roleRes = await tx.query<{ role: string }>(
      `SELECT role FROM membership
        WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'
        LIMIT 1`,
      [session.tenantId, session.userId],
    )
    const role = roleRes.rows[0]?.role ?? ''
    if (!ADMIN_ROLES.has(role)) {
      errorResp = { status: 403, body: { code: 'forbidden' } }
      return
    }

    if (action === 'authorize_partner') {
      const agencyName = String(form.get('agencyName') ?? '').trim()
      const agencyEmail = String(form.get('agencyContactEmail') ?? '')
        .trim()
        .toLowerCase()
      const scope = String(form.get('accessScope') ?? 'OPERATE_NO_PAYOUT')
        .trim()
        .toUpperCase()
      const rawWhiteLabel = String(form.get('whiteLabelDomain') ?? '')
        .trim()
        .toLowerCase()
      const rawSharePct = String(form.get('revenueSharePct') ?? '').trim()
      const rawShare = String(form.get('revenueShareBps') ?? '1500').trim()
      const revenueShareBps = rawSharePct !== '' ? Math.round(Number(rawSharePct) * 100) : rawShare === '' ? 1500 : Number(rawShare)

      if (agencyName.length < 2 || agencyName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_agency_name' } }
        return
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(agencyEmail) || agencyEmail.length > 320) {
        errorResp = { status: 400, body: { code: 'invalid_agency_email' } }
        return
      }
      // I8 non-payout tampering guard: never permit payout/ownership takeover scope via partner grant
      if (!(ALLOWED_SCOPES_NON_PAYOUT as readonly string[]).includes(scope)) {
        errorResp = { status: 400, body: { code: 'payout_access_scope_forbidden' } }
        return
      }
      if (rawWhiteLabel && (!HOSTNAME_RE.test(rawWhiteLabel) || rawWhiteLabel === 'localhost' || rawWhiteLabel.endsWith('.localhost'))) {
        errorResp = { status: 400, body: { code: 'invalid_white_label_domain' } }
        return
      }
      if (!Number.isInteger(revenueShareBps) || revenueShareBps < 0 || revenueShareBps > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_revenue_share_bps' } }
        return
      }

      const open = await tx.query(`SELECT 1 FROM partner_agency_link WHERE tenant_id = $1::uuid AND lower(agency_contact_email) = $2 AND status <> 'REVOKED'`, [
        session.tenantId,
        agencyEmail,
      ])
      if (open.rows.length > 0) {
        errorResp = { status: 409, body: { code: 'partner_link_exists' } }
        return
      }
      // PENDING grants nothing until that person signs in and accepts on /agency
      await tx.query(
        `INSERT INTO partner_agency_link (tenant_id, agency_name, agency_contact_email, access_scope, white_label_domain, revenue_share_bps, status, granted_by)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, 'PENDING', $7::uuid)`,
        [session.tenantId, agencyName, agencyEmail, scope, rawWhiteLabel || null, revenueShareBps, session.userId],
      )
    } else if (action === 'revoke_partner') {
      const linkId = String(form.get('linkId') ?? '').trim()
      if (!UUID_RE.test(linkId)) {
        errorResp = { status: 400, body: { code: 'invalid_partner_link_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE partner_agency_link
            SET status = 'REVOKED'
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
          RETURNING id`,
        [session.tenantId, linkId],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'partner_link_not_found' } }
        return
      }
      await tx.query('SELECT a2_agency_revoke($1::uuid)', [linkId])
    } else if (action === 'update_white_label') {
      const linkId = String(form.get('linkId') ?? '').trim()
      const rawWhiteLabel = String(form.get('whiteLabelDomain') ?? '')
        .trim()
        .toLowerCase()
      if (!UUID_RE.test(linkId)) {
        errorResp = { status: 400, body: { code: 'invalid_partner_link_id' } }
        return
      }
      if (rawWhiteLabel && (!HOSTNAME_RE.test(rawWhiteLabel) || rawWhiteLabel === 'localhost' || rawWhiteLabel.endsWith('.localhost'))) {
        errorResp = { status: 400, body: { code: 'invalid_white_label_domain' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE partner_agency_link
            SET white_label_domain = $3
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
            AND status <> 'REVOKED'
          RETURNING id`,
        [session.tenantId, linkId, rawWhiteLabel || null],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'partner_link_not_found' } }
        return
      }
    } else if (action === 'add_brand') {
      const brandName = String(form.get('brandName') ?? '').trim()
      const tone = String(form.get('tone') ?? 'TECHNICAL')
        .trim()
        .toUpperCase()
      if (brandName.length < 2 || brandName.length > 120) {
        errorResp = { status: 400, body: { code: 'invalid_brand_name' } }
        return
      }
      if (!(ALLOWED_BRAND_TONES as readonly string[]).includes(tone)) {
        errorResp = { status: 400, body: { code: 'invalid_brand_tone' } }
        return
      }
      const code =
        brandName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 24) || `brand-${Date.now().toString(36)}`
      await tx.query(
        `INSERT INTO tenant_brand_profile (tenant_id, brand_code, brand_name, tone)
         VALUES ($1::uuid, $2, $3, $4)
         ON CONFLICT (tenant_id, brand_code) DO UPDATE SET brand_name = EXCLUDED.brand_name, tone = EXCLUDED.tone`,
        [session.tenantId, code, brandName, tone],
      )
    } else if (action === 'toggle_extension') {
      const code = String(form.get('capabilityCode') ?? '').trim()
      const rawEnabled = String(form.get('nextEnabled') ?? '').trim()
      if (!VALID_CODES.has(code) || (rawEnabled !== 'true' && rawEnabled !== 'false')) {
        errorResp = { status: 400, body: { code: 'invalid_extension_toggle' } }
        return
      }
      // None of the listed extensions has a provider or feature behind it yet
      if (rawEnabled === 'true') {
        errorResp = { status: 409, body: { code: 'extension_not_connected' } }
        return
      }
      await tx.query(
        `INSERT INTO tenant_extension_capability (tenant_id, capability_code, enabled, updated_at)
         VALUES ($1::uuid, $2, false, now())
         ON CONFLICT (tenant_id, capability_code) DO UPDATE SET enabled = false, updated_at = now()`,
        [session.tenantId, code],
      )
    } else {
      errorResp = { status: 400, body: { code: 'unknown_partner_action' } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: { readonly code: string } } = errorResp
    // A browser form post has to land back on the page with a readable message, not on a JSON document
    if (request.headers.get('accept')?.includes('text/html')) {
      return NextResponse.redirect(new URL(`${safeReturn}?error=${err.body.code}`, url.origin), 303)
    }
    return NextResponse.json(err.body, { status: err.status })
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
