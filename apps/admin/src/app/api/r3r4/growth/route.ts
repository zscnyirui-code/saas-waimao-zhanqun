import { createHash, createHmac, randomBytes } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import type { Tx } from '@platform/db'
import { openWebhookSecret, sealWebhookSecret } from '@platform/db-repositories/webhook-secret'
import { NextResponse } from 'next/server'
import { API_KEY_REPEAT_WINDOW_SEC, newApiKey, ONCE_RECEIPT_COOKIE, ONCE_RECEIPT_TTL_SEC, openApiKeyReceipt, sealApiKeyReceipt } from '@/server/api-key-receipt'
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
  formatLocalizedG5Advice,
  type IndexingStatus,
  MEMBER_DATASET_SQL,
  matchG5TargetRoute,
  normalizeDatasetJsonItems,
  normalizeG5IndexingStatusInput,
  normalizeG5PagePathInput,
  queryTenantG5RouteCatalog,
  type WebhookEventType,
} from '@/server/r3r4-growth-store'
import { currentSession } from '@/server/session'
import {
  dispatchMemberWebhookEvent,
  encodeOneTimeWebhookReceiptCookie,
  isSyntacticallySafePublicHttpsWebhookUrl,
  ONE_TIME_WEBHOOK_RECEIPT_COOKIE,
} from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ALLOWED_LEAD_SOURCES = ['BOOTH_QR', 'MANUAL_IMPORT'] as const
const ALLOWED_AUDIENCE_SOURCES = ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'] as const
const ALLOWED_SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const
const ALLOWED_SEARCH_ENGINES = ['GOOGLE', 'BING'] as const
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

interface RawSearchImportRecord {
  readonly lineNumber: number
  readonly rawQuery: string
  readonly rawPage: string
  readonly rawImpressions: string
  readonly rawClicks: string
  readonly rawPosition: string
  readonly rawIndexingStatus: string
  readonly urlOnlyIndexingRow: boolean
}

const HEADER_ALIASES = {
  query: new Set(['query', 'queries', 'top queries', 'search query', 'keyword', '查询词', '热门查询', '搜索词']),
  page: new Set(['page_path', 'page', 'pages', 'top pages', 'url', 'landing page', '网址', '网页', '页面', '页面路径']),
  impressions: new Set(['impressions', 'impr', '展示次数', '曝光量', '展示量']),
  clicks: new Set(['clicks', 'click', '点击次数', '点击量']),
  ctr: new Set(['ctr', '点击率']),
  position: new Set(['avg_position', 'avgposition', 'position', 'average position', 'pos', '排名', '平均排名']),
  status: new Set(['indexing_status', 'indexingstatus', 'indexing status', 'status', 'reason', 'coverage state', '收录状态', '状态', '原因']),
  // Search Console's indexing drill-down export is "URL,Last crawled": the reason is the report itself, not a column.
  lastCrawled: new Set(['last crawled', '上次抓取时间', '上次抓取日期']),
} as const

function readFirstObjectProp(obj: Record<string, unknown>, candidates: readonly string[]): string {
  const entries = Object.entries(obj)
  for (const cand of candidates) {
    const target = cand.toLowerCase()
    const hit = entries.find(([k]) => k.trim().toLowerCase() === target)
    if (hit && hit[1] !== undefined && hit[1] !== null) {
      return String(hit[1]).trim()
    }
  }
  return ''
}

/** Stored as the query text of rows that name a page only. Page figures and indexing reasons come in separate exports. */
const PAGE_INDEXING_LABEL = '(page indexing)'
const PAGE_TOTAL_LABEL = '(page total)'

function parseSearchImportPayload(
  rawText: string,
):
  | { readonly ok: true; readonly rows: readonly RawSearchImportRecord[]; readonly needsStatus?: boolean }
  | { readonly ok: false; readonly code: string; readonly lineNumber?: number } {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim()
  if (!cleaned) {
    return { ok: false, code: 'empty_search_csv' }
  }

  // 1. JSON payload (array or { rows / queries / pages: [...] }, including GSC Search Analytics API rows)
  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(cleaned)
    } catch {
      return { ok: false, code: 'invalid_search_json' }
    }
    let items: unknown[] | null = null
    if (Array.isArray(parsedJson)) {
      items = parsedJson
    } else if (parsedJson && typeof parsedJson === 'object') {
      const rec = parsedJson as Record<string, unknown>
      if (Array.isArray(rec.rows)) items = rec.rows
      else if (Array.isArray(rec.queries)) items = rec.queries
      else if (Array.isArray(rec.pages)) items = rec.pages
    }
    if (!items || items.length === 0) {
      return { ok: false, code: 'empty_search_csv' }
    }
    if (items.length > 1000) {
      return { ok: false, code: 'search_csv_batch_too_large' }
    }

    const out: RawSearchImportRecord[] = []
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, code: 'invalid_search_json_row', lineNumber: idx + 1 }
      }
      const obj = item as Record<string, unknown>
      const keysArr = Array.isArray(obj.keys) ? obj.keys.map((x) => String(x ?? '').trim()) : null
      let rawQuery = readFirstObjectProp(obj, ['query', 'queryText', 'query_text', 'Top queries', 'keyword', '查询词', '热门查询'])
      let rawPage = readFirstObjectProp(obj, ['page', 'page_path', 'pagePath', 'url', 'Top pages', '网址', '网页'])
      if (keysArr && keysArr.length > 0) {
        if (!rawQuery && !rawPage) {
          if (keysArr.length >= 2) {
            const firstLooksUrl = keysArr[0]?.startsWith('/') || /^https?:\/\//i.test(keysArr[0] ?? '')
            rawQuery = firstLooksUrl ? (keysArr[1] ?? '') : (keysArr[0] ?? '')
            rawPage = firstLooksUrl ? (keysArr[0] ?? '') : (keysArr[1] ?? '')
          } else {
            const only = keysArr[0] ?? ''
            if (only.startsWith('/') || /^https?:\/\//i.test(only)) rawPage = only
            else rawQuery = only
          }
        }
      }
      const rawImpressions = readFirstObjectProp(obj, ['impressions', 'impr', '展示次数', '曝光量'])
      const rawClicks = readFirstObjectProp(obj, ['clicks', '点击次数', '点击量'])
      const rawPosition = readFirstObjectProp(obj, ['avg_position', 'avgPosition', 'position', 'Average position', '排名', '平均排名'])
      const rawIndexingStatus = readFirstObjectProp(obj, [
        'indexing_status',
        'indexingStatus',
        'Indexing status',
        'status',
        'reason',
        'Coverage state',
        '收录状态',
        '原因',
      ])
      const urlOnly = !rawQuery && Boolean(rawPage)
      out.push({
        lineNumber: idx + 1,
        rawQuery: !urlOnly ? rawQuery : !rawIndexingStatus && (rawImpressions || rawClicks) ? PAGE_TOTAL_LABEL : PAGE_INDEXING_LABEL,
        rawPage,
        rawImpressions: rawImpressions === '' && urlOnly ? '0' : rawImpressions,
        rawClicks: rawClicks === '' && urlOnly ? '0' : rawClicks,
        rawPosition,
        rawIndexingStatus,
        urlOnlyIndexingRow: urlOnly,
      })
    }
    return { ok: true, rows: out }
  }

  // 2. CSV payload (header-based GSC / Bing export OR positional CSV)
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) {
    return { ok: false, code: 'empty_search_csv' }
  }

  const firstCols = parseCsvRowFields(lines[0] ?? '').map((c) =>
    c
      .replace(/^\uFEFF/, '')
      .trim()
      .toLowerCase(),
  )
  const colIdx = {
    query: firstCols.findIndex((c) => HEADER_ALIASES.query.has(c)),
    page: firstCols.findIndex((c) => HEADER_ALIASES.page.has(c)),
    impressions: firstCols.findIndex((c) => HEADER_ALIASES.impressions.has(c)),
    clicks: firstCols.findIndex((c) => HEADER_ALIASES.clicks.has(c)),
    ctr: firstCols.findIndex((c) => HEADER_ALIASES.ctr.has(c)),
    position: firstCols.findIndex((c) => HEADER_ALIASES.position.has(c)),
    status: firstCols.findIndex((c) => HEADER_ALIASES.status.has(c)),
    lastCrawled: firstCols.findIndex((c) => HEADER_ALIASES.lastCrawled.has(c)),
  }

  // Search Console's "Queries" export has no page column; the form's page choice supplies it.
  const hasRecognizedHeader =
    (colIdx.page >= 0 && (colIdx.query >= 0 || colIdx.status >= 0 || colIdx.impressions >= 0 || colIdx.clicks >= 0 || colIdx.lastCrawled >= 0)) ||
    (colIdx.query >= 0 && (colIdx.impressions >= 0 || colIdx.clicks >= 0))
  const dataLines = hasRecognizedHeader ? lines.slice(1) : lines
  if (dataLines.length === 0) {
    return { ok: false, code: 'empty_search_csv' }
  }
  if (dataLines.length > 1000) {
    return { ok: false, code: 'search_csv_batch_too_large' }
  }

  const out: RawSearchImportRecord[] = []
  for (let idx = 0; idx < dataLines.length; idx++) {
    const lineNo = hasRecognizedHeader ? idx + 2 : idx + 1
    const cols = parseCsvRowFields(dataLines[idx] ?? '')

    if (hasRecognizedHeader) {
      const rawQuery = colIdx.query >= 0 ? (cols[colIdx.query] ?? '').trim() : ''
      const rawPage = colIdx.page >= 0 ? (cols[colIdx.page] ?? '').trim() : ''
      const rawImpressions = colIdx.impressions >= 0 ? (cols[colIdx.impressions] ?? '').trim() : ''
      const rawClicks = colIdx.clicks >= 0 ? (cols[colIdx.clicks] ?? '').trim() : ''
      const rawPosition = colIdx.position >= 0 ? (cols[colIdx.position] ?? '').trim() : ''
      const rawIndexingStatus = colIdx.status >= 0 ? (cols[colIdx.status] ?? '').trim() : ''
      const urlOnly = colIdx.query < 0 || (!rawQuery && Boolean(rawPage))
      out.push({
        lineNumber: lineNo,
        rawQuery:
          urlOnly && !rawQuery ? (!rawIndexingStatus && (colIdx.impressions >= 0 || colIdx.clicks >= 0) ? PAGE_TOTAL_LABEL : PAGE_INDEXING_LABEL) : rawQuery,
        rawPage,
        rawImpressions: rawImpressions === '' && (colIdx.impressions < 0 || urlOnly) ? '0' : rawImpressions,
        rawClicks: rawClicks === '' && (colIdx.clicks < 0 || urlOnly) ? '0' : rawClicks,
        rawPosition,
        rawIndexingStatus,
        urlOnlyIndexingRow: urlOnly,
      })
    } else {
      // Positional CSV: either URL-only 2-column (url,indexing_status) or 4..6-column (query,page_path,impressions,clicks,avg_position,indexing_status)
      if (cols.length === 2 && ((cols[0] ?? '').startsWith('/') || /^https?:\/\//i.test(cols[0] ?? ''))) {
        out.push({
          lineNumber: lineNo,
          rawQuery: PAGE_INDEXING_LABEL,
          rawPage: cols[0] ?? '',
          rawImpressions: '0',
          rawClicks: '0',
          rawPosition: '',
          rawIndexingStatus: cols[1] ?? '',
          urlOnlyIndexingRow: true,
        })
        continue
      }
      if (cols.length < 4 || cols.length > 6) {
        return { ok: false, code: 'invalid_search_csv_columns', lineNumber: lineNo }
      }
      out.push({
        lineNumber: lineNo,
        rawQuery: cols[0] ?? '',
        rawPage: cols[1] ?? '',
        rawImpressions: cols[2] ?? '',
        rawClicks: cols[3] ?? '',
        rawPosition: cols[4] ?? '',
        rawIndexingStatus: cols[5] ?? '',
        urlOnlyIndexingRow: false,
      })
    }
  }

  return { ok: true, rows: out, needsStatus: hasRecognizedHeader && colIdx.lastCrawled >= 0 && colIdx.status < 0 }
}

function parseCleanCount(raw: string): number {
  const normalized = raw.replace(/,/g, '').trim()
  if (normalized === '') return Number.NaN
  return Number(normalized)
}

function buildCanonicalDryRunEnvelope(params: {
  readonly event: WebhookEventType
  readonly dryRun: boolean
  readonly tenantId: string
  readonly timestamp: number
  readonly webhookId: string
}): { readonly payload: Record<string, unknown>; readonly serialized: string } {
  const payload: Record<string, unknown> = {
    event: params.event,
    dryRun: params.dryRun,
    tenantId: params.tenantId,
    timestamp: params.timestamp,
    webhookId: params.webhookId,
  }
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
  // The byte order mark makes Excel read the download as UTF-8 instead of garbling Chinese text.
  return new Response(`\uFEFF${buildDatasetCsv(dataset, rows)}`, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${dataset}-export.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
}

const receiptCookieOptions = (url: URL) => ({ httpOnly: true, sameSite: 'lax', secure: url.protocol === 'https:', path: '/api/r3r4/growth' }) as const

/** Shows the just issued key once: the response that carries it also removes the cookie, so a reload finds nothing. */
async function showApiKeyReceipt(request: Request, url: URL): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.redirect(new URL('/login', url.origin), 303)
  const raw = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ONCE_RECEIPT_COOKIE}=`))
    ?.slice(ONCE_RECEIPT_COOKIE.length + 1)
  const receipt = openApiKeyReceipt(raw, session)
  const title = receipt ? 'Open API Key Issued (One-Time Receipt)' : 'API key already shown'
  const body = receipt
    ? `<p><strong>${escapeHtml(receipt.label)}</strong></p><pre style="background:#f4f4f5;padding:16px;border-radius:8px;overflow-x:auto;font-size:14px">${escapeHtml(receipt.apiKey)}</pre><p>此一次性明文回执不会存入数据库（库内仅保存 SHA-256 摘要）。请立即复制保存。</p><p lang="en">This key is shown only once; we keep just its SHA-256 hash. Copy it now.</p>`
    : '<p>密钥只显示一次，现在无法再次查看。没有复制到的话，请吊销它并重新签发。</p><p lang="en">The key is shown only once and cannot be shown again. If you did not copy it, revoke it and issue a new one.</p>'
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:40px auto;padding:24px;line-height:1.5"><h1>${title}</h1>${body}<p><a href="/settings/data-api" style="display:inline-block;padding:12px 0">返回数据与开放接口工作台 / Back to data &amp; API →</a></p></body></html>`
  const response = new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' } })
  response.cookies.set(ONCE_RECEIPT_COOKIE, '', { ...receiptCookieOptions(url), maxAge: 0 })
  return response
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.searchParams.get('receipt') === 'api_key') return showApiKeyReceipt(request, url)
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

/** Search data is kept against the site's pages, so writing it needs the same right as editing them. */
async function canEditPages(tx: Pick<Tx, 'query'>, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [tenantId])
  return res.rows[0]?.allowed === true
}

/** The key itself and its hash never go into the record */
async function auditOpenApiKey(
  tx: Pick<Tx, 'query'>,
  session: { readonly tenantId: string; readonly userId: string },
  action: 'open_api_key.created' | 'open_api_key.revoked',
  keyId: string,
  metadata: Readonly<Record<string, unknown>>,
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'tenant_open_api_key', $4::uuid, $5::jsonb)`,
    [session.tenantId, session.userId, action, keyId, JSON.stringify(metadata)],
  )
}

/**
 * The newest import wins per engine, query and page. Called once for a whole file, before its rows are written, so rows that
 * one export lists apart stay apart. The lock keeps the same file sent twice at the same moment from being stored twice.
 *
 * Page figures and indexing reasons of one page do not replace each other. Page figures were once stored under the indexing
 * label: an old row under it that is indexed and has impressions counts as page figures. A row that states both replaces both.
 */
async function dropSupersededSearchRows(
  tx: Pick<Tx, 'query'>,
  tenantId: string,
  searchEngine: string,
  rows: readonly { readonly queryText: string; readonly normalizedPath: string; readonly impressions: number }[],
): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [tenantId, 'g5_search_import'])
  await tx.query(
    `DELETE FROM search_query_metric m
      USING unnest($3::text[], $4::text[], $5::boolean[]) AS n(query_text, page_path, has_figures)
      WHERE m.tenant_id = $1::uuid AND m.search_engine = $2 AND m.page_path = n.page_path
        AND ((m.query_text = n.query_text
              AND (n.query_text <> $6 OR n.has_figures OR NOT (m.indexing_status = 'INDEXED' AND m.impressions > 0)))
          OR (n.query_text = $7 AND m.query_text = $6 AND m.indexing_status = 'INDEXED' AND m.impressions > 0)
          OR (n.query_text = $6 AND n.has_figures AND m.query_text = $7))`,
    [
      tenantId,
      searchEngine,
      rows.map((r) => r.queryText),
      rows.map((r) => r.normalizedPath),
      rows.map((r) => r.impressions > 0),
      PAGE_INDEXING_LABEL,
      PAGE_TOTAL_LABEL,
    ],
  )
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
  const hasExplicitReturnTo = form.has('returnTo')
  const returnTo = String(form.get('returnTo') ?? '/')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'
  const accept = request.headers.get('accept') ?? ''
  const wantsJson = accept.includes('application/json')
  const isBrowserHtmlForm = accept.includes('text/html') && !wantsJson && hasExplicitReturnTo

  let uploadedImportText = ''
  if (action === 'import_search_csv' || action === 'import_search_data') {
    const csvFile = form.get('csvFile') ?? form.get('importFile')
    if (csvFile && typeof csvFile === 'object' && 'text' in csvFile && typeof csvFile.text === 'function') {
      uploadedImportText = await csvFile.text()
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
  let pendingWebhookReceiptCookie: string | null = null
  let apiKeyIssued: { readonly label: string; readonly apiKey: string } | null = null
  let createdWebhookJson: Record<string, unknown> | null = null
  let pendingLiveWebhookDispatch: {
    readonly eventType: WebhookEventType
    readonly webhookId?: string
    readonly summary: string
    /** Set on retry: the failed delivery's own data is sent again. */
    readonly data?: Record<string, unknown>
    redeliveryOf?: string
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
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, assignee_id)
         VALUES ($1::uuid, 'TRADE_SHOW', $2, $3, $4, $5, 'Trade Show Booth Check-In & Catalog Request', 'Captured via trade show badge / business card scan.',
                 CASE WHEN app_own_inquiries_only() THEN app_user_id() END)`,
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
      if (!(await canEditPages(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_search_role' } }
        return
      }
      const rawQueryText = String(form.get('queryText') ?? '').trim()
      const rawPageInput = String(form.get('pagePath') ?? '').trim()
      const searchEngine = String(form.get('searchEngine') ?? 'GOOGLE')
        .trim()
        .toUpperCase()
      const telemetryProvenance = String(form.get('telemetryProvenance') ?? 'MANUAL_UNVERIFIED')
        .trim()
        .toUpperCase()
      const rawIndexingInput = String(form.get('indexingStatus') ?? 'INDEXED').trim()
      const indexingStatus = normalizeG5IndexingStatusInput(rawIndexingInput)
      const rawImpressions = String(form.get('impressions') ?? '').trim()
      const rawClicks = String(form.get('clicks') ?? '').trim()
      const rawAvgPos = String(form.get('avgPosition') ?? '').trim()

      if (!indexingStatus) {
        errorResp = { status: 400, body: { code: 'invalid_indexing_status', allowed: ALLOWED_INDEXING_STATUSES } }
        return
      }

      const normalizedPath = normalizeG5PagePathInput(rawPageInput)
      const queryText = rawQueryText === '' && indexingStatus !== 'INDEXED' ? PAGE_INDEXING_LABEL : rawQueryText

      if (queryText.length < 2 || queryText.length > 240 || !normalizedPath) {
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

      const effectiveRawImpr = rawImpressions === '' && indexingStatus !== 'INDEXED' ? '0' : rawImpressions
      const effectiveRawClicks = rawClicks === '' && indexingStatus !== 'INDEXED' ? '0' : rawClicks
      if (effectiveRawImpr === '' || effectiveRawClicks === '') {
        errorResp = { status: 400, body: { code: 'missing_impressions_or_clicks' } }
        return
      }
      const impressions = parseCleanCount(effectiveRawImpr)
      const clicks = parseCleanCount(effectiveRawClicks)
      if (!Number.isInteger(impressions) || impressions < 0 || !Number.isInteger(clicks) || clicks < 0 || clicks > impressions) {
        errorResp = { status: 400, body: { code: 'invalid_impressions_or_clicks' } }
        return
      }

      let avgPositionTenths: number | null = null
      if (rawAvgPos !== '' && rawAvgPos.toLowerCase() !== 'unknown' && rawAvgPos !== '-') {
        const parsedPos = Number(rawAvgPos)
        if (!Number.isFinite(parsedPos) || parsedPos < 1 || parsedPos > 1000) {
          errorResp = { status: 400, body: { code: 'invalid_avg_position' } }
          return
        }
        avgPositionTenths = Math.round(parsedPos * 10)
      }

      const catalog = await queryTenantG5RouteCatalog(tx, session.tenantId)
      const matched = matchG5TargetRoute(catalog, normalizedPath, indexingStatus)
      if (!matched) {
        errorResp = { status: 422, body: { code: 'unverified_page_path', pagePath: rawPageInput } }
        return
      }

      const hint = formatLocalizedG5Advice(
        {
          pagePath: normalizedPath,
          boundPageRoute: matched.route,
          boundPageType: matched.pageType,
          indexingStatus,
          impressions,
          clicks,
          avgPositionTenths,
        },
        true,
      )

      await dropSupersededSearchRows(tx, session.tenantId, searchEngine, [{ queryText, normalizedPath, impressions }])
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
          normalizedPath,
          matched.boundPageId,
          indexingStatus,
          telemetryProvenance,
          impressions,
          clicks,
          avgPositionTenths,
          hint,
        ],
      )
    } else if (action === 'import_search_csv' || action === 'import_search_data') {
      if (!(await canEditPages(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_search_role' } }
        return
      }
      const searchEngine = String(form.get('searchEngine') ?? 'GOOGLE')
        .trim()
        .toUpperCase()
      if (!(ALLOWED_SEARCH_ENGINES as readonly string[]).includes(searchEngine)) {
        errorResp = { status: 400, body: { code: 'invalid_search_engine' } }
        return
      }

      const inlineText = String(form.get('csvText') ?? form.get('importText') ?? '')
      const combinedRaw = uploadedImportText.trim().length > 0 ? uploadedImportText : inlineText
      const parsedPayload = parseSearchImportPayload(combinedRaw)
      if (!parsedPayload.ok) {
        errorResp = {
          status: 400,
          body: {
            code: parsedPayload.code,
            ...(parsedPayload.lineNumber !== undefined ? { lineNumber: parsedPayload.lineNumber } : {}),
          },
        }
        return
      }

      // Applies to rows that carry no reason of their own.
      const defaultStatus = String(form.get('defaultIndexingStatus') ?? '').trim()
      if (parsedPayload.needsStatus && !defaultStatus) {
        errorResp = { status: 400, body: { code: 'missing_indexing_status' } }
        return
      }

      // Applies to query rows that carry no page of their own.
      const defaultPagePath = String(form.get('defaultPagePath') ?? '').trim()
      const catalog = await queryTenantG5RouteCatalog(tx, session.tenantId)
      const validatedRows: {
        readonly queryText: string
        readonly normalizedPath: string
        readonly boundPageId: string | null
        readonly impressions: number
        readonly clicks: number
        readonly avgPositionTenths: number | null
        readonly indexingStatus: IndexingStatus
        readonly hint: string
      }[] = []

      for (const rec of parsedPayload.rows) {
        const indexingStatus = normalizeG5IndexingStatusInput(rec.rawIndexingStatus || defaultStatus)
        if (!indexingStatus) {
          errorResp = {
            status: 400,
            body: { code: 'invalid_indexing_status', lineNumber: rec.lineNumber, allowed: ALLOWED_INDEXING_STATUSES },
          }
          return
        }

        const rawPage = rec.rawPage || (rec.urlOnlyIndexingRow ? '' : defaultPagePath)
        if (!rawPage && !rec.urlOnlyIndexingRow) {
          errorResp = { status: 400, body: { code: 'missing_query_page', lineNumber: rec.lineNumber } }
          return
        }
        const normalizedPath = normalizeG5PagePathInput(rawPage)
        const queryText = rec.rawQuery.trim()
        if (queryText.length < 2 || queryText.length > 240 || !normalizedPath) {
          errorResp = { status: 400, body: { code: 'invalid_search_query_input', lineNumber: rec.lineNumber } }
          return
        }

        if (rec.rawImpressions === '' || rec.rawClicks === '') {
          errorResp = { status: 400, body: { code: 'missing_impressions_or_clicks', lineNumber: rec.lineNumber } }
          return
        }
        const impressions = parseCleanCount(rec.rawImpressions)
        const clicks = parseCleanCount(rec.rawClicks)
        if (!Number.isInteger(impressions) || impressions < 0 || !Number.isInteger(clicks) || clicks < 0 || clicks > impressions) {
          errorResp = { status: 400, body: { code: 'invalid_impressions_or_clicks', lineNumber: rec.lineNumber } }
          return
        }

        let avgPositionTenths: number | null = null
        const rawPos = rec.rawPosition.trim()
        if (rawPos !== '' && rawPos.toLowerCase() !== 'unknown' && rawPos !== '-' && rawPos !== '0') {
          const parsedPos = Number(rawPos.replace(/,/g, ''))
          if (!Number.isFinite(parsedPos) || parsedPos < 1 || parsedPos > 1000) {
            errorResp = { status: 400, body: { code: 'invalid_avg_position', lineNumber: rec.lineNumber } }
            return
          }
          avgPositionTenths = Math.round(parsedPos * 10)
        }

        const matched = matchG5TargetRoute(catalog, normalizedPath, indexingStatus)
        if (!matched) {
          errorResp = {
            status: 422,
            body: { code: 'unverified_page_path', pagePath: rawPage, lineNumber: rec.lineNumber },
          }
          return
        }

        validatedRows.push({
          queryText,
          normalizedPath,
          boundPageId: matched.boundPageId,
          impressions,
          clicks,
          avgPositionTenths,
          indexingStatus,
          hint: formatLocalizedG5Advice(
            {
              pagePath: normalizedPath,
              boundPageRoute: matched.route,
              boundPageType: matched.pageType,
              indexingStatus,
              impressions,
              clicks,
              avgPositionTenths,
            },
            true,
          ),
        })
      }

      await dropSupersededSearchRows(tx, session.tenantId, searchEngine, validatedRows)
      for (const item of validatedRows) {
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

      const issuedValue = newApiKey(String(form.get('formToken') ?? ''), session)
      const keyPrefix = issuedValue.slice(0, 14)
      const hash = createHash('sha256').update(issuedValue, 'utf8').digest('hex')
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO tenant_open_api_key (tenant_id, key_label, key_prefix, key_sha256, scopes)
         VALUES ($1::uuid, $2, $3, $4, $5::text[])
         ON CONFLICT (key_sha256) DO NOTHING
         RETURNING id::text AS id`,
        [session.tenantId, keyLabel, keyPrefix, hash, scopes],
      )
      let keyId = inserted.rows[0]?.id
      if (!keyId) {
        // The same form again: a double click gets the same receipt, anything later gets nothing back.
        const repeat = await tx.query<{ id: string }>(
          `SELECT id::text AS id FROM tenant_open_api_key
            WHERE tenant_id = $1::uuid AND key_sha256 = $2 AND revoked_at IS NULL AND created_at > now() - make_interval(secs => $3::int)`,
          [session.tenantId, hash, API_KEY_REPEAT_WINDOW_SEC],
        )
        keyId = repeat.rows[0]?.id
        if (!keyId) {
          errorResp = { status: 409, body: { code: 'api_key_form_already_used' } }
          return
        }
      }
      // a repeat of the same form created nothing, so it adds no audit entry
      if (inserted.rows[0]) await auditOpenApiKey(tx, session, 'open_api_key.created', keyId, { label: keyLabel, scopes })
      apiKeyIssued = { label: keyLabel, apiKey: issuedValue }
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
      const revoked = await tx.query<{ key_label: string }>(
        'UPDATE tenant_open_api_key SET revoked_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid AND revoked_at IS NULL RETURNING key_label',
        [session.tenantId, keyId],
      )
      if (revoked.rows[0]) {
        await auditOpenApiKey(tx, session, 'open_api_key.revoked', keyId, { label: revoked.rows[0].key_label })
      } else {
        // Revoking a revoked key again changes nothing and is not recorded
        const known = await tx.query('SELECT 1 FROM tenant_open_api_key WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, keyId])
        if (known.rows.length === 0) {
          errorResp = { status: 404, body: { code: 'api_key_not_found' } }
          return
        }
      }
    } else if (action === 'create_webhook') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const targetUrl = String(form.get('targetUrl') ?? '').trim()
      if (!isSyntacticallySafePublicHttpsWebhookUrl(targetUrl) || targetUrl.length > 1024) {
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

      const sigRef = ['tphook', randomBytes(16).toString('hex')].join('_')
      const sealed = sealWebhookSecret(sigRef, session.tenantId)
      if (!sealed) {
        errorResp = { status: 503, body: { code: 'webhook_secret_key_unavailable' } }
        return
      }
      const insertedHook = await tx.query<{ id: string }>(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref, delivery_verified)
         VALUES ($1::uuid, $2, $3::text[], $4, false)
         RETURNING id::text AS id`,
        [session.tenantId, targetUrl, subscribedEvents, sealed],
      )
      const webhookId = insertedHook.rows[0]?.id ?? ''

      pendingWebhookReceiptCookie = encodeOneTimeWebhookReceiptCookie({
        tenantId: session.tenantId,
        userId: session.userId,
        webhookId,
        targetUrl,
        issuedCredential: sigRef,
      })
      createdWebhookJson = {
        issued: true,
        webhookId,
        targetUrl,
        subscribedEvents,
        signingSecretOnce: sigRef,
      }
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
    } else if (action === 'rotate_webhook_secret' || action === 'delete_webhook') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const webhookId = String(form.get('webhookId') ?? '').trim()
      if (!UUID_RE.test(webhookId)) {
        errorResp = { status: 400, body: { code: 'invalid_webhook_id' } }
        return
      }
      const sigRef = ['tphook', randomBytes(16).toString('hex')].join('_')
      // Deleting needs no key; a replacement secret cannot be stored without one, and the old one then stays
      const sealed = action === 'rotate_webhook_secret' ? sealWebhookSecret(sigRef, session.tenantId) : null
      if (action === 'rotate_webhook_secret' && !sealed) {
        errorResp = { status: 503, body: { code: 'webhook_secret_key_unavailable' } }
        return
      }
      const changed = await tx.query<{ target_url: string; subscribed_events: string[] }>(
        action === 'delete_webhook'
          ? 'DELETE FROM tenant_webhook_endpoint WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING target_url, subscribed_events'
          : 'UPDATE tenant_webhook_endpoint SET signing_secret_ref = $3 WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING target_url, subscribed_events',
        action === 'delete_webhook' ? [session.tenantId, webhookId] : [session.tenantId, webhookId, sealed],
      )
      const hook = changed.rows[0]
      if (!hook) {
        errorResp = { status: 404, body: { code: 'webhook_not_found' } }
        return
      }
      // Host only: a path or query of the merchant's endpoint may carry a token of theirs
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, $3, 'tenant_webhook_endpoint', $4::uuid, $5::jsonb)`,
        [
          session.tenantId,
          session.userId,
          action === 'delete_webhook' ? 'webhook.deleted' : 'webhook.secret_rotated',
          webhookId,
          JSON.stringify({ host: new URL(hook.target_url).host }),
        ],
      )
      if (action === 'rotate_webhook_secret') {
        pendingWebhookReceiptCookie = encodeOneTimeWebhookReceiptCookie({
          tenantId: session.tenantId,
          userId: session.userId,
          webhookId,
          targetUrl: hook.target_url,
          issuedCredential: sigRef,
        })
        createdWebhookJson = {
          issued: true,
          webhookId,
          targetUrl: hook.target_url,
          subscribedEvents: hook.subscribed_events,
          signingSecretOnce: sigRef,
        }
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

      const secret = openWebhookSecret(hook.signing_secret_ref, session.tenantId)
      if (secret === null) {
        errorResp = { status: 503, body: { code: 'webhook_secret_key_unavailable' } }
        return
      }
      const timestampSec = Math.floor(Date.now() / 1000)
      const { payload, serialized } = buildCanonicalDryRunEnvelope({
        event: eventType,
        dryRun: true,
        tenantId: session.tenantId,
        timestamp: timestampSec,
        webhookId: hook.id,
      })
      const hmac = createHmac('sha256', secret).update(`${timestampSec}.${serialized}`, 'utf8').digest('hex')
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
    } else if (action === 'enqueue_webhook_event' || action === 'test_webhook') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const rawWebhookId = String(form.get('webhookId') ?? '').trim()
      const rawEventType = String(form.get('eventType') ?? '').trim()
      const eventSummary = String(form.get('eventSummary') ?? '').trim()

      if (rawWebhookId !== '') {
        if (!UUID_RE.test(rawWebhookId)) {
          errorResp = { status: 400, body: { code: 'invalid_webhook_id' } }
          return
        }
        const singleRes = await tx.query<{
          id: string
          active: boolean
          subscribed_events: string[]
        }>('SELECT id::text AS id, active, subscribed_events FROM tenant_webhook_endpoint WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          rawWebhookId,
        ])
        const hook = singleRes.rows[0]
        if (!hook) {
          errorResp = { status: 404, body: { code: 'webhook_not_found' } }
          return
        }
        if (!hook.active) {
          errorResp = { status: 409, body: { code: 'webhook_inactive' } }
          return
        }
        const chosenEvent = rawEventType || hook.subscribed_events[0] || 'inquiry.created'
        if (!(ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(chosenEvent)) {
          errorResp = { status: 400, body: { code: 'invalid_webhook_event_type', allowed: ALLOWED_WEBHOOK_EVENTS } }
          return
        }
        if (!hook.subscribed_events.includes(chosenEvent)) {
          errorResp = { status: 409, body: { code: 'event_not_subscribed_by_webhook', subscribedEvents: hook.subscribed_events } }
          return
        }
        pendingLiveWebhookDispatch = {
          eventType: chosenEvent as WebhookEventType,
          webhookId: hook.id,
          summary: eventSummary || `Manual HTTPS webhook delivery test (${chosenEvent})`,
        }
      } else {
        if (!(ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(rawEventType)) {
          errorResp = { status: 400, body: { code: 'invalid_webhook_event_type', allowed: ALLOWED_WEBHOOK_EVENTS } }
          return
        }
        const matchingRes = await tx.query<{ id: string }>(
          `SELECT id::text AS id
             FROM tenant_webhook_endpoint
            WHERE tenant_id = $1::uuid
              AND active = true
              AND $2 = ANY (subscribed_events)
            LIMIT 1`,
          [session.tenantId, rawEventType],
        )
        if (matchingRes.rows.length === 0) {
          errorResp = { status: 409, body: { code: 'no_active_subscribed_webhooks', eventType: rawEventType } }
          return
        }
        pendingLiveWebhookDispatch = {
          eventType: rawEventType as WebhookEventType,
          summary: eventSummary || `Signed ${rawEventType} HTTPS webhook dispatch`,
        }
      }
    } else if (action === 'retry_webhook_delivery') {
      if (member.role !== 'OWNER' && member.role !== 'ADMIN') {
        errorResp = { status: 403, body: { code: 'forbidden_webhook_role' } }
        return
      }
      const deliveryId = String(form.get('deliveryId') ?? '').trim()
      if (!UUID_RE.test(deliveryId)) {
        errorResp = { status: 400, body: { code: 'invalid_delivery_id' } }
        return
      }
      const found = await tx.query<{
        webhook_id: string
        event_type: WebhookEventType
        data: Record<string, unknown> | null
        envelope_id: string | null
        active: boolean
        subscribed_events: string[]
      }>(
        `SELECT d.webhook_id::text AS webhook_id, d.event_type, d.payload -> 'data' AS data, d.payload ->> 'deliveryId' AS envelope_id, w.active, w.subscribed_events
           FROM tenant_webhook_delivery d
           JOIN tenant_webhook_endpoint w ON w.tenant_id = d.tenant_id AND w.id = d.webhook_id
          WHERE d.tenant_id = $1::uuid AND d.id = $2::uuid AND d.delivery_status = 'FAILED'`,
        [session.tenantId, deliveryId],
      )
      const failed = found.rows[0]
      if (!failed?.data) {
        errorResp = { status: 404, body: { code: 'webhook_delivery_not_found' } }
        return
      }
      if (!failed.active) {
        errorResp = { status: 409, body: { code: 'webhook_inactive' } }
        return
      }
      if (!failed.subscribed_events.includes(failed.event_type)) {
        errorResp = { status: 409, body: { code: 'event_not_subscribed_by_webhook' } }
        return
      }
      // sent again by hand: the automatic retries of this one stop, and the receiver sees the same delivery id
      await tx.query('UPDATE tenant_webhook_delivery SET next_attempt_at = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, deliveryId])
      pendingLiveWebhookDispatch = {
        eventType: failed.event_type,
        webhookId: failed.webhook_id,
        summary: '',
        data: failed.data,
        redeliveryOf: failed.envelope_id ?? deliveryId,
      }
    } else {
      errorResp = { status: 400, body: { code: 'unknown_growth_action' } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
    if (isBrowserHtmlForm) {
      const redirectUrl = new URL(safeReturn, url.origin)
      redirectUrl.searchParams.set('error', String(err.body.code ?? 'invalid_input'))
      if (typeof err.body.lineNumber === 'number') redirectUrl.searchParams.set('line', String(err.body.lineNumber))
      return NextResponse.redirect(redirectUrl, 303)
    }
    return NextResponse.json(err.body, { status: err.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (pendingLiveWebhookDispatch) {
    const dispatchSpec: {
      readonly eventType: WebhookEventType
      readonly webhookId?: string
      readonly summary: string
      readonly data?: Record<string, unknown>
      readonly redeliveryOf?: string
    } = pendingLiveWebhookDispatch
    const outcomes = await dispatchMemberWebhookEvent({
      db,
      session,
      eventType: dispatchSpec.eventType,
      webhookId: dispatchSpec.webhookId,
      redeliveryOf: dispatchSpec.redeliveryOf,
      payload: dispatchSpec.data ?? {
        summary: dispatchSpec.summary,
        triggeredBy: session.userId,
      },
    })
    if (wantsJson) {
      return NextResponse.json(
        {
          ok: true,
          dispatched: outcomes.length,
          outcomes,
        },
        { status: 200, headers: { 'Cache-Control': 'private, no-store' } },
      )
    }
  }

  if (createdWebhookJson && wantsJson) {
    return NextResponse.json(createdWebhookJson, {
      status: 201,
      headers: { 'Cache-Control': 'private, no-store' },
    })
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
    if (accept.includes('text/html') && !wantsJson) {
      const issued = apiKeyIssued as { readonly label: string; readonly apiKey: string } | null
      if (issued) {
        const redirect = NextResponse.redirect(new URL('/api/r3r4/growth?receipt=api_key', url.origin), 303)
        redirect.headers.set('Cache-Control', 'private, no-store')
        redirect.cookies.set(ONCE_RECEIPT_COOKIE, sealApiKeyReceipt({ tenantId: session.tenantId, userId: session.userId, ...issued }), {
          ...receiptCookieOptions(url),
          maxAge: ONCE_RECEIPT_TTL_SEC,
        })
        return redirect
      }
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</title></head><body style="font-family:system-ui,sans-serif;max-width:680px;margin:40px auto;padding:24px;line-height:1.5"><h1>${escapeHtml(receipt.htmlTitle ?? 'Receipt')}</h1><p><strong>${escapeHtml(receipt.htmlSecretLabel ?? '')}</strong></p><pre style="background:#f4f4f5;padding:16px;border-radius:8px;overflow-x:auto;font-size:14px">${escapeHtml(receipt.htmlSecretValue ?? '')}</pre><p>${escapeHtml(receipt.htmlNote ?? '此一次性明文回执不会存入数据库（库内仅保存 SHA-256 摘要）。请立即复制保存。')}</p>${receipt.htmlNote ? '' : '<p lang="en">This key is shown only once; we keep just its SHA-256 hash. Copy it now.</p>'}<p><a href="${escapeHtml(safeReturn)}">返回数据与开放接口工作台 / Back to data &amp; API →</a></p></body></html>`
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

  const redirectRes = NextResponse.redirect(new URL(safeReturn, url.origin), 303)
  if (pendingWebhookReceiptCookie) {
    redirectRes.cookies.set(ONE_TIME_WEBHOOK_RECEIPT_COOKIE, pendingWebhookReceiptCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: url.protocol === 'https:',
      path: '/settings/data-api',
      maxAge: 90,
    })
  }
  return redirectRes
}
