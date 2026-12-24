import { createHash, createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { publicUrl } from '@platform/access-gate'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import {
  ALLOWED_EXPORT_DATASETS,
  ALLOWED_INDEXING_STATUSES,
  ALLOWED_KEY_SCOPES,
  ALLOWED_WEBHOOK_EVENTS,
  buildDatasetCsv,
  countEligibleAudienceContacts,
  DATASET_ALLOWED_ROLES,
  DEFAULT_WEBHOOK_EVENTS,
  type ExportDataset,
  exportDatasetWithOpenApiKey,
  extractOpenApiKeyFromHeaders,
  type G5LiveReleasePageItem,
  type IndexingStatus,
  MEMBER_DATASET_SQL,
  normalizeDatasetJsonItems,
  queryTenantLiveReleasePages,
  type WebhookEventType,
} from '@/server/r3r4-growth-store'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// CARD_OCR stays out on this legacy endpoint; dedicated multi-card batch OCR lives on /api/r3r4/d6-f7
const ALLOWED_LEAD_SOURCES = ['BOOTH_QR', 'MANUAL_IMPORT'] as const
const ALLOWED_AUDIENCE_SOURCES = ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'] as const
const ALLOWED_SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const
const ALLOWED_SEARCH_ENGINES = ['GOOGLE', 'BING'] as const
// Provider-verified provenance needs a provider import; a form can only record manual data
const ALLOWED_TELEMETRY_PROVENANCES = ['MANUAL_UNVERIFIED', 'MANUAL_IMPORT_CSV'] as const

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

function normalizePagePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  return trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

function findMatchingLivePage(livePages: readonly G5LiveReleasePageItem[], normalizedInput: string): G5LiveReleasePageItem | undefined {
  return livePages.find((p) => normalizedInput === p.route || normalizedInput === p.localizedPath)
}

function buildG5OptimizationHint(params: {
  readonly route: string
  readonly pageType: string
  readonly impressions: number
  readonly clicks: number
  readonly avgPositionTenths: number | null
  readonly indexingStatus: IndexingStatus
}): string {
  const { route, pageType, impressions, clicks, avgPositionTenths, indexingStatus } = params
  const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0
  const rankLabel = avgPositionTenths === null ? 'Unknown' : `#${(avgPositionTenths / 10).toFixed(1)}`
  const prefix = `Live page ${route} (${pageType}) · Status ${indexingStatus} · CTR ${ctr.toFixed(1)}% · Rank ${rankLabel}`

  const advice: string[] = []
  if (indexingStatus === 'BLOCKED_NOINDEX') {
    advice.push('Indexing anomaly (BLOCKED_NOINDEX): check page noindex/robots meta settings in /seo and republish if this page should be indexed.')
  } else if (indexingStatus === 'NOT_FOUND_404') {
    advice.push('Indexing anomaly (NOT_FOUND_404): configure a 301 redirect in /seo/redirects or restore the target route and republish.')
  } else if (indexingStatus === 'CANONICAL_MISMATCH') {
    advice.push(
      `Indexing anomaly (CANONICAL_MISMATCH): align canonical URL path in /seo with live route ${route} so search engines index the authoritative page.`,
    )
  } else if (indexingStatus === 'CRAWLED_NOT_INDEXED' || indexingStatus === 'DISCOVERED_NOT_INDEXED') {
    advice.push(
      `Indexing anomaly (${indexingStatus}): enrich ${route} in /editor with confirmed product specifications and factory facts from the fact ledger.`,
    )
  }

  if (impressions > 0 && ctr < 4) {
    advice.push(
      'Low CTR (<4.0%): refine page meta title and summary strictly with confirmed tenant facts (MOQ, lead time, verified specs; no unverified certifications).',
    )
  }

  if (advice.length === 0) {
    advice.push('maintain factual meta summary aligned with published specifications.')
  }

  return `${prefix}: ${advice.join(' ')}`
}

function parseCsvRowFields(line: string): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current.trim())
  return fields
}

function buildCanonicalWebhookEnvelope(params: {
  readonly event: WebhookEventType
  readonly dryRun: boolean
  readonly summary?: string
  readonly tenantId: string
  readonly timestamp: number
  readonly webhookId: string
}): { readonly payload: Record<string, unknown>; readonly serialized: string } {
  // Keys ordered by UTF-8 byte length ascending, then ASCII codepoint, matching PostgreSQL jsonb canonical key ordering
  const payload: Record<string, unknown> = {
    event: params.event,
    dryRun: params.dryRun,
  }
  if (params.summary && params.summary.trim().length > 0) {
    payload.summary = params.summary.trim().slice(0, 400)
  }
  payload.tenantId = params.tenantId
  payload.timestamp = params.timestamp
  payload.webhookId = params.webhookId
  return { payload, serialized: JSON.stringify(payload) }
}

function formatDatasetResponse(dataset: ExportDataset, rows: readonly Record<string, unknown>[], format: 'csv' | 'json'): Response {
  if (format === 'json') {
    const items = normalizeDatasetJsonItems(dataset, rows)
    return NextResponse.json(
      {
        ok: true,
        readOnly: true,
        resource: dataset,
        count: items.length,
        items,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'private, no-store' },
      },
    )
  }
  return new Response(buildDatasetCsv(dataset, rows), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${dataset}-export.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const exportValues = url.searchParams.getAll('export')
  if (exportValues.length > 1) {
    return NextResponse.json({ code: 'duplicate_export_selector' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const rawDataset = exportValues.length === 1 ? exportValues[0] : 'inquiries'
  const datasetInput = (rawDataset ?? '').trim().toLowerCase()
  if (!(ALLOWED_EXPORT_DATASETS as readonly string[]).includes(datasetInput)) {
    return NextResponse.json(
      { code: 'invalid_export_dataset', allowed: ALLOWED_EXPORT_DATASETS },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  const dataset = datasetInput as ExportDataset

  const rawFormat = (url.searchParams.get('format') ?? 'csv').trim().toLowerCase()
  if (rawFormat !== 'csv' && rawFormat !== 'json') {
    return NextResponse.json({ code: 'invalid_export_format', allowed: ['csv', 'json'] }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }
  const format = rawFormat as 'csv' | 'json'

  const db = await getDb()

  // G6-02: Scoped Open API Key authentication (Nginx-safe X-API-Key / x-open-api-key OR Authorization: Bearer <key>)
  const extractedKey = extractOpenApiKeyFromHeaders(request.headers)
  if (extractedKey.kind === 'invalid') {
    return NextResponse.json({ code: 'invalid_or_revoked_api_key' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }
  if (extractedKey.kind === 'key') {
    const exported = await exportDatasetWithOpenApiKey(db, extractedKey.rawKey, dataset)
    if (!exported.ok) {
      return NextResponse.json(exported.body, { status: exported.status, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return formatDatasetResponse(dataset, exported.rows, format)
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
    if (member?.status !== 'ACTIVE') {
      return { ok: false as const, status: 403, code: 'membership_inactive' }
    }
    const allowedRoles = DATASET_ALLOWED_ROLES[dataset]
    if (!allowedRoles.includes(member.role)) {
      return { ok: false as const, status: 403, code: 'forbidden_dataset_role', role: member.role, dataset }
    }
    const res = await tx.query<Record<string, unknown>>(MEMBER_DATASET_SQL[dataset], [session.tenantId])
    return { ok: true as const, rows: res.rows }
  })

  if (!result.ok) {
    return NextResponse.json({ code: result.code, dataset }, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return formatDatasetResponse(dataset, result.rows, format)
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
  const returnTo = String(form.get('returnTo') ?? '/')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'

  // Pre-read optional CSV upload file outside the DB transaction if provided
  let uploadedCsvText = ''
  if (action === 'import_search_csv') {
    const csvFile = form.get('csvFile')
    if (csvFile && typeof csvFile === 'object' && 'text' in csvFile && typeof csvFile.text === 'function') {
      uploadedCsvText = await csvFile.text()
    }
  }

  const db = await getDb()
  let errorResp: { readonly status: number; readonly body: Record<string, unknown> } | null = null
  let directReceipt: {
    readonly status: number
    readonly jsonBody: Record<string, unknown>
    readonly htmlTitle?: string
    readonly htmlSecretLabel?: string
    readonly htmlSecretValue?: string
    readonly htmlNote?: string
  } | null = null

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const memberRes = await tx.query<{ role: string; status: string }>(
      'SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid LIMIT 1',
      [session.tenantId, session.userId],
    )
    const member = memberRes.rows[0]
    if (member?.status !== 'ACTIVE') {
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
      const sourceMethod = String(form.get('sourceMethod') ?? 'MANUAL_IMPORT')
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

      const verifiedCountry = rawBuyerCountry !== '' && countryVerifiedFlag ? rawBuyerCountry : null
      const isCountryVerified = verifiedCountry !== null

      const showCheck = await tx.query<{ id: string }>('SELECT id FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        session.tenantId,
        showId,
      ])
      if (showCheck.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'show_not_found' } }
        return
      }

      const companyVal = (buyerCompany || 'Booth Visitor').slice(0, 300)
      const captureKey = createHash('sha256')
        .update(JSON.stringify([showId, buyerEmail, buyerName, companyVal, sourceMethod, verifiedCountry, outreachConsentFlag]))
        .digest('hex')
      const lead = await tx.query<{ id: string }>(
        `INSERT INTO trade_show_lead (
           tenant_id, show_id, buyer_name, buyer_company, buyer_email,
           buyer_country, country_verified, outreach_consent, consent_recorded_at,
           source_method, followup_sent, capture_key
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, CASE WHEN $8 THEN now() ELSE NULL END, $9, false, $10)
         ON CONFLICT (tenant_id, capture_key) WHERE capture_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [session.tenantId, showId, buyerName, companyVal, buyerEmail, verifiedCountry, isCountryVerified, outreachConsentFlag, sourceMethod, captureKey],
      )
      if (lead.rows.length === 0) return
      await tx.query('UPDATE trade_show_event SET leads_count = leads_count + 1 WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, showId])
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
      const rawIndexingStatus =
        String(form.get('indexingStatus') ?? 'INDEXED')
          .trim()
          .toUpperCase() || 'INDEXED'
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
      if (!(ALLOWED_INDEXING_STATUSES as readonly string[]).includes(rawIndexingStatus)) {
        errorResp = { status: 400, body: { code: 'invalid_indexing_status', allowed: ALLOWED_INDEXING_STATUSES } }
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

      const livePages = await queryTenantLiveReleasePages(tx, session.tenantId)
      const normalizedInput = normalizePagePath(pagePath)
      const matchedPage = findMatchingLivePage(livePages, normalizedInput)
      if (!matchedPage) {
        errorResp = { status: 422, body: { code: 'unverified_page_path', pagePath } }
        return
      }

      const indexingStatus = rawIndexingStatus as IndexingStatus
      const hint = buildG5OptimizationHint({
        route: matchedPage.route,
        pageType: matchedPage.pageType,
        impressions,
        clicks,
        avgPositionTenths,
        indexingStatus,
      })

      await tx.query(
        `INSERT INTO search_query_metric (
           tenant_id, search_engine, query_text, page_path, bound_page_id,
           indexing_status, telemetry_provenance, impressions, clicks, avg_position_tenths, optimization_hint
         )
         VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11)`,
        [
          session.tenantId,
          searchEngine,
          queryText,
          normalizedInput,
          matchedPage.id,
          indexingStatus,
          telemetryProvenance,
          impressions,
          clicks,
          avgPositionTenths,
          hint,
        ],
      )
    } else if (action === 'import_search_csv') {
      const searchEngine = String(form.get('searchEngine') ?? 'GOOGLE')
        .trim()
        .toUpperCase()
      if (!(ALLOWED_SEARCH_ENGINES as readonly string[]).includes(searchEngine)) {
        errorResp = { status: 400, body: { code: 'invalid_search_engine' } }
        return
      }

      const inlineCsvText = String(form.get('csvText') ?? '')
      const combinedRaw = [uploadedCsvText, inlineCsvText].filter((s) => s.trim().length > 0).join('\n')
      const lines = combinedRaw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)

      if (lines.length === 0) {
        errorResp = { status: 400, body: { code: 'empty_search_csv' } }
        return
      }

      const firstFields = parseCsvRowFields(lines[0] ?? '')
      const hasHeader = firstFields[0]?.toLowerCase() === 'query' && (firstFields[1]?.toLowerCase() === 'page_path' || firstFields[1]?.toLowerCase() === 'page')
      const dataLines = hasHeader ? lines.slice(1) : lines

      if (dataLines.length === 0) {
        errorResp = { status: 400, body: { code: 'empty_search_csv' } }
        return
      }
      if (dataLines.length > 200) {
        errorResp = { status: 400, body: { code: 'search_csv_batch_too_large', maxRows: 200 } }
        return
      }

      const livePages = await queryTenantLiveReleasePages(tx, session.tenantId)
      const parsedRows: {
        readonly queryText: string
        readonly normalizedPath: string
        readonly boundPageId: string
        readonly impressions: number
        readonly clicks: number
        readonly avgPositionTenths: number | null
        readonly indexingStatus: IndexingStatus
        readonly hint: string
      }[] = []

      for (let idx = 0; idx < dataLines.length; idx++) {
        const lineNo = hasHeader ? idx + 2 : idx + 1
        const cols = parseCsvRowFields(dataLines[idx] ?? '')
        if (cols.length < 4 || cols.length > 6) {
          errorResp = { status: 400, body: { code: 'invalid_search_csv_columns', lineNumber: lineNo } }
          return
        }
        const queryText = (cols[0] ?? '').trim()
        const rawPath = (cols[1] ?? '').trim()
        const rawImpr = (cols[2] ?? '').trim()
        const rawClk = (cols[3] ?? '').trim()
        const rawPos = (cols[4] ?? '').trim()
        const rawStatus = (cols[5] ?? '').trim().toUpperCase() || 'INDEXED'

        if (queryText.length < 2 || queryText.length > 240 || !rawPath.startsWith('/') || rawPath.length > 500) {
          errorResp = { status: 400, body: { code: 'invalid_search_query_input', lineNumber: lineNo } }
          return
        }
        if (rawImpr === '' || rawClk === '') {
          errorResp = { status: 400, body: { code: 'missing_impressions_or_clicks', lineNumber: lineNo } }
          return
        }
        const impressions = Number(rawImpr)
        const clicks = Number(rawClk)
        if (!Number.isInteger(impressions) || impressions < 0 || !Number.isInteger(clicks) || clicks < 0 || clicks > impressions) {
          errorResp = { status: 400, body: { code: 'invalid_impressions_or_clicks', lineNumber: lineNo } }
          return
        }

        let avgPositionTenths: number | null = null
        if (rawPos !== '' && rawPos.toLowerCase() !== 'unknown' && rawPos !== '-') {
          const parsedPos = Number(rawPos)
          if (!Number.isFinite(parsedPos) || parsedPos < 1 || parsedPos > 1000) {
            errorResp = { status: 400, body: { code: 'invalid_avg_position', lineNumber: lineNo } }
            return
          }
          avgPositionTenths = Math.round(parsedPos * 10)
        }

        if (!(ALLOWED_INDEXING_STATUSES as readonly string[]).includes(rawStatus)) {
          errorResp = { status: 400, body: { code: 'invalid_indexing_status', lineNumber: lineNo, allowed: ALLOWED_INDEXING_STATUSES } }
          return
        }

        const normalizedPath = normalizePagePath(rawPath)
        const matchedPage = findMatchingLivePage(livePages, normalizedPath)
        if (!matchedPage) {
          errorResp = { status: 422, body: { code: 'unverified_page_path', pagePath: rawPath, lineNumber: lineNo } }
          return
        }

        const indexingStatus = rawStatus as IndexingStatus
        parsedRows.push({
          queryText,
          normalizedPath,
          boundPageId: matchedPage.id,
          impressions,
          clicks,
          avgPositionTenths,
          indexingStatus,
          hint: buildG5OptimizationHint({
            route: matchedPage.route,
            pageType: matchedPage.pageType,
            impressions,
            clicks,
            avgPositionTenths,
            indexingStatus,
          }),
        })
      }

      for (const item of parsedRows) {
        await tx.query(
          `INSERT INTO search_query_metric (
             tenant_id, search_engine, query_text, page_path, bound_page_id,
             indexing_status, telemetry_provenance, impressions, clicks, avg_position_tenths, optimization_hint
           )
           VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, 'MANUAL_IMPORT_CSV', $7, $8, $9, $10)`,
          [
            session.tenantId,
            searchEngine,
            item.queryText,
            item.normalizedPath,
            item.boundPageId,
            item.indexingStatus,
            item.impressions,
            item.clicks,
            item.avgPositionTenths,
            item.hint,
          ],
        )
      }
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
      const scopes = [...new Set(form.getAll('scopes').map((s) => String(s).trim()))]
      if (scopes.length === 0 || !scopes.every((s) => (ALLOWED_KEY_SCOPES as readonly string[]).includes(s))) {
        errorResp = { status: 400, body: { code: 'invalid_key_scopes', allowed: ALLOWED_KEY_SCOPES } }
        return
      }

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

      const requestedEvents = [
        ...new Set(
          form
            .getAll('subscribedEvents')
            .map((e) => String(e).trim())
            .filter(Boolean),
        ),
      ]
      if (requestedEvents.length > 0 && !requestedEvents.every((e) => (ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(e))) {
        errorResp = { status: 400, body: { code: 'invalid_webhook_events', allowed: ALLOWED_WEBHOOK_EVENTS } }
        return
      }
      const subscribedEvents = requestedEvents.length > 0 ? requestedEvents : [...DEFAULT_WEBHOOK_EVENTS]

      const sigRef = ['tphook', randomBytes(12).toString('hex')].join('_')
      await tx.query(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref, delivery_verified)
         VALUES ($1::uuid, $2, $3::text[], $4, false)`,
        [session.tenantId, targetUrl, subscribedEvents, sigRef],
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

      const rawEventType = String(form.get('eventType') ?? '').trim()
      let eventType: WebhookEventType
      if (rawEventType !== '') {
        if (!(ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(rawEventType)) {
          errorResp = { status: 400, body: { code: 'invalid_webhook_event_type', allowed: ALLOWED_WEBHOOK_EVENTS } }
          return
        }
        if (!hook.subscribed_events.includes(rawEventType)) {
          errorResp = { status: 409, body: { code: 'event_not_subscribed_by_webhook', subscribedEvents: hook.subscribed_events } }
          return
        }
        eventType = rawEventType as WebhookEventType
      } else {
        const candidate = hook.subscribed_events[0] ?? 'inquiry.created'
        eventType = ((ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(candidate) ? candidate : 'inquiry.created') as WebhookEventType
      }

      const timestampSec = Math.floor(Date.now() / 1000)
      const { payload, serialized } = buildCanonicalWebhookEnvelope({
        event: eventType,
        dryRun: true,
        tenantId: session.tenantId,
        timestamp: timestampSec,
        webhookId: hook.id,
      })
      const hmac = createHmac('sha256', hook.signing_secret_ref).update(`${timestampSec}.${serialized}`, 'utf8').digest('hex')
      const sigHeader = `t=${timestampSec},v1=${hmac}`

      await tx.query(
        `UPDATE tenant_webhook_endpoint
            SET last_dry_run_at = now(),
                last_dry_run_signature = $3,
                delivery_verified = false
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, webhookId, sigHeader],
      )
      await tx.query(
        `INSERT INTO tenant_webhook_delivery (tenant_id, webhook_id, event_type, payload, signature_header, delivery_status)
         VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5, 'SIGNED_OUTBOX_QUEUED')`,
        [session.tenantId, webhookId, eventType, JSON.stringify(payload), sigHeader],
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
        htmlTitle: 'Local signature check (nothing was sent)',
        htmlSecretLabel: `${hook.target_url} (${eventType})`,
        htmlSecretValue: sigHeader,
        htmlNote: '这是在本机计算的签名示例，没有向该地址发送任何请求，也不代表投递成功。',
      }
    } else if (action === 'enqueue_webhook_event') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const rawEventType = String(form.get('eventType') ?? '').trim()
      if (!(ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(rawEventType)) {
        errorResp = { status: 400, body: { code: 'invalid_webhook_event_type', allowed: ALLOWED_WEBHOOK_EVENTS } }
        return
      }
      const eventType = rawEventType as WebhookEventType
      const rawWebhookId = String(form.get('webhookId') ?? '').trim()
      const eventSummary = String(form.get('eventSummary') ?? '').trim()

      let targetHooks: {
        id: string
        target_url: string
        signing_secret_ref: string
        active: boolean
        subscribed_events: string[]
      }[] = []

      if (rawWebhookId !== '') {
        if (!UUID_RE.test(rawWebhookId)) {
          errorResp = { status: 400, body: { code: 'invalid_webhook_id' } }
          return
        }
        const singleRes = await tx.query<{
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
          [session.tenantId, rawWebhookId],
        )
        const hook = singleRes.rows[0]
        if (!hook) {
          errorResp = { status: 404, body: { code: 'webhook_not_found' } }
          return
        }
        if (!hook.active) {
          errorResp = { status: 409, body: { code: 'webhook_inactive' } }
          return
        }
        if (!hook.subscribed_events.includes(eventType)) {
          errorResp = { status: 409, body: { code: 'event_not_subscribed_by_webhook', subscribedEvents: hook.subscribed_events } }
          return
        }
        targetHooks = [hook]
      } else {
        const matchingRes = await tx.query<{
          id: string
          target_url: string
          signing_secret_ref: string
          active: boolean
          subscribed_events: string[]
        }>(
          `SELECT id::text AS id, target_url, signing_secret_ref, active, subscribed_events
             FROM tenant_webhook_endpoint
            WHERE tenant_id = $1::uuid
              AND active = true
              AND $2 = ANY (subscribed_events)
            ORDER BY created_at DESC
            FOR UPDATE`,
          [session.tenantId, eventType],
        )
        if (matchingRes.rows.length === 0) {
          errorResp = { status: 409, body: { code: 'no_active_subscribed_webhooks', eventType } }
          return
        }
        targetHooks = matchingRes.rows
      }

      const timestampSec = Math.floor(Date.now() / 1000)
      for (const hook of targetHooks) {
        const { payload, serialized } = buildCanonicalWebhookEnvelope({
          event: eventType,
          dryRun: false,
          summary: eventSummary || `Signed ${eventType} event queued for merchant webhook`,
          tenantId: session.tenantId,
          timestamp: timestampSec,
          webhookId: hook.id,
        })
        const hmac = createHmac('sha256', hook.signing_secret_ref).update(`${timestampSec}.${serialized}`, 'utf8').digest('hex')
        const sigHeader = `t=${timestampSec},v1=${hmac}`

        await tx.query(
          `UPDATE tenant_webhook_endpoint
              SET last_dry_run_at = now(),
                  last_dry_run_signature = $3
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, hook.id, sigHeader],
        )
        await tx.query(
          `INSERT INTO tenant_webhook_delivery (tenant_id, webhook_id, event_type, payload, signature_header, delivery_status)
           VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5, 'SIGNED_OUTBOX_QUEUED')`,
          [session.tenantId, hook.id, eventType, JSON.stringify(payload), sigHeader],
        )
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
      readonly htmlNote?: string
    } = directReceipt
    const accept = request.headers.get('accept') ?? ''
    if (accept.includes('text/html') && !accept.includes('application/json')) {
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:40px auto;padding:24px;line-height:1.5"><h1>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</h1><p><strong>${escapeHtml(receipt.htmlSecretLabel ?? '')}</strong></p><pre style="background:#f4f4f5;padding:16px;border-radius:8px;overflow-x:auto;font-size:14px">${escapeHtml(receipt.htmlSecretValue ?? '')}</pre><p>${escapeHtml(receipt.htmlNote ?? '此一次性明文回执不会存入数据库（库内仅保存 SHA-256 摘要）。请立即复制保存。')}</p><p><a href="${escapeHtml(safeReturn)}">返回数据与开放接口工作台 →</a></p></body></html>`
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
