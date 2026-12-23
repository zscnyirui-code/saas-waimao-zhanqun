import { createHash, createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ALLOWED_DATASETS = ['inquiries', 'products', 'quotes', 'trade-show-leads'] as const
type ExportDataset = (typeof ALLOWED_DATASETS)[number]

const DATASET_ALLOWED_ROLES: Record<ExportDataset, readonly string[]> = {
  inquiries: ['OWNER', 'ADMIN'],
  'trade-show-leads': ['OWNER', 'ADMIN'],
  products: ['OWNER', 'ADMIN', 'EDITOR'],
  quotes: ['OWNER', 'ADMIN', 'FINANCE'],
}

const DATASET_REQUIRED_SCOPE: Record<ExportDataset, string> = {
  inquiries: 'inquiries:read',
  'trade-show-leads': 'trade_show_leads:read',
  products: 'products:read',
  quotes: 'quotes:read',
}

const ALLOWED_LEAD_SOURCES = ['BOOTH_QR', 'CARD_OCR', 'MANUAL_IMPORT'] as const
const ALLOWED_AUDIENCE_SOURCES = ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'] as const
const ALLOWED_SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const
const ALLOWED_SEARCH_ENGINES = ['GOOGLE', 'BING'] as const
const ALLOWED_TELEMETRY_PROVENANCES = ['MANUAL_UNVERIFIED', 'MANUAL_IMPORT_CSV', 'GSC_VERIFIED', 'BING_VERIFIED'] as const
const ALLOWED_KEY_SCOPES = ['inquiries:read', 'products:read', 'quotes:read', 'trade_show_leads:read'] as const

function csvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replace(/"/g, '""')}"`
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function parseTruthyFlag(raw: FormDataEntryValue | null): boolean {
  const val = String(raw ?? '')
    .trim()
    .toLowerCase()
  return val === 'true' || val === '1' || val === 'on'
}

function isSafePublicHttpsWebhookUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false
  }
  if (isIP(host) === 4) {
    const parts = host.split('.').map((p) => Number(p))
    const a = parts[0] ?? 0
    const b = parts[1] ?? 0
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return false
    }
  } else if (isIP(host) === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return false
    }
  }
  return host.includes('.')
}

async function countEligibleAudienceContacts(
  tx: { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> },
  tenantId: string,
  audienceSource: string,
): Promise<number> {
  if (audienceSource === 'TRADE_SHOW_OPTIN') {
    const res = await tx.query<{ cnt: number }>(
      `SELECT count(DISTINCT lower(btrim(buyer_email)))::int AS cnt
         FROM trade_show_lead
        WHERE tenant_id = $1::uuid
          AND outreach_consent = true
          AND country_verified = true
          AND buyer_country IS NOT NULL
          AND btrim(buyer_country) ~ '^[A-Z]{2}$'
          AND btrim(buyer_email) ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'`,
      [tenantId],
    )
    return Number(res.rows[0]?.cnt ?? 0)
  }
  if (audienceSource === 'GATED_WHITEPAPER_LEADS') {
    const res = await tx.query<{ cnt: number }>(
      `SELECT count(DISTINCT lower(btrim(i.buyer_email)))::int AS cnt
         FROM inquiry i
        WHERE i.tenant_id = $1::uuid
          AND i.channel = 'WEB_FORM'
          AND i.subject LIKE '[Gated Content]%'
          AND i.buyer_email IS NOT NULL
          AND btrim(i.buyer_email) ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'
          AND i.buyer_country IS NOT NULL
          AND btrim(i.buyer_country) ~ '^[A-Z]{2}$'`,
      [tenantId],
    )
    return Number(res.rows[0]?.cnt ?? 0)
  }
  if (audienceSource === 'EXISTING_BUYERS') {
    const res = await tx.query<{ cnt: number }>(
      `SELECT count(DISTINCT lower(btrim(i.buyer_email)))::int AS cnt
         FROM inquiry i
        WHERE i.tenant_id = $1::uuid
          AND i.buyer_email IS NOT NULL
          AND btrim(i.buyer_email) ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'
          AND i.buyer_country IS NOT NULL
          AND btrim(i.buyer_country) ~ '^[A-Z]{2}$'
          AND EXISTS (
            SELECT 1
              FROM quote q
             WHERE q.tenant_id = i.tenant_id
               AND q.inquiry_id = i.id
               AND q.status IN ('SENT', 'ACCEPTED')
          )`,
      [tenantId],
    )
    return Number(res.rows[0]?.cnt ?? 0)
  }
  return 0
}

async function buildDatasetCsv(
  tx: { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> },
  tenantId: string,
  dataset: ExportDataset,
): Promise<string> {
  if (dataset === 'products') {
    const res = await tx.query<{ sku: string | null; model_no: string | null; name_zh: string; slug: string; status: string }>(
      'SELECT sku, model_no, name_zh, slug, status FROM product WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
      [tenantId],
    )
    const header = 'sku,model_no,name_zh,slug,status'
    const lines = res.rows.map((r) => [r.sku ?? '', r.model_no ?? '', r.name_zh, r.slug, r.status].map(csvCell).join(','))
    return [header, ...lines].join('\n')
  }
  if (dataset === 'quotes') {
    const res = await tx.query<{
      number: string | null
      kind: string
      status: string
      currency: string
      total_minor: string
      incoterm: string | null
      created_at: Date | string
    }>(
      'SELECT number, kind, status, currency, total_minor::text AS total_minor, incoterm, created_at FROM quote WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
      [tenantId],
    )
    const header = 'quote_number,kind,status,currency,total_minor,incoterm,created_at'
    const lines = res.rows.map((r) =>
      [
        r.number ?? '',
        r.kind,
        r.status,
        r.currency,
        r.total_minor,
        r.incoterm ?? '',
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      ]
        .map(csvCell)
        .join(','),
    )
    return [header, ...lines].join('\n')
  }
  if (dataset === 'trade-show-leads') {
    const res = await tx.query<{
      buyer_name: string
      buyer_company: string
      buyer_email: string
      buyer_country: string | null
      country_verified: boolean
      source_method: string
      created_at: Date | string
    }>(
      'SELECT buyer_name, buyer_company, buyer_email, buyer_country, country_verified, source_method, created_at FROM trade_show_lead WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
      [tenantId],
    )
    const header = 'buyer_name,buyer_company,buyer_email,buyer_country,source_method,created_at'
    const lines = res.rows.map((r) => {
      const trimmedCountry = typeof r.buyer_country === 'string' ? r.buyer_country.trim() : ''
      const countryExport = r.country_verified && /^[A-Z]{2}$/.test(trimmedCountry) ? trimmedCountry : 'Unknown'
      return [
        r.buyer_name,
        r.buyer_company,
        r.buyer_email,
        countryExport,
        r.source_method,
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      ]
        .map(csvCell)
        .join(',')
    })
    return [header, ...lines].join('\n')
  }

  const res = await tx.query<{
    id: string
    channel: string
    buyer_name: string | null
    buyer_company: string | null
    buyer_country: string | null
    subject: string | null
    created_at: Date | string
  }>(
    'SELECT id::text AS id, channel, buyer_name, buyer_company, buyer_country, subject, created_at FROM inquiry WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
    [tenantId],
  )
  const header = 'inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at'
  const lines = res.rows.map((r) => {
    const trimmedCountry = typeof r.buyer_country === 'string' ? r.buyer_country.trim() : ''
    return [
      r.id,
      r.channel,
      r.buyer_name ?? '',
      r.buyer_company ?? '',
      /^[A-Z]{2}$/.test(trimmedCountry) ? trimmedCountry : 'Unknown',
      r.subject ?? '',
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    ]
      .map(csvCell)
      .join(',')
  })
  return [header, ...lines].join('\n')
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const exportValues = url.searchParams.getAll('export')
  if (exportValues.length > 1) {
    return NextResponse.json({ code: 'duplicate_export_selector' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const rawDataset = exportValues.length === 1 ? exportValues[0] : 'inquiries'
  const datasetInput = (rawDataset ?? '').trim().toLowerCase()
  if (!(ALLOWED_DATASETS as readonly string[]).includes(datasetInput)) {
    return NextResponse.json({ code: 'invalid_export_dataset', allowed: ALLOWED_DATASETS }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }
  const dataset = datasetInput as ExportDataset

  const authHeader = request.headers.get('authorization')?.trim() ?? ''
  const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader)

  const db = await getDb()

  // G6-02: Scoped Open API Key authentication (SHA-256 hash lookup + revocation & scope check)
  if (bearerMatch) {
    const rawKey = bearerMatch[1] ?? ''
    const keyHash = createHash('sha256').update(rawKey, 'utf8').digest('hex')
    const keyLookup = await db.asAuth({}, async (tx) =>
      tx.query<{ key_id: string; tenant_id: string; scopes: string[] }>(
        'SELECT key_id::text AS key_id, tenant_id::text AS tenant_id, scopes FROM g6_authenticate_open_api_key($1)',
        [keyHash],
      ),
    )
    const keyRow = keyLookup.rows[0]
    if (!keyRow) {
      return NextResponse.json({ code: 'invalid_or_revoked_api_key' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const scopes = Array.isArray(keyRow.scopes) ? keyRow.scopes : []
    const requiredScope = DATASET_REQUIRED_SCOPE[dataset]
    const hasScope = scopes.includes(requiredScope) || (dataset === 'trade-show-leads' && scopes.includes('inquiries:read'))
    if (!hasScope) {
      return NextResponse.json({ code: 'insufficient_api_key_scope', requiredScope }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
    }

    const csvContent = await db.asTenant({ tenantId: keyRow.tenant_id, actor: 'SYSTEM', readOnly: true }, async (tx) =>
      buildDatasetCsv(tx, keyRow.tenant_id, dataset),
    )
    return new Response(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${dataset}-export.csv"`,
        'Cache-Control': 'private, no-store',
      },
    })
  }

  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const result = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const memberRes = await tx.query<{ role: string; status: string }>(
      'SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid LIMIT 1',
      [session.tenantId, session.userId],
    )
    const member = memberRes.rows[0]
    if (!member || member.status !== 'ACTIVE') {
      return { ok: false as const, status: 403, code: 'membership_inactive' }
    }
    const allowedRoles = DATASET_ALLOWED_ROLES[dataset]
    if (!allowedRoles.includes(member.role)) {
      return { ok: false as const, status: 403, code: 'forbidden_dataset_role', role: member.role, dataset }
    }
    const csv = await buildDatasetCsv(tx, session.tenantId, dataset)
    return { ok: true as const, csv }
  })

  if (!result.ok) {
    return NextResponse.json({ code: result.code, dataset }, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return new Response(result.csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${dataset}-export.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
}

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
  const action = String(form.get('action') ?? '').trim()
  const returnTo = String(form.get('returnTo') ?? '/')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'

  const db = await getDb()
  let errorResp: { readonly status: number; readonly body: Record<string, unknown> } | null = null
  let directReceipt: {
    readonly status: number
    readonly jsonBody: Record<string, unknown>
    readonly htmlTitle?: string
    readonly htmlSecretLabel?: string
    readonly htmlSecretValue?: string
  } | null = null

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const memberRes = await tx.query<{ role: string; status: string }>(
      'SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid LIMIT 1',
      [session.tenantId, session.userId],
    )
    const member = memberRes.rows[0]
    if (!member || member.status !== 'ACTIVE') {
      errorResp = { status: 403, body: { code: 'membership_inactive' } }
      return
    }
    if (member.role === 'VIEWER') {
      errorResp = { status: 403, body: { code: 'forbidden_viewer_mutation' } }
      return
    }

    if (action === 'create_show') {
      const showName = String(form.get('showName') ?? '').trim()
      const cityCountry = String(form.get('cityCountry') ?? '').trim()
      const boothNo = String(form.get('boothNo') ?? '').trim()
      const rawCost = String(form.get('costUsd') ?? '0').trim()
      const costUsd = rawCost === '' ? 0 : Number(rawCost)

      if (showName.length < 2 || showName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_show_name' } }
        return
      }
      if (cityCountry.length < 2 || cityCountry.length > 120 || boothNo.length < 1 || boothNo.length > 80) {
        errorResp = { status: 400, body: { code: 'invalid_show_venue_or_booth' } }
        return
      }
      if (!Number.isFinite(costUsd) || costUsd < 0) {
        errorResp = { status: 400, body: { code: 'invalid_booth_cost' } }
        return
      }

      const slug = `show-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`
      await tx.query(
        `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor)
         VALUES ($1::uuid, $2, $3, $4, $5, $6)`,
        [session.tenantId, showName, cityCountry, boothNo, slug, Math.round(costUsd * 100)],
      )
    } else if (action === 'create_show_lead') {
      const showId = String(form.get('showId') ?? '').trim()
      const buyerName = String(form.get('buyerName') ?? '').trim()
      const buyerCompany = String(form.get('buyerCompany') ?? '').trim()
      const buyerEmail = String(form.get('buyerEmail') ?? '')
        .trim()
        .toLowerCase()
      const sourceMethod = String(form.get('sourceMethod') ?? 'CARD_OCR')
        .trim()
        .toUpperCase()
      const rawBuyerCountry = String(form.get('buyerCountry') ?? '')
        .trim()
        .toUpperCase()
      const countryVerifiedFlag = parseTruthyFlag(form.get('countryVerified'))
      const outreachConsentFlag = parseTruthyFlag(form.get('outreachConsent'))

      if (!UUID_RE.test(showId)) {
        errorResp = { status: 400, body: { code: 'invalid_show_id' } }
        return
      }
      if (buyerName.length < 1 || buyerName.length > 200) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_name' } }
        return
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail) || buyerEmail.length > 320) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_email' } }
        return
      }
      if (!(ALLOWED_LEAD_SOURCES as readonly string[]).includes(sourceMethod)) {
        errorResp = { status: 400, body: { code: 'invalid_source_method' } }
        return
      }
      if (rawBuyerCountry !== '' && !/^[A-Z]{2}$/.test(rawBuyerCountry)) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_country_iso' } }
        return
      }

      // Dot5 P0: venue/source is neither verified buyer country nor outreach consent; never infer DE or set followup_sent=true without outbound delivery.
      const verifiedCountry = rawBuyerCountry !== '' && countryVerifiedFlag ? rawBuyerCountry : null
      const isCountryVerified = verifiedCountry !== null

      const showCheck = await tx.query<{ id: string }>(
        'UPDATE trade_show_event SET leads_count = leads_count + 1 WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id',
        [session.tenantId, showId],
      )
      if (showCheck.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'show_not_found' } }
        return
      }

      const companyVal = (buyerCompany || 'Booth Visitor').slice(0, 300)
      await tx.query(
        `INSERT INTO trade_show_lead (
           tenant_id, show_id, buyer_name, buyer_company, buyer_email,
           buyer_country, country_verified, outreach_consent, consent_recorded_at,
           source_method, followup_sent
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, CASE WHEN $8 THEN now() ELSE NULL END, $9, false)`,
        [session.tenantId, showId, buyerName, companyVal, buyerEmail, verifiedCountry, isCountryVerified, outreachConsentFlag, sourceMethod],
      )
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message)
         VALUES ($1::uuid, 'TRADE_SHOW', $2, $3, $4, $5, 'Trade Show Booth Check-In & Catalog Request', 'Captured via trade show badge / business card scan.')`,
        [session.tenantId, buyerName, buyerEmail, companyVal, verifiedCountry],
      )
    } else if (action === 'create_sequence') {
      const sequenceName = String(form.get('sequenceName') ?? '').trim()
      const audienceSource = String(form.get('audienceSource') ?? 'TRADE_SHOW_OPTIN')
        .trim()
        .toUpperCase()
      const rawCap = String(form.get('dailySendCap') ?? '40').trim()
      const dailyCap = Number(rawCap)
      const firstMessageDraft = String(form.get('firstMessageDraft') ?? '').trim() || null

      if (sequenceName.length < 2 || sequenceName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_name' } }
        return
      }
      if (!(ALLOWED_AUDIENCE_SOURCES as readonly string[]).includes(audienceSource)) {
        errorResp = { status: 400, body: { code: 'forbidden_unconsented_audience_source' } }
        return
      }
      if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 200) {
        errorResp = { status: 400, body: { code: 'invalid_daily_send_cap' } }
        return
      }
      if (firstMessageDraft && firstMessageDraft.length > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_first_message_draft' } }
        return
      }

      const eligibleNow = await countEligibleAudienceContacts(tx, session.tenantId, audienceSource)
      // Dot5 #1867: first save MUST stay DRAFT with 0 enrolled and 0 queued/dispatched until human first-message approval & recipient eligibility pass.
      await tx.query(
        `INSERT INTO outreach_sequence (
           tenant_id, sequence_name, audience_source, steps_count, daily_send_cap,
           unsubscribe_guard, status, enrolled_count, eligible_contacts_count,
           queued_dispatch_count, first_message_draft
         )
         VALUES ($1::uuid, $2, $3, 3, $4, true, 'DRAFT', 0, $5, 0, $6)`,
        [session.tenantId, sequenceName, audienceSource, dailyCap, eligibleNow, firstMessageDraft],
      )
    } else if (action === 'approve_sequence_first_message') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const draftBody = String(form.get('firstMessageDraft') ?? '').trim()
      const confirmed = parseTruthyFlag(form.get('confirmFirstMessageApproved'))
      if (!UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }
      if (!confirmed) {
        errorResp = { status: 400, body: { code: 'first_message_approval_confirmation_required' } }
        return
      }

      const seqRes = await tx.query<{ id: string; first_message_draft: string | null }>(
        'SELECT id::text AS id, first_message_draft FROM outreach_sequence WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }
      const effectiveDraft = draftBody || (seq.first_message_draft ?? '').trim()
      if (effectiveDraft.length < 10 || effectiveDraft.length > 5000) {
        errorResp = { status: 400, body: { code: 'first_message_draft_required' } }
        return
      }

      await tx.query(
        `UPDATE outreach_sequence
            SET first_message_draft = $3,
                first_message_approved_at = now(),
                first_message_approved_by = $4::uuid
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, sequenceId, effectiveDraft, session.userId],
      )
    } else if (action === 'toggle_sequence') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const nextStatus = String(form.get('status') ?? '')
        .trim()
        .toUpperCase()
      if (!UUID_RE.test(sequenceId) || !(ALLOWED_SEQUENCE_STATUSES as readonly string[]).includes(nextStatus)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_status_update' } }
        return
      }

      const seqRes = await tx.query<{
        id: string
        audience_source: string
        status: string
        first_message_draft: string | null
        first_message_approved_at: Date | string | null
      }>(
        `SELECT id::text AS id, audience_source, status, first_message_draft, first_message_approved_at
           FROM outreach_sequence
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }

      const eligibleContacts = await countEligibleAudienceContacts(tx, session.tenantId, seq.audience_source)

      if (nextStatus === 'ACTIVE') {
        if (!seq.first_message_approved_at || !(seq.first_message_draft ?? '').trim()) {
          await tx.query(
            `UPDATE outreach_sequence
                SET eligible_contacts_count = $3, enrolled_count = 0, queued_dispatch_count = 0
              WHERE tenant_id = $1::uuid AND id = $2::uuid`,
            [session.tenantId, sequenceId, eligibleContacts],
          )
          errorResp = {
            status: 409,
            body: {
              code: 'first_message_approval_required',
              status: seq.status,
              eligibleContactsCount: eligibleContacts,
              enrolledCount: 0,
              queuedDispatchCount: 0,
            },
          }
          return
        }
        if (eligibleContacts <= 0) {
          await tx.query(
            `UPDATE outreach_sequence
                SET eligible_contacts_count = 0, enrolled_count = 0, queued_dispatch_count = 0
              WHERE tenant_id = $1::uuid AND id = $2::uuid`,
            [session.tenantId, sequenceId],
          )
          errorResp = {
            status: 422,
            body: {
              code: 'no_eligible_consented_recipients',
              status: seq.status,
              eligibleContactsCount: 0,
              enrolledCount: 0,
              queuedDispatchCount: 0,
            },
          }
          return
        }

        // Outbound dispatch stays disabled (queued_dispatch_count = 0, no external email sent).
        await tx.query(
          `UPDATE outreach_sequence
              SET status = 'ACTIVE',
                  eligible_contacts_count = $3,
                  enrolled_count = $3,
                  queued_dispatch_count = 0
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, sequenceId, eligibleContacts],
        )
      } else {
        await tx.query(
          `UPDATE outreach_sequence
              SET status = $3,
                  eligible_contacts_count = $4,
                  enrolled_count = 0,
                  queued_dispatch_count = 0
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, sequenceId, nextStatus, eligibleContacts],
        )
      }
    } else if (action === 'seed_search_queries') {
      const queryText = String(form.get('queryText') ?? '').trim()
      const pagePath = String(form.get('pagePath') ?? '').trim()
      const searchEngine = String(form.get('searchEngine') ?? 'GOOGLE')
        .trim()
        .toUpperCase()
      const telemetryProvenance = String(form.get('telemetryProvenance') ?? 'MANUAL_UNVERIFIED')
        .trim()
        .toUpperCase()
      const rawImpressions = String(form.get('impressions') ?? '').trim()
      const rawClicks = String(form.get('clicks') ?? '').trim()
      const rawAvgPos = String(form.get('avgPosition') ?? '').trim()

      if (queryText.length < 2 || queryText.length > 240 || !pagePath.startsWith('/') || pagePath.length > 500) {
        errorResp = { status: 400, body: { code: 'invalid_search_query_input' } }
        return
      }
      if (!(ALLOWED_SEARCH_ENGINES as readonly string[]).includes(searchEngine)) {
        errorResp = { status: 400, body: { code: 'invalid_search_engine' } }
        return
      }
      if (!(ALLOWED_TELEMETRY_PROVENANCES as readonly string[]).includes(telemetryProvenance)) {
        errorResp = { status: 400, body: { code: 'invalid_telemetry_provenance' } }
        return
      }
      if (rawImpressions === '' || rawClicks === '') {
        errorResp = { status: 400, body: { code: 'missing_impressions_or_clicks' } }
        return
      }
      const impressions = Number(rawImpressions)
      const clicks = Number(rawClicks)
      if (!Number.isInteger(impressions) || impressions < 0 || !Number.isInteger(clicks) || clicks < 0 || clicks > impressions) {
        errorResp = { status: 400, body: { code: 'invalid_impressions_or_clicks' } }
        return
      }

      let avgPositionTenths: number | null = null
      if (rawAvgPos !== '') {
        const parsedPos = Number(rawAvgPos)
        if (!Number.isFinite(parsedPos) || parsedPos < 1 || parsedPos > 1000) {
          errorResp = { status: 400, body: { code: 'invalid_avg_position' } }
          return
        }
        avgPositionTenths = Math.round(parsedPos * 10)
      }

      // Dot5 #1867: verify pagePath belongs to an actual tenant site page (reject arbitrary nonexistent paths / zero sites).
      const pagesRes = await tx.query<{
        id: string
        route: string
        page_type: string
        status: string
        locales: string[] | null
      }>(
        `SELECT p.id::text AS id, p.route, p.page_type, p.status, s.locales
           FROM page p
           JOIN site s ON s.tenant_id = p.tenant_id AND s.id = p.site_id
          WHERE p.tenant_id = $1::uuid`,
        [session.tenantId],
      )

      const normalizedInput = pagePath.length > 1 && pagePath.endsWith('/') ? pagePath.slice(0, -1) : pagePath
      const matchedPage = pagesRes.rows.find((p) => {
        if (p.route === normalizedInput) return true
        const locales = Array.isArray(p.locales) ? p.locales : []
        for (const loc of locales) {
          const localized = p.route === '/' ? `/${loc}` : `/${loc}${p.route}`
          if (localized === normalizedInput) return true
        }
        return false
      })

      if (!matchedPage) {
        errorResp = { status: 422, body: { code: 'unverified_page_path', pagePath } }
        return
      }

      const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0
      const rankLabel = avgPositionTenths === null ? 'Unknown' : `#${(avgPositionTenths / 10).toFixed(1)}`
      const hint =
        impressions > 0 && ctr < 4
          ? `Verified page ${matchedPage.route} (${matchedPage.page_type}, ${matchedPage.status}) · CTR ${ctr.toFixed(1)}% · Rank ${rankLabel}: align page title and summary strictly with confirmed tenant facts (no unverified certifications).`
          : `Verified page ${matchedPage.route} (${matchedPage.page_type}, ${matchedPage.status}) · CTR ${ctr.toFixed(1)}% · Rank ${rankLabel}: maintain factual meta summary aligned with published specifications.`

      await tx.query(
        `INSERT INTO search_query_metric (
           tenant_id, search_engine, query_text, page_path, bound_page_id,
           telemetry_provenance, impressions, clicks, avg_position_tenths, optimization_hint
         )
         VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10)`,
        [session.tenantId, searchEngine, queryText, normalizedInput, matchedPage.id, telemetryProvenance, impressions, clicks, avgPositionTenths, hint],
      )
    } else if (action === 'create_api_key') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_api_key_role' } }
        return
      }
      const keyLabel = String(form.get('keyLabel') ?? '').trim()
      if (keyLabel.length < 2 || keyLabel.length > 120) {
        errorResp = { status: 400, body: { code: 'invalid_key_label' } }
        return
      }
      const rawScopes = form
        .getAll('scopes')
        .map((s) => String(s).trim())
        .filter((s) => (ALLOWED_KEY_SCOPES as readonly string[]).includes(s))
      const scopes = rawScopes.length > 0 ? [...new Set(rawScopes)] : ['inquiries:read', 'products:read', 'quotes:read', 'trade_show_leads:read']

      const issuedValue = ['tp', 'live', randomBytes(18).toString('hex')].join('_')
      const keyPrefix = issuedValue.slice(0, 14)
      const hash = createHash('sha256').update(issuedValue, 'utf8').digest('hex')
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO tenant_open_api_key (tenant_id, key_label, key_prefix, key_sha256, scopes)
         VALUES ($1::uuid, $2, $3, $4, $5::text[])
         RETURNING id::text AS id`,
        [session.tenantId, keyLabel, keyPrefix, hash, scopes],
      )
      const keyId = inserted.rows[0]?.id ?? ''
      directReceipt = {
        status: 201,
        jsonBody: {
          issued: true,
          keyId,
          keyLabel,
          keyPrefix,
          scopes,
          apiKeyOnce: issuedValue,
          note: 'Copy this credential now. Only the SHA-256 hash is stored in PostgreSQL; plaintext cannot be retrieved again.',
        },
        htmlTitle: 'Open API Key Issued (One-Time Receipt)',
        htmlSecretLabel: keyLabel,
        htmlSecretValue: issuedValue,
      }
    } else if (action === 'revoke_api_key') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_api_key_role' } }
        return
      }
      const keyId = String(form.get('keyId') ?? '').trim()
      if (!UUID_RE.test(keyId)) {
        errorResp = { status: 400, body: { code: 'invalid_key_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        'UPDATE tenant_open_api_key SET revoked_at = COALESCE(revoked_at, now()) WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id',
        [session.tenantId, keyId],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'api_key_not_found' } }
        return
      }
    } else if (action === 'create_webhook') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const targetUrl = String(form.get('targetUrl') ?? '').trim()
      if (!isSafePublicHttpsWebhookUrl(targetUrl) || targetUrl.length > 1024) {
        errorResp = { status: 400, body: { code: 'invalid_or_private_webhook_url' } }
        return
      }
      const sigRef = ['tphook', randomBytes(12).toString('hex')].join('_')
      await tx.query(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref, delivery_verified)
         VALUES ($1::uuid, $2, ARRAY['inquiry.created', 'quote.sent', 'payment.received'], $3, false)`,
        [session.tenantId, targetUrl, sigRef],
      )
    } else if (action === 'toggle_webhook') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const webhookId = String(form.get('webhookId') ?? '').trim()
      const active = String(form.get('active') ?? 'false').trim() === 'true'
      if (!UUID_RE.test(webhookId)) {
        errorResp = { status: 400, body: { code: 'invalid_webhook_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        'UPDATE tenant_webhook_endpoint SET active = $3 WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id',
        [session.tenantId, webhookId, active],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'webhook_not_found' } }
        return
      }
    } else if (action === 'dry_run_webhook_signature') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const webhookId = String(form.get('webhookId') ?? '').trim()
      if (!UUID_RE.test(webhookId)) {
        errorResp = { status: 400, body: { code: 'invalid_webhook_id' } }
        return
      }
      const hookRes = await tx.query<{
        id: string
        target_url: string
        signing_secret_ref: string
        active: boolean
        subscribed_events: string[]
      }>(
        `SELECT id::text AS id, target_url, signing_secret_ref, active, subscribed_events
           FROM tenant_webhook_endpoint
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, webhookId],
      )
      const hook = hookRes.rows[0]
      if (!hook) {
        errorResp = { status: 404, body: { code: 'webhook_not_found' } }
        return
      }
      if (!hook.active) {
        errorResp = { status: 409, body: { code: 'webhook_inactive' } }
        return
      }

      const eventType = hook.subscribed_events[0] ?? 'inquiry.created'
      const timestampSec = Math.floor(Date.now() / 1000)
      const envelope = JSON.stringify({
        event: eventType,
        tenantId: session.tenantId,
        webhookId: hook.id,
        dryRun: true,
        timestamp: timestampSec,
      })
      const hmac = createHmac('sha256', hook.signing_secret_ref).update(`${timestampSec}.${envelope}`, 'utf8').digest('hex')
      const sigHeader = `t=${timestampSec},v1=${hmac}`

      await tx.query(
        `UPDATE tenant_webhook_endpoint
            SET last_dry_run_at = now(),
                last_dry_run_signature = $3,
                delivery_verified = false
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, webhookId, sigHeader],
      )

      directReceipt = {
        status: 200,
        jsonBody: {
          dryRun: true,
          outboundDispatched: false,
          deliveryVerified: false,
          webhookId: hook.id,
          targetUrl: hook.target_url,
          event: eventType,
          signatureHeader: sigHeader,
        },
        htmlTitle: 'Controlled Webhook Dry-Run Receipt (Outbound Disabled)',
        htmlSecretLabel: `${hook.target_url} (${eventType})`,
        htmlSecretValue: sigHeader,
      }
    } else {
      errorResp = { status: 400, body: { code: 'unknown_growth_action' } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
    return NextResponse.json(err.body, { status: err.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (directReceipt) {
    const receipt: {
      readonly status: number
      readonly jsonBody: Record<string, unknown>
      readonly htmlTitle?: string
      readonly htmlSecretLabel?: string
      readonly htmlSecretValue?: string
    } = directReceipt
    const accept = request.headers.get('accept') ?? ''
    if (accept.includes('text/html') && !accept.includes('application/json')) {
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:40px auto;padding:24px;line-height:1.5"><h1>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</h1><p><strong>${escapeHtml(receipt.htmlSecretLabel ?? '')}</strong></p><pre style="background:#f4f4f5;padding:16px;border-radius:8px;overflow-x:auto;font-size:14px">${escapeHtml(receipt.htmlSecretValue ?? '')}</pre><p>此一次性明文回执不会存入数据库（库内仅保存 SHA-256 摘要，外发公网投递已禁用）。请立即复制保存。</p><p><a href="${escapeHtml(safeReturn)}">返回数据与开放接口工作台 →</a></p></body></html>`
      return new Response(html, {
        status: receipt.status,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'private, no-store',
        },
      })
    }
    return NextResponse.json(receipt.jsonBody, {
      status: receipt.status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
