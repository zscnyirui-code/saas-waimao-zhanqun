import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ALLOWED_DATASETS = ['inquiries', 'products', 'quotes', 'trade-show-leads'] as const
const ALLOWED_LEAD_SOURCES = ['BOOTH_QR', 'CARD_OCR', 'MANUAL_IMPORT'] as const
const ALLOWED_AUDIENCE_SOURCES = ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'] as const
const ALLOWED_SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const
const ALLOWED_SEARCH_ENGINES = ['GOOGLE', 'BING'] as const

function csvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replace(/"/g, '""')}"`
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

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  }
  const url = new URL(request.url)
  const dataset = (url.searchParams.get('export') ?? 'inquiries').trim().toLowerCase()
  if (!(ALLOWED_DATASETS as readonly string[]).includes(dataset)) {
    return NextResponse.json({ code: 'invalid_export_dataset', allowed: ALLOWED_DATASETS }, { status: 400 })
  }
  const db = await getDb()

  const csvContent = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if (dataset === 'products') {
      const res = await tx.query<{ sku: string | null; model_no: string | null; name_zh: string; slug: string; status: string }>(
        'SELECT sku, model_no, name_zh, slug, status FROM product WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
        [session.tenantId],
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
        [session.tenantId],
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
        buyer_country: string
        source_method: string
        created_at: Date | string
      }>(
        'SELECT buyer_name, buyer_company, buyer_email, buyer_country, source_method, created_at FROM trade_show_lead WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1000',
        [session.tenantId],
      )
      const header = 'buyer_name,buyer_company,buyer_email,buyer_country,source_method,created_at'
      const lines = res.rows.map((r) =>
        [
          r.buyer_name,
          r.buyer_company,
          r.buyer_email,
          r.buyer_country,
          r.source_method,
          r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        ]
          .map(csvCell)
          .join(','),
      )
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
      [session.tenantId],
    )
    const header = 'inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at'
    const lines = res.rows.map((r) =>
      [
        r.id,
        r.channel,
        r.buyer_name ?? '',
        r.buyer_company ?? '',
        r.buyer_country ?? '',
        r.subject ?? '',
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      ]
        .map(csvCell)
        .join(','),
    )
    return [header, ...lines].join('\n')
  })

  return new Response(csvContent, {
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
  let errorResp: { readonly status: number; readonly body: { readonly code: string } } | null = null

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if (action === 'create_show') {
      const showName = String(form.get('showName') ?? '').trim()
      const cityCountry = String(form.get('cityCountry') ?? '').trim() || 'Frankfurt, DE'
      const boothNo = String(form.get('boothNo') ?? '').trim() || 'Hall 6.1 · B28'
      const rawCost = String(form.get('costUsd') ?? '0').trim()
      const costUsd = rawCost === '' ? 0 : Number(rawCost)

      if (showName.length < 2 || showName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_show_name' } }
        return
      }
      if (!Number.isFinite(costUsd) || costUsd < 0) {
        errorResp = { status: 400, body: { code: 'invalid_booth_cost' } }
        return
      }

      const slug = `show-${Date.now().toString(36)}`
      await tx.query(
        `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor)
         VALUES ($1::uuid, $2, $3, $4, $5, $6)`,
        [session.tenantId, showName, cityCountry.slice(0, 120), boothNo.slice(0, 80), slug, Math.round(costUsd * 100)],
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
        `INSERT INTO trade_show_lead (tenant_id, show_id, buyer_name, buyer_company, buyer_email, source_method, followup_sent)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, true)`,
        [session.tenantId, showId, buyerName, companyVal, buyerEmail, sourceMethod],
      )
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message)
         VALUES ($1::uuid, 'TRADE_SHOW', $2, $3, $4, 'Trade Show Booth Check-In & Catalog Request', 'Captured via trade show badge / business card scan.')`,
        [session.tenantId, buyerName, buyerEmail, companyVal],
      )
    } else if (action === 'create_sequence') {
      const sequenceName = String(form.get('sequenceName') ?? '').trim()
      const audienceSource = String(form.get('audienceSource') ?? 'TRADE_SHOW_OPTIN')
        .trim()
        .toUpperCase()
      const rawCap = String(form.get('dailySendCap') ?? '40').trim()
      const dailyCap = Number(rawCap)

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

      await tx.query(
        `INSERT INTO outreach_sequence (tenant_id, sequence_name, audience_source, steps_count, daily_send_cap, unsubscribe_guard)
         VALUES ($1::uuid, $2, $3, 3, $4, true)`,
        [session.tenantId, sequenceName, audienceSource, dailyCap],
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
      const updated = await tx.query<{ id: string }>('UPDATE outreach_sequence SET status = $3 WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id', [
        session.tenantId,
        sequenceId,
        nextStatus,
      ])
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }
    } else if (action === 'seed_search_queries') {
      const queryText = String(form.get('queryText') ?? '').trim()
      const pagePath = String(form.get('pagePath') ?? '').trim()
      const searchEngine = String(form.get('searchEngine') ?? 'GOOGLE')
        .trim()
        .toUpperCase()
      const impressions = Number(String(form.get('impressions') ?? '0').trim())
      const clicks = Number(String(form.get('clicks') ?? '0').trim())

      if (queryText.length < 2 || queryText.length > 240 || !pagePath.startsWith('/') || pagePath.length > 500) {
        errorResp = { status: 400, body: { code: 'invalid_search_query_input' } }
        return
      }
      if (!(ALLOWED_SEARCH_ENGINES as readonly string[]).includes(searchEngine)) {
        errorResp = { status: 400, body: { code: 'invalid_search_engine' } }
        return
      }
      if (!Number.isInteger(impressions) || impressions < 0 || !Number.isInteger(clicks) || clicks < 0 || clicks > impressions) {
        errorResp = { status: 400, body: { code: 'invalid_impressions_or_clicks' } }
        return
      }

      const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0
      const hint =
        impressions > 0 && ctr < 4
          ? 'High impressions with CTR < 4%: add verified lm/W efficacy, ENEC certification & MOQ directly in Meta Title.'
          : 'Healthy organic CTR: expand FAQ schema with project lead-time facts.'
      await tx.query(
        `INSERT INTO search_query_metric (tenant_id, search_engine, query_text, page_path, impressions, clicks, avg_position_tenths, optimization_hint)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, 64, $7)`,
        [session.tenantId, searchEngine, queryText, pagePath, impressions, clicks, hint],
      )
    } else if (action === 'create_api_key') {
      const keyLabel = String(form.get('keyLabel') ?? '').trim()
      if (keyLabel.length < 2 || keyLabel.length > 120) {
        errorResp = { status: 400, body: { code: 'invalid_key_label' } }
        return
      }
      const issuedValue = ['tp', 'live', randomBytes(18).toString('hex')].join('_')
      const hash = createHash('sha256').update(issuedValue, 'utf8').digest('hex')
      await tx.query(
        `INSERT INTO tenant_open_api_key (tenant_id, key_label, key_prefix, key_sha256, scopes)
         VALUES ($1::uuid, $2, $3, $4, ARRAY['inquiries:read', 'products:read', 'quotes:read'])`,
        [session.tenantId, keyLabel, issuedValue.slice(0, 14), hash],
      )
    } else if (action === 'revoke_api_key') {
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
      const targetUrl = String(form.get('targetUrl') ?? '').trim()
      if (!isSafePublicHttpsWebhookUrl(targetUrl) || targetUrl.length > 1024) {
        errorResp = { status: 400, body: { code: 'invalid_or_private_webhook_url' } }
        return
      }
      const sigRef = ['hookref', randomBytes(8).toString('hex')].join('_')
      await tx.query(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
         VALUES ($1::uuid, $2, ARRAY['inquiry.created', 'quote.sent', 'payment.received'], $3)`,
        [session.tenantId, targetUrl, sigRef],
      )
    } else if (action === 'toggle_webhook') {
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
    } else {
      errorResp = { status: 400, body: { code: 'unknown_growth_action' } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: { readonly code: string } } = errorResp
    return NextResponse.json(err.body, { status: err.status })
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
