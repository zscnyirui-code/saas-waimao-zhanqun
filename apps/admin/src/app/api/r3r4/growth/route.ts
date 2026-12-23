import { createHash, randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  }
  const url = new URL(request.url)
  const dataset = (url.searchParams.get('export') ?? 'inquiries').trim().toLowerCase()
  const allowedDatasets = ['inquiries', 'products'] as const
  if (!(allowedDatasets as readonly string[]).includes(dataset)) {
    return NextResponse.json({ code: 'invalid_export_dataset', allowed: allowedDatasets }, { status: 400 })
  }
  const db = await getDb()

  const csvContent = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if (dataset === 'products') {
      const res = await tx.query<{ sku: string | null; model_no: string | null; name_zh: string; slug: string; status: string }>(
        'SELECT sku, model_no, name_zh, slug, status FROM product WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1000',
        [session.tenantId],
      )
      const header = 'sku,model_no,name_zh,slug,status'
      const lines = res.rows.map((r) => [r.sku ?? '', r.model_no ?? '', r.name_zh.replace(/"/g, '""'), r.slug, r.status].map((v) => `"${v}"`).join(','))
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
      'SELECT id, channel, buyer_name, buyer_company, buyer_country, subject, created_at FROM inquiry WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1000',
      [session.tenantId],
    )
    const header = 'inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at'
    const lines = res.rows.map((r) =>
      [
        r.id,
        r.channel,
        (r.buyer_name ?? '').replace(/"/g, '""'),
        (r.buyer_company ?? '').replace(/"/g, '""'),
        r.buyer_country ?? '',
        (r.subject ?? '').replace(/"/g, '""'),
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      ]
        .map((v) => `"${v}"`)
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
  const action = String(form.get('action') ?? '')
  const returnTo = String(form.get('returnTo') ?? '/')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'

  const db = await getDb()
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if (action === 'create_show') {
      const showName = String(form.get('showName') ?? '').trim()
      const cityCountry = String(form.get('cityCountry') ?? '').trim() || 'Frankfurt, DE'
      const boothNo = String(form.get('boothNo') ?? '').trim() || 'Hall 6.1 · B28'
      const costUsd = Math.max(0, Number(form.get('costUsd') ?? 0))
      if (showName) {
        const slug = `show-${Date.now().toString(36)}`
        await tx.query(
          `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [session.tenantId, showName, cityCountry, boothNo, slug, Math.round(costUsd * 100)],
        )
      }
    } else if (action === 'create_show_lead') {
      const showId = String(form.get('showId') ?? '').trim()
      const buyerName = String(form.get('buyerName') ?? '').trim()
      const buyerCompany = String(form.get('buyerCompany') ?? '').trim()
      const buyerEmail = String(form.get('buyerEmail') ?? '')
        .trim()
        .toLowerCase()
      const sourceMethod = String(form.get('sourceMethod') ?? 'CARD_OCR')
      if (showId && buyerName && buyerEmail.includes('@')) {
        await tx.query(
          `INSERT INTO trade_show_lead (tenant_id, show_id, buyer_name, buyer_company, buyer_email, source_method, followup_sent)
           VALUES ($1, $2, $3, $4, $5, $6, true)`,
          [
            session.tenantId,
            showId,
            buyerName,
            buyerCompany || 'Booth Visitor',
            buyerEmail,
            ['BOOTH_QR', 'CARD_OCR', 'MANUAL_IMPORT'].includes(sourceMethod) ? sourceMethod : 'CARD_OCR',
          ],
        )
        await tx.query(
          `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message)
           VALUES ($1, 'TRADE_SHOW', $2, $3, $4, 'Trade Show Booth Check-In & Catalog Request', 'Captured via trade show badge / business card scan.')`,
          [session.tenantId, buyerName, buyerEmail, buyerCompany || 'Booth Visitor'],
        )
      }
    } else if (action === 'create_sequence') {
      const sequenceName = String(form.get('sequenceName') ?? '').trim()
      const audienceSource = String(form.get('audienceSource') ?? 'TRADE_SHOW_OPTIN')
      const dailyCap = Math.min(200, Math.max(1, Number(form.get('dailySendCap') ?? 40)))
      if (sequenceName) {
        await tx.query(
          `INSERT INTO outreach_sequence (tenant_id, sequence_name, audience_source, steps_count, daily_send_cap)
           VALUES ($1, $2, $3, 3, $4)`,
          [
            session.tenantId,
            sequenceName,
            ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'].includes(audienceSource) ? audienceSource : 'TRADE_SHOW_OPTIN',
            dailyCap,
          ],
        )
      }
    } else if (action === 'seed_search_queries') {
      const queryText = String(form.get('queryText') ?? '').trim() || 'dali-2 architectural led downlight manufacturer'
      const pagePath = String(form.get('pagePath') ?? '').trim() || '/en/products/dl-12-commercial-downlight'
      const impressions = Math.max(1, Number(form.get('impressions') ?? 840))
      const clicks = Math.max(0, Number(form.get('clicks') ?? 29))
      const ctr = (clicks / impressions) * 100
      const hint =
        ctr < 4
          ? 'High impressions with CTR < 4%: add verified lm/W efficacy, ENEC certification & MOQ directly in Meta Title.'
          : 'Healthy organic CTR: expand FAQ schema with project lead-time facts.'
      await tx.query(
        `INSERT INTO search_query_metric (tenant_id, search_engine, query_text, page_path, impressions, clicks, avg_position_tenths, optimization_hint)
         VALUES ($1, 'GOOGLE', $2, $3, $4, $5, 64, $6)`,
        [session.tenantId, queryText, pagePath, impressions, clicks, hint],
      )
    } else if (action === 'create_api_key') {
      const keyLabel = String(form.get('keyLabel') ?? '').trim() || 'ERP Integration Key'
      const issuedValue = ['tp', 'live', randomBytes(18).toString('hex')].join('_')
      const hash = createHash('sha256').update(issuedValue, 'utf8').digest('hex')
      await tx.query(
        `INSERT INTO tenant_open_api_key (tenant_id, key_label, key_prefix, key_sha256, scopes)
         VALUES ($1, $2, $3, $4, ARRAY['inquiries:read', 'products:read', 'quotes:read'])`,
        [session.tenantId, keyLabel, issuedValue.slice(0, 14), hash],
      )
    } else if (action === 'create_webhook') {
      const targetUrl = String(form.get('targetUrl') ?? '').trim()
      if (targetUrl.startsWith('https://')) {
        const sigRef = ['hookref', randomBytes(8).toString('hex')].join('_')
        await tx.query(
          `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
           VALUES ($1, $2, ARRAY['inquiry.created', 'quote.sent', 'payment.received'], $3)`,
          [session.tenantId, targetUrl, sigRef],
        )
      }
    }
  })

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
