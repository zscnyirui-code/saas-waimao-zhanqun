// 同域 /_api/* 买家侧 REST 接口（健康检查、询盘提交、页脚举报、DSAR、邮件订阅、水单凭证、无 Cookie 统计、AI 客服对话、报价只读查看、形式发票验真）。

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { AppError, countryCodeFromText, isSiteLocale } from '@platform/core'
import type { InquirySubmissionInput } from '@platform/crm-inquiries'
import { STOREFRONT_CHAT_REPLIES } from '@platform/crm-inquiries/storefront-chat'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { renderBuyerReportFormHtml, renderBuyerReportThanksHtml } from '@platform/renderer/buyer-report-entry'
import { acceptFooterReportInDb } from '../../../packages/db-repositories/src/footer-report-intake.ts'
import { acceptPublicInquiryInDb, type PublicInquirySubmission } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import {
  acceptPublicQuoteInDb,
  listPublicQuoteMessagesInDb,
  postPublicQuoteMessageInDb,
  recordPublicQuoteViewInDb,
} from '../../../packages/db-repositories/src/public-quote-respond.ts'
import {
  dispatchTenantWebhooksForEvent,
  extractUtmFromSearchParams,
  recordPublicStorefrontPageviewInDb,
} from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'
import { FIRST_PARTY_PAGEVIEW_BEACON_PATH, type FirstPartyPageviewBeaconConfig, handleFirstPartyPageviewBeacon } from './buyer-pageview-beacon.ts'
import { sendDsarAck } from './dsar-ack.ts'
import { buildSafeResponseHeaders, jsonResponse, normalizeHostname, parseJsonObjectBody, readBoundedBytes } from './http.ts'
import { readInquiryWithFiles, screenInquiryFiles } from './inquiry-attachments.ts'
import { sendInquiryReceipt } from './inquiry-receipt.ts'
import type { ResolvedPublishedSiteTarget, StorefrontPgEdgeConfig } from './types.ts'
import { handleWireSlipUpload, WIRE_SLIP_FILE_PATH } from './wire-slip-upload.ts'

const CHAT_LEAD_TOKEN_TTL_MS = 30 * 60 * 1000
const runtimeHmacKeys = new WeakMap<PlatformBackendRuntime, Buffer>()

function getRuntimeHmacKey(runtime: PlatformBackendRuntime): Buffer {
  let key = runtimeHmacKeys.get(runtime)
  if (!key) {
    key = randomBytes(32)
    runtimeHmacKeys.set(runtime, key)
  }
  return key
}

function verifySameOriginRequest(request: Request, url: URL, expectedHostname: string): boolean {
  const normExpected = normalizeHostname(expectedHostname)
  if (!normExpected) return false

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false
  }

  const originRaw = request.headers.get('origin')?.trim()
  if (originRaw) {
    try {
      const parsed = new URL(originRaw)
      if (normalizeHostname(parsed.hostname) !== normExpected || parsed.protocol !== url.protocol) {
        return false
      }
    } catch {
      return false
    }
  }

  const refererRaw = request.headers.get('referer')?.trim()
  if (refererRaw) {
    try {
      const parsed = new URL(refererRaw)
      if (normalizeHostname(parsed.hostname) !== normExpected || parsed.protocol !== url.protocol) {
        return false
      }
    } catch {
      return false
    }
  }

  return true
}

function issueChatLeadHandoffToken(
  runtime: PlatformBackendRuntime,
  params: { readonly tenantId: string; readonly hostname: string; readonly sessionId: string; readonly nowMs: number },
): string {
  const encodedPayload = Buffer.from(
    JSON.stringify({
      t: params.tenantId,
      h: normalizeHostname(params.hostname),
      s: params.sessionId,
      e: params.nowMs + CHAT_LEAD_TOKEN_TTL_MS,
    }),
    'utf8',
  ).toString('base64url')
  const sig = createHmac('sha256', getRuntimeHmacKey(runtime)).update(encodedPayload).digest('base64url')
  return `${encodedPayload}.${sig}`
}

function verifyChatLeadHandoffToken(
  runtime: PlatformBackendRuntime,
  rawToken: string,
  expected: { readonly tenantId: string; readonly hostname: string; readonly sessionId: string; readonly nowMs: number },
): boolean {
  const dotIdx = rawToken.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== rawToken.lastIndexOf('.')) return false
  const encodedPayload = rawToken.slice(0, dotIdx)
  const providedSig = rawToken.slice(dotIdx + 1)
  if (!encodedPayload || !providedSig) return false

  const expectedSig = createHmac('sha256', getRuntimeHmacKey(runtime)).update(encodedPayload).digest('base64url')
  const a = Buffer.from(expectedSig, 'utf8')
  const b = Buffer.from(providedSig, 'utf8')
  if (a.byteLength !== b.byteLength || !timingSafeEqual(a, b)) return false

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      t?: unknown
      h?: unknown
      s?: unknown
      e?: unknown
    }
    return (
      parsed.t === expected.tenantId &&
      parsed.h === normalizeHostname(expected.hostname) &&
      parsed.s === expected.sessionId &&
      typeof parsed.e === 'number' &&
      Number.isFinite(parsed.e) &&
      expected.nowMs <= parsed.e
    )
  } catch {
    return false
  }
}

const VALID_ENTRY_KINDS = new Set<InquirySubmissionInput['entryKind']>([
  'CONTACT_FORM',
  'QUOTE_FORM',
  'STICKY_BAR',
  'PRODUCT_BUTTON',
  'INQUIRY_CART',
  'AI_CHAT_HANDOFF',
])

const MAX_FORM_FIELDS = 32
const MAX_FORM_SCALAR_CHARS = 512
const MAX_FORM_MESSAGE_CHARS = 10_000
const MAX_FORM_TOKEN_CHARS = 4096
const MAX_EXTRA_FIELDS = 16
// The languages the storefront's forms are offered in, for a country typed as a name
const BUYER_COUNTRY_LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'ar', 'es', 'fr', 'de', 'pt']
const EXPLICIT_CONSENT_VALUES = new Set(['on', 'true', '1'])
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const POSITIVE_NUMBER_RE = /^\d+(?:\.\d+)?$/
const CUSTOM_FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters except tab/newline where multiline is allowed
const DISALLOWED_MULTILINE_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject all ASCII control characters on single-line fields
const DISALLOWED_SINGLELINE_CTRL_RE = /[\u0000-\u001F\u007F]/u
const VALID_DSAR_REQUEST_TYPES = new Set(['ACCESS', 'RECTIFICATION', 'ERASURE', 'PORTABILITY'])
const ISO2_COUNTRY_RE = /^[A-Z]{2}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CURRENCY_RE = /^[A-Z]{3}$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ALLOWED_SLIP_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
const MAX_SLIP_SIZE_BYTES = 10_485_760

const KNOWN_UTM_OBJECT_KEYS = new Set([
  'source',
  'medium',
  'campaign',
  'term',
  'content',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
])

// Built-in form & JSON inquiry fields (untrusted routing/verification flags tenantId/siteId/targetUrl/turnstileVerified/syntheticProbe
// are never trusted from client payloads and remain resolved strictly by server host/Turnstile checks).
const KNOWN_FORM_INQUIRY_KEYS = new Set([
  'name',
  'email',
  'message',
  'consent',
  'company',
  'phone',
  'country',
  'quantity',
  'subject',
  'address',
  'shippingAddress',
  'slot',
  'callTime',
  'preferredCallTime',
  'attachment',
  'cf-turnstile-response',
  'turnstileToken',
  'honeypot',
  'honeypotValue',
  'landingPath',
  'locale',
  'idempotencyKey',
  'utmSource',
  'utm_source',
  'utmMedium',
  'utm_medium',
  'utmCampaign',
  'utm_campaign',
  'utmTerm',
  'utm_term',
  'utmContent',
  'utm_content',
  'tenantId',
  'siteId',
  'targetUrl',
  'turnstileVerified',
  'syntheticProbe',
])

const KNOWN_JSON_INQUIRY_KEYS = new Set([
  'idempotencyKey',
  'entryKind',
  'buyerName',
  'name',
  'buyerEmail',
  'email',
  'buyerPhone',
  'phone',
  'companyName',
  'buyerCompany',
  'company',
  'buyerCountry',
  'country',
  'message',
  'subject',
  'address',
  'shippingAddress',
  'slot',
  'callTime',
  'preferredCallTime',
  'extraFields',
  'productIds',
  'requestedQuantity',
  'quantity',
  'consent',
  'cf-turnstile-response',
  'turnstileToken',
  'honeypot',
  'honeypotValue',
  'hasValidMxRecord',
  'landingPath',
  'locale',
  'utm',
  'utmSource',
  'utm_source',
  'utmMedium',
  'utm_medium',
  'utmCampaign',
  'utm_campaign',
  'utmTerm',
  'utm_term',
  'utmContent',
  'utm_content',
  'sourceSocialPostId',
  'leadHandoffToken',
  'sessionId',
  'tenantId',
  'siteId',
  'targetUrl',
  'turnstileVerified',
  'syntheticProbe',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateNonEmptyPersistableField(raw: unknown, fieldName: string, maxLen: number, allowNewlines: boolean): string {
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', `${fieldName} must be a string`)
  }
  const ctrlRe = allowNewlines ? DISALLOWED_MULTILINE_CTRL_RE : DISALLOWED_SINGLELINE_CTRL_RE
  if (ctrlRe.test(raw)) {
    throw new AppError('invalid_input', `${fieldName} contains disallowed control characters`)
  }
  const normalized = allowNewlines ? raw.replace(/\r\n?/g, '\n') : raw
  const trimmed = normalized.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new AppError('invalid_input', `${fieldName} must be 1..${maxLen} characters`)
  }
  return trimmed
}

function parseExplicitExtraFieldsObject(raw: unknown): readonly string[] {
  if (raw === undefined) return []
  if (!isPlainRecord(raw)) {
    throw new AppError('invalid_input', 'extraFields must be a JSON object')
  }
  const entries = Object.entries(raw)
  if (entries.length > MAX_EXTRA_FIELDS) {
    throw new AppError('invalid_input', `extraFields supports at most ${MAX_EXTRA_FIELDS} fields`)
  }
  const lines: string[] = []
  for (const [key, value] of entries) {
    if (!CUSTOM_FIELD_KEY_RE.test(key)) {
      throw new AppError('invalid_input', `Invalid extraFields key: ${key}`)
    }
    const cleanVal = validateNonEmptyPersistableField(value, `extraFields.${key}`, MAX_FORM_SCALAR_CHARS, false)
    lines.push(`${key}: ${cleanVal}`)
  }
  return lines
}

async function readPublishedFormFieldNames(
  runtime: PlatformBackendRuntime,
  hostname: string,
  candidatePaths: readonly (string | undefined)[],
): Promise<ReadonlySet<string>> {
  const names = new Set<string>()
  const pointer = await runtime.adapters.edgeKv.resolveHost(normalizeHostname(hostname))
  if (!pointer?.storagePrefix) return names
  const prefix = pointer.storagePrefix.replace(/\/+$/, '')
  const dirs = new Set<string>(['/', '/contact/'])
  for (const rawPath of candidatePaths) {
    if (!rawPath) continue
    const safe = normalizeSafeLandingPathname(rawPath)
    if (!safe) continue
    const dir = safe === '/' ? '/' : `${safe.replace(/\/+$/, '')}/`
    if (/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(dir)) dirs.add(dir)
  }
  for (const dir of dirs) {
    const obj = await runtime.adapters.storage.getObject({
      tenantId: pointer.tenantId,
      path: `${prefix}${dir === '/' ? '/index.html' : `${dir}index.html`}`,
    })
    if (!obj) continue
    const html = Buffer.from(obj.body).toString('utf8')
    const tagRe = /<(?:input|textarea|select)\b[^>]*\bname="([a-zA-Z][a-zA-Z0-9_-]{0,63})"/gi
    for (let match = tagRe.exec(html); match !== null; match = tagRe.exec(html)) {
      const fieldName = match[1]
      if (fieldName) names.add(fieldName)
    }
  }
  return names
}

function readPgErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as { code?: unknown }).code
  if (typeof code === 'string') return code
  const cause = (err as { cause?: unknown }).cause
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code
    if (typeof causeCode === 'string') return causeCode
  }
  return undefined
}

function parsePositiveInt(raw: unknown, field: string, max?: number): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
  if (!Number.isSafeInteger(num) || num <= 0 || (max !== undefined && num > max)) {
    throw new AppError('validation_failed', `${field} must be a positive integer`)
  }
  return num
}

function extractMediaType(contentType: string | null): string {
  if (!contentType) return ''
  return contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function decodeFormComponent(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '))
  } catch {
    throw new AppError('invalid_input', 'Malformed URL-encoded form field')
  }
}

function enforceFormFieldLength(key: string, value: string): void {
  const limit =
    key === 'message' ? MAX_FORM_MESSAGE_CHARS : key === 'cf-turnstile-response' || key === 'turnstileToken' ? MAX_FORM_TOKEN_CHARS : MAX_FORM_SCALAR_CHARS
  if (value.length > limit) {
    throw new AppError('invalid_input', `Form field ${key} exceeds maximum length`)
  }
}

async function parseFormFields(
  request: Request,
  mediaType: 'application/x-www-form-urlencoded' | 'multipart/form-data',
  maxBytes: number,
): Promise<ReadonlyMap<string, string>> {
  const bytes = await readBoundedBytes(request, maxBytes)
  if (bytes.byteLength === 0) {
    throw new AppError('invalid_input', 'Request body must not be empty')
  }

  const fields = new Map<string, string>()

  if (mediaType === 'application/x-www-form-urlencoded') {
    const rawText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!rawText.trim()) {
      throw new AppError('invalid_input', 'Request body must not be empty')
    }
    const pairs = rawText.split('&')
    if (pairs.length > MAX_FORM_FIELDS) {
      throw new AppError('invalid_input', 'Too many form fields')
    }
    for (const pair of pairs) {
      if (pair.length === 0) continue
      const eqIdx = pair.indexOf('=')
      const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair
      const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : ''
      const key = decodeFormComponent(rawKey)
      const val = decodeFormComponent(rawVal)
      if (!key) {
        throw new AppError('invalid_input', 'Empty form field name is not allowed')
      }
      if (fields.has(key)) {
        throw new AppError('invalid_input', `Duplicate form field: ${key}`)
      }
      enforceFormFieldLength(key, val)
      fields.set(key, val)
    }
    return fields
  }

  const contentType = request.headers.get('content-type') ?? ''
  let formData: FormData
  try {
    formData = await new Request('https://local.invalid/', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: bytes,
    }).formData()
  } catch {
    throw new AppError('invalid_input', 'Malformed multipart/form-data body')
  }

  let count = 0
  for (const [key, value] of formData.entries()) {
    count += 1
    if (count > MAX_FORM_FIELDS) {
      throw new AppError('invalid_input', 'Too many form fields')
    }
    if (!key) {
      throw new AppError('invalid_input', 'Empty form field name is not allowed')
    }
    if (fields.has(key)) {
      throw new AppError('invalid_input', `Duplicate form field: ${key}`)
    }
    if (typeof value !== 'string') {
      const hasFileContent = value.size > 0 || (typeof value.name === 'string' && value.name.length > 0)
      if (hasFileContent || key !== 'attachment') {
        throw new AppError('invalid_input', 'File attachments are not supported on plain contact forms')
      }
      continue
    }
    enforceFormFieldLength(key, value)
    fields.set(key, value)
  }

  return fields
}

function optionalFormString(fields: ReadonlyMap<string, string>, key: string): string | undefined {
  const raw = fields.get(key)
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function requireFormString(fields: ReadonlyMap<string, string>, key: string): string {
  const val = optionalFormString(fields, key)
  if (!val) {
    throw new AppError('validation_failed', `${key} must be a non-empty string`)
  }
  return val
}

function requireStringField(body: Record<string, unknown>, field: string): string {
  const value = body[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return value.trim()
}

function optionalStringField(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new AppError('invalid_input', `${field} must be a string`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const PG_INQUIRY_IP_RATE_WINDOW_MS = 10 * 60 * 1000
const PG_INQUIRY_IP_RATE_MAX_SUBMISSIONS = 5
const PG_INQUIRY_RATE_MAX_BUCKETS = 4096

interface PgInquiryRateBucket {
  timestamps: number[]
  seenIdempotencyKeys: Map<string, number>
}

const runtimePgInquiryRateBuckets = new WeakMap<PlatformBackendRuntime, Map<string, PgInquiryRateBucket>>()

function normalizeRateLimitIpLiteral(raw: string | null | undefined): string | null {
  if (!raw) return null
  let candidate = raw.trim()
  if (!candidate) return null
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1).trim()
  }
  if (/^::ffff:/i.test(candidate)) {
    const mappedV4 = candidate.slice(7)
    if (isIP(mappedV4) === 4) {
      return mappedV4
    }
  }
  const kind = isIP(candidate)
  if (kind === 4) return candidate
  if (kind === 6) return candidate.toLowerCase()
  return null
}

function extractClientIpForRateLimit(request: Request): string {
  // Trust only authoritative cf-connecting-ip (stamped by Cloudflare Workers runtime or by toLiveFetchRequest / toFetchRequest
  // after stripping client headers). Never fall back to client-forgeable X-Forwarded-For / X-Real-IP / Forwarded headers.
  const cfIp = normalizeRateLimitIpLiteral(request.headers.get('cf-connecting-ip'))
  return cfIp ?? '0.0.0.0'
}

function rateLimitedInquiryResponse(retryAfterSec: number): Response {
  const safeSeconds = Math.max(1, Math.ceil(retryAfterSec))
  const headers = buildSafeResponseHeaders(
    { 'retry-after': String(safeSeconds) },
    {
      contentType: 'application/json; charset=utf-8',
      noindex: true,
      cacheControl: 'no-store',
    },
  )
  return new Response(
    JSON.stringify({
      code: 'rate_limited',
      message: 'Too many inquiry submissions; please retry later',
      retryAfterSeconds: safeSeconds,
    }),
    { status: 429, headers },
  )
}

function pgInquiryBucketKey(runtime: PlatformBackendRuntime, tenantId: string, request: Request): string {
  const clientIp = extractClientIpForRateLimit(request)
  return createHmac('sha256', getRuntimeHmacKey(runtime)).update(`waimao:pg-inquiry-rl:v1:${tenantId.toLowerCase()}:${clientIp}`, 'utf8').digest('hex')
}

function checkPgPublicInquiryRateLimit(
  runtime: PlatformBackendRuntime,
  tenantId: string,
  request: Request,
  idempotencyKey: string,
  nowMs: number,
): Response | null {
  let buckets = runtimePgInquiryRateBuckets.get(runtime)
  if (!buckets) {
    buckets = new Map<string, PgInquiryRateBucket>()
    runtimePgInquiryRateBuckets.set(runtime, buckets)
  }

  const bucketKey = pgInquiryBucketKey(runtime, tenantId, request)

  const cutoff = nowMs - PG_INQUIRY_IP_RATE_WINDOW_MS
  if (buckets.size >= PG_INQUIRY_RATE_MAX_BUCKETS && !buckets.has(bucketKey)) {
    for (const [k, b] of buckets.entries()) {
      b.timestamps = b.timestamps.filter((ts) => ts > cutoff)
      if (b.timestamps.length === 0) {
        buckets.delete(k)
      }
    }
    if (buckets.size >= PG_INQUIRY_RATE_MAX_BUCKETS) {
      const oldestKey = buckets.keys().next().value
      if (oldestKey !== undefined) buckets.delete(oldestKey)
    }
  }

  let bucket = buckets.get(bucketKey)
  if (!bucket) {
    bucket = { timestamps: [], seenIdempotencyKeys: new Map<string, number>() }
    buckets.set(bucketKey, bucket)
  }

  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff)
  for (const [k, ts] of bucket.seenIdempotencyKeys.entries()) {
    if (ts <= cutoff) {
      bucket.seenIdempotencyKeys.delete(k)
    }
  }

  // D1-06: an idempotent replay of an already-admitted submission within the window does not consume a new slot
  if (bucket.seenIdempotencyKeys.has(idempotencyKey)) {
    return null
  }

  if (bucket.timestamps.length >= PG_INQUIRY_IP_RATE_MAX_SUBMISSIONS) {
    const oldestTs = bucket.timestamps[0] ?? nowMs
    const retryAfterSec = Math.max(1, Math.ceil((oldestTs + PG_INQUIRY_IP_RATE_WINDOW_MS - nowMs) / 1000))
    return rateLimitedInquiryResponse(retryAfterSec)
  }

  bucket.timestamps.push(nowMs)
  bucket.seenIdempotencyKeys.set(idempotencyKey, nowMs)
  return null
}

/**
 * The per-address inquiry limit, looked up before a large upload is read: no slot is taken here, the submission takes it.
 * `request` needs only the Host and client address headers.
 */
export async function inquiryUploadRateLimit(
  runtime: PlatformBackendRuntime,
  pgEdge: StorefrontPgEdgeConfig,
  request: Request,
  nowMs: number,
): Promise<Response | null> {
  const site = await resolvePublishedSiteByHost(runtime, normalizeHostname(request.headers.get('host')), pgEdge)
  if (!site) return null
  const timestamps = runtimePgInquiryRateBuckets.get(runtime)?.get(pgInquiryBucketKey(runtime, site.tenantId, request))?.timestamps ?? []
  const recent = timestamps.filter((ts) => ts > nowMs - PG_INQUIRY_IP_RATE_WINDOW_MS)
  if (recent.length < PG_INQUIRY_IP_RATE_MAX_SUBMISSIONS) return null
  return rateLimitedInquiryResponse(Math.max(1, Math.ceil(((recent[0] ?? nowMs) + PG_INQUIRY_IP_RATE_WINDOW_MS - nowMs) / 1000)))
}

function extractCountryCode(request: Request): string | null {
  const raw = request.headers.get('cf-ipcountry')?.trim().toUpperCase()
  if (!raw || raw === 'XX' || raw === 'T1') {
    return null
  }
  return raw
}

function decodeSingleSegment(pathname: string, prefix: string): string {
  const rawSegment = pathname.slice(prefix.length)
  if (!rawSegment || rawSegment.includes('/')) {
    throw new AppError('not_found', 'Invalid resource identifier')
  }
  try {
    const decoded = decodeURIComponent(rawSegment).trim()
    if (!decoded) {
      throw new AppError('not_found', 'Empty resource identifier')
    }
    return decoded
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError('invalid_input', 'Malformed URL encoding in path parameter')
  }
}

async function resolveTenantIdByHost(runtime: PlatformBackendRuntime, hostname: string): Promise<string> {
  if (!hostname) {
    throw new AppError('not_found', 'Unknown storefront host')
  }
  const pointer = await runtime.adapters.edgeKv.resolveHost(hostname)
  if (!pointer) {
    throw new AppError('not_found', 'Unknown storefront host')
  }
  return pointer.tenantId
}

/**
 * 按主机名与可信发布版本解析站点归属（仅信任 edgeKv + 已发布产物 + 可选真库映射，绝不采信买家载荷中的 tenantId/siteId/targetUrl）。
 */
async function resolvePublishedSiteByHost(
  runtime: PlatformBackendRuntime,
  hostname: string,
  pgEdge: StorefrontPgEdgeConfig,
  // siteLanguage is `<html lang>` of the published home page
): Promise<ResolvedPublishedSiteTarget & { readonly siteLanguage: string }> {
  const normalizedRequestHost = normalizeHostname(hostname)
  if (!normalizedRequestHost) {
    throw new AppError('not_found', 'Unknown storefront host')
  }

  const pointer = await runtime.adapters.edgeKv.resolveHost(normalizedRequestHost)
  if (!pointer?.tenantId || !pointer.releaseId || !pointer.storagePrefix) {
    throw new AppError('not_found', 'Unknown storefront host')
  }

  const pointerHost = normalizeHostname(pointer.hostname || normalizedRequestHost)
  if (!pointerHost || pointerHost !== normalizedRequestHost) {
    throw new AppError('not_found', 'Unknown storefront host')
  }

  const cleanPrefix = pointer.storagePrefix.replace(/\/+$/, '')
  if (!cleanPrefix.startsWith(`releases/${pointer.tenantId}/`)) {
    throw new AppError('not_found', 'Untrusted release prefix for storefront host')
  }

  const liveIndex = await runtime.adapters.storage.getObject({
    tenantId: pointer.tenantId,
    path: `${cleanPrefix}/index.html`,
  })
  if (!liveIndex) {
    throw new AppError('not_found', 'Published storefront release is not live')
  }
  const siteLanguage = /<html[^>]*\slang="([A-Za-z-]+)"/.exec(new TextDecoder().decode(liveIndex.body.slice(0, 500)))?.[1] ?? 'en'

  const defaultTarget = {
    siteLanguage,
    tenantId: pointer.tenantId,
    siteId: null as string | null,
    releaseId: pointer.releaseId,
    canonicalSiteUrl: `https://${pointerHost}/`,
  }

  if (!pgEdge.resolveSiteTarget) {
    return defaultTarget
  }

  const resolved = await pgEdge.resolveSiteTarget({ hostname: pointerHost, pointer })
  if (!resolved) {
    throw new AppError('not_found', 'Published storefront site target not found')
  }
  if (resolved.tenantId !== pointer.tenantId || resolved.releaseId !== pointer.releaseId) {
    throw new AppError('not_found', 'Storefront site ownership mismatch with published release')
  }

  return {
    siteLanguage,
    tenantId: resolved.tenantId,
    siteId: resolved.siteId ?? null,
    releaseId: resolved.releaseId,
    canonicalSiteUrl: resolved.canonicalSiteUrl || defaultTarget.canonicalSiteUrl,
  }
}

/** C5: the buyer's language is the language prefix of the page they wrote from (/zh-TW/contact); default-language pages have none. */
function pageLanguage(landingPath: string | undefined): string | null {
  const prefix = landingPath?.split(/[/?]/)[1]
  return isSiteLocale(prefix) ? prefix : null
}

function buildLandingUrl(canonicalSiteUrl: string, landingPath?: string): string | undefined {
  if (!landingPath) return undefined
  if (landingPath.startsWith('/') && !landingPath.startsWith('//')) {
    return `${canonicalSiteUrl.replace(/\/+$/, '')}${landingPath}`
  }
  return undefined
}

function normalizeSafeLandingPathname(rawPath: string): string | undefined {
  const trimmed = rawPath.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return undefined
  const qIdx = trimmed.indexOf('?')
  const hIdx = trimmed.indexOf('#')
  let end = trimmed.length
  if (qIdx >= 0 && qIdx < end) end = qIdx
  if (hIdx >= 0 && hIdx < end) end = hIdx
  const clean = trimmed.slice(0, end)
  return clean.startsWith('/') && !clean.startsWith('//') ? clean : undefined
}

function extractSafeSameOriginLandingPath(landingPath: string | undefined, request: Request, expectedHostname: string): string | undefined {
  if (landingPath !== undefined) {
    return normalizeSafeLandingPathname(landingPath)
  }
  const refererRaw = request.headers.get('referer')?.trim()
  if (!refererRaw) return undefined
  try {
    const parsed = new URL(refererRaw)
    if (normalizeHostname(parsed.hostname) !== normalizeHostname(expectedHostname)) {
      return undefined
    }
    return normalizeSafeLandingPathname(parsed.pathname)
  } catch {
    return undefined
  }
}

function resolvePublicInquiryAttribution(params: {
  readonly explicitLandingPath: string | undefined
  readonly explicitUtmFields?: Readonly<Record<string, string | undefined>>
  readonly request: Request
  readonly expectedHostname: string
  readonly canonicalSiteUrl: string
}): {
  readonly safeLandingPath: string | undefined
  readonly landingUrl: string | null
  readonly utm: PublicInquirySubmission['utm']
} {
  const safeLandingPath = extractSafeSameOriginLandingPath(params.explicitLandingPath, params.request, params.expectedHostname)
  const landingUrl =
    buildLandingUrl(
      params.canonicalSiteUrl,
      params.explicitLandingPath !== undefined ? normalizeSafeLandingPathname(params.explicitLandingPath) : safeLandingPath,
    ) ?? null

  const mergedUtm: Record<string, string> = {}

  // 1. Lowest priority: same-origin Referer query string
  const refererRaw = params.request.headers.get('referer')?.trim()
  if (refererRaw) {
    try {
      const parsedRef = new URL(refererRaw)
      if (normalizeHostname(parsedRef.hostname) === normalizeHostname(params.expectedHostname)) {
        Object.assign(mergedUtm, extractUtmFromSearchParams(parsedRef.searchParams))
      }
    } catch {
      // ignore malformed referer
    }
  }

  // 2. Medium priority: query string on explicitLandingPath (e.g. /lp/spring?utm_campaign=spring)
  if (params.explicitLandingPath?.startsWith('/') && !params.explicitLandingPath.startsWith('//') && params.explicitLandingPath.includes('?')) {
    try {
      const parsedLanding = new URL(params.explicitLandingPath, 'https://local.invalid')
      Object.assign(mergedUtm, extractUtmFromSearchParams(parsedLanding.searchParams))
    } catch {
      // ignore malformed landingPath query
    }
  }

  // 3. Highest priority: explicit form / JSON UTM fields
  if (params.explicitUtmFields) {
    Object.assign(mergedUtm, extractUtmFromSearchParams(params.explicitUtmFields))
  }

  const utm = Object.keys(mergedUtm).length > 0 ? (mergedUtm as PublicInquirySubmission['utm']) : undefined
  return { safeLandingPath, landingUrl, utm }
}

// The buyer's own words win over the network country. Text that names no country is kept in the message instead of being
// lost; if keeping it would exceed the message limit, fail closed (HTTP 400) rather than silently dropping it.
function resolveBuyerCountry(typed: string | undefined, message: string, request: Request): { readonly code: string | null; readonly message: string } {
  if (typed !== undefined && typed.trim().length > 100) {
    throw new AppError('invalid_input', 'country exceeds maximum length')
  }
  const text = typed?.trim()
  const named = text ? countryCodeFromText(text, BUYER_COUNTRY_LANGUAGES) : null
  const network = extractCountryCode(request)
  const code = named ?? (network && /^[A-Z]{2}$/.test(network) ? network : null)
  if (!text || named) return { code, message }
  const noted = `${message}\n\nCountry (as typed): ${text}`
  if (noted.length > MAX_FORM_MESSAGE_CHARS) {
    throw new AppError('invalid_input', 'Combined inquiry message exceeds maximum length')
  }
  return { code, message: noted }
}

/**
 * 基于 (tenantId, siteId, idempotencyKey) 计算非识别性、跨重试确定、授权商户可对应的耐久回执凭据。
 * 绝不暴露内部询盘 ID、租户 ID、联系人信息或重复提交身份。
 */
export function computeDurableInquiryReceiptRef(input: {
  readonly tenantId: string
  readonly siteId?: string | null
  readonly idempotencyKey: string
}): string {
  const digest = createHash('sha256')
    .update(`waimao:inquiry-receipt:v1:${input.tenantId.toLowerCase()}:${(input.siteId ?? '').toLowerCase()}:${input.idempotencyKey}`, 'utf8')
    .digest('hex')
    .slice(0, 16)
    .toUpperCase()
  return `INQ-${digest}`
}

function parseExplicitJsonInquiryConsent(rawConsent: unknown): Record<string, unknown> {
  if (rawConsent === true) {
    return { explicit: true, source: 'storefront_json', value: true }
  }
  if (typeof rawConsent === 'string') {
    const normalized = rawConsent.trim().toLowerCase()
    if (normalized && EXPLICIT_CONSENT_VALUES.has(normalized)) {
      return { explicit: true, source: 'storefront_json', value: normalized }
    }
  }
  if (rawConsent !== null && typeof rawConsent === 'object' && !Array.isArray(rawConsent)) {
    const record = rawConsent as Record<string, unknown>
    if (record.explicit === true) {
      return { ...record, explicit: true }
    }
  }
  throw new AppError('validation_failed', 'Explicit consent is required')
}

function prevalidatePublicInquiryFields(fields: {
  readonly idempotencyKey: string
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone?: string
  readonly companyName?: string
  readonly subject?: string
}): void {
  if (!IDEMPOTENCY_KEY_RE.test(fields.idempotencyKey)) {
    throw new AppError('invalid_input', 'idempotencyKey must be 16-128 characters of [A-Za-z0-9_.:-]')
  }
  if (!BASIC_EMAIL_RE.test(fields.buyerEmail) || fields.buyerEmail.length > 320) {
    throw new AppError('validation_failed', 'email must be a valid email address')
  }
  if (fields.buyerName.length > 200) {
    throw new AppError('invalid_input', 'buyerName exceeds maximum length')
  }
  if (fields.buyerPhone !== undefined && fields.buyerPhone.length > 50) {
    throw new AppError('invalid_input', 'buyerPhone exceeds maximum length')
  }
  if (fields.companyName !== undefined && fields.companyName.length > 300) {
    throw new AppError('invalid_input', 'companyName exceeds maximum length')
  }
  if (fields.subject !== undefined && fields.subject.length > 300) {
    throw new AppError('invalid_input', 'subject exceeds maximum length')
  }
}

async function verifyServerTurnstileToken(
  runtime: PlatformBackendRuntime,
  tenantId: string,
  turnstileToken: string | undefined,
  remoteAction = 'inquiry_form',
): Promise<Response | null> {
  if (!turnstileToken) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Turnstile verification failed',
      },
      { noindex: true },
    )
  }

  const verifier = runtime.adapters?.turnstile
  if (!verifier || typeof verifier.verifyToken !== 'function') {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'Turnstile verification unavailable',
      },
      { noindex: true },
    )
  }

  let verifyResult: { verified: boolean }
  try {
    verifyResult = await verifier.verifyToken({
      tenantId,
      token: turnstileToken,
      remoteAction,
    })
  } catch {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'Turnstile verification unavailable',
      },
      { noindex: true },
    )
  }

  if (verifyResult?.verified !== true) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Turnstile verification failed',
      },
      { noindex: true },
    )
  }

  return null
}

async function submitAndRespondInquiry(runtime: PlatformBackendRuntime, tenantId: string, input: InquirySubmissionInput): Promise<Response> {
  const result = await runtime.crmInquiries.submitInquiry(input)
  // 只计创建此编号的调用。并发补充可能在首次回执前就改变合并次数，不能按快照次数判断。
  const { inquiry } = result
  if (
    result.created &&
    !result.deduplicated &&
    inquiry.tenantId === tenantId &&
    !inquiry.syntheticProbe &&
    !inquiry.quarantinedAsSpam &&
    inquiry.status !== 'SPAM'
  ) {
    try {
      runtime.growthOps.recordAttributedInquiry({
        tenantId: inquiry.tenantId,
        socialPostId: inquiry.sourceSocialPostId ?? undefined,
        createdAtIso: inquiry.createdAtIso,
      })
    } catch {
      // 统计不可用不应让已成功受理的询盘变成失败回执。
    }
  }
  return jsonResponse(
    result.deduplicated ? 200 : 201,
    {
      inquiryId: result.inquiry.id,
      deduplicated: result.deduplicated,
      status: result.inquiry.status,
      intentTier: result.inquiry.intentTier,
    },
    { noindex: true },
  )
}

async function handleFormInquiry(
  request: Request,
  tenantId: string,
  expectedHostname: string,
  runtime: PlatformBackendRuntime,
  mediaType: 'application/x-www-form-urlencoded' | 'multipart/form-data',
  maxBytes: number,
  nowMs: number,
  pgTarget?: { readonly pgEdge: StorefrontPgEdgeConfig; readonly site: ResolvedPublishedSiteTarget },
): Promise<Response> {
  const fields = await parseFormFields(request, mediaType, maxBytes)

  // 语义别名重复检测（防同一语义字段被拆成不同键绕过重复字段检查）
  if (fields.has('cf-turnstile-response') && fields.has('turnstileToken')) {
    throw new AppError('invalid_input', 'Duplicate Turnstile token field')
  }
  if (fields.has('honeypot') && fields.has('honeypotValue')) {
    throw new AppError('invalid_input', 'Duplicate honeypot field')
  }
  if (fields.has('address') && fields.has('shippingAddress')) {
    throw new AppError('invalid_input', 'Duplicate shipping address field')
  }
  const callTimeFormKeys = (['slot', 'callTime', 'preferredCallTime'] as const).filter((k) => fields.has(k))
  if (callTimeFormKeys.length > 1) {
    throw new AppError('invalid_input', 'Duplicate preferred call time field')
  }

  // 同意不可推断：必须显式提供且为勾选确认值
  const rawConsent = fields.get('consent')?.trim().toLowerCase()
  if (!rawConsent || !EXPLICIT_CONSENT_VALUES.has(rawConsent)) {
    throw new AppError('validation_failed', 'Explicit consent is required')
  }

  const landingPath = optionalFormString(fields, 'landingPath')
  const unknownFormKeys = [...fields.keys()].filter((k) => !KNOWN_FORM_INQUIRY_KEYS.has(k))
  const merchantExtraLines: string[] = []
  if (unknownFormKeys.length > 0) {
    const refererPath = extractSafeSameOriginLandingPath(undefined, request, expectedHostname)
    const publishedFields = await readPublishedFormFieldNames(runtime, expectedHostname, [landingPath, refererPath])
    if (unknownFormKeys.length > MAX_EXTRA_FIELDS) {
      throw new AppError('invalid_input', `Too many custom inquiry fields`)
    }
    for (const key of unknownFormKeys) {
      if (!CUSTOM_FIELD_KEY_RE.test(key) || !publishedFields.has(key)) {
        throw new AppError('invalid_input', `Unrecognized inquiry form field: ${key}`)
      }
      const rawVal = fields.get(key) ?? ''
      if (rawVal === '') continue
      const cleanVal = validateNonEmptyPersistableField(rawVal, key, MAX_FORM_SCALAR_CHARS, false)
      merchantExtraLines.push(`${key}: ${cleanVal}`)
    }
  }

  const buyerName = requireFormString(fields, 'name')
  const buyerEmail = requireFormString(fields, 'email')
  if (!BASIC_EMAIL_RE.test(buyerEmail)) {
    throw new AppError('validation_failed', 'email must be a valid email address')
  }
  const baseMessage = requireFormString(fields, 'message')
  const subject = optionalFormString(fields, 'subject')

  const hasAddressKey = fields.has('shippingAddress') || fields.has('address')
  const shippingAddress = hasAddressKey
    ? validateNonEmptyPersistableField(fields.get('shippingAddress') ?? fields.get('address'), 'shippingAddress', 512, true)
    : undefined

  const callTimeKey = callTimeFormKeys[0]
  const preferredCallTime = callTimeKey ? validateNonEmptyPersistableField(fields.get(callTimeKey), 'preferredCallTime', 200, false) : undefined

  const pgBaseMessage = merchantExtraLines.length > 0 ? `${merchantExtraLines.join('\n')}\n\n${baseMessage}` : baseMessage
  if (pgBaseMessage.length > MAX_FORM_MESSAGE_CHARS) {
    throw new AppError('invalid_input', 'Combined inquiry message exceeds maximum length')
  }

  const memoryExtraLines = [
    subject ? `Subject: ${subject}` : '',
    preferredCallTime ? `Preferred time slot: ${preferredCallTime}` : '',
    shippingAddress ? `Shipping address: ${shippingAddress}` : '',
    ...merchantExtraLines,
  ].filter(Boolean)
  const memoryMessage = memoryExtraLines.length > 0 ? `${memoryExtraLines.join('\n')}\n\n${baseMessage}` : baseMessage
  if (memoryMessage.length > MAX_FORM_MESSAGE_CHARS) {
    throw new AppError('invalid_input', 'Combined inquiry message exceeds maximum length')
  }

  const buyerPhone = optionalFormString(fields, 'phone')
  const companyName = optionalFormString(fields, 'company')
  const rawFormCountry = fields.get('country')
  if (rawFormCountry !== undefined && rawFormCountry.trim().length > 100) {
    throw new AppError('invalid_input', 'country exceeds maximum length')
  }
  const typedCountry = optionalFormString(fields, 'country')
  const honeypotValue = optionalFormString(fields, 'honeypot') ?? optionalFormString(fields, 'honeypotValue')
  const utmSource = optionalFormString(fields, 'utmSource') ?? optionalFormString(fields, 'utm_source')
  const utmMedium = optionalFormString(fields, 'utmMedium') ?? optionalFormString(fields, 'utm_medium')
  const utmCampaign = optionalFormString(fields, 'utmCampaign') ?? optionalFormString(fields, 'utm_campaign')
  const utmTerm = optionalFormString(fields, 'utmTerm') ?? optionalFormString(fields, 'utm_term')
  const utmContent = optionalFormString(fields, 'utmContent') ?? optionalFormString(fields, 'utm_content')
  const idempotencyKey = optionalFormString(fields, 'idempotencyKey') ?? `form-${randomUUID()}`

  let requestedQuantity: number | undefined
  const rawQuantity = fields.get('quantity')
  if (rawQuantity !== undefined && rawQuantity !== '') {
    const trimmedQuantity = rawQuantity.trim()
    if (!POSITIVE_NUMBER_RE.test(trimmedQuantity)) {
      throw new AppError('validation_failed', 'quantity must be a positive finite number')
    }
    const parsedQuantity = Number(trimmedQuantity)
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      throw new AppError('validation_failed', 'quantity must be a positive finite number')
    }
    requestedQuantity = parsedQuantity
  }

  if (pgTarget) {
    prevalidatePublicInquiryFields({
      idempotencyKey,
      buyerName,
      buyerEmail,
      buyerPhone,
      companyName,
      subject,
    })
    // Pre-validate country message budget before consuming rate-limit slot or one-time Turnstile token
    resolveBuyerCountry(typedCountry, pgBaseMessage, request)
    const rateLimitFailure = checkPgPublicInquiryRateLimit(runtime, pgTarget.site.tenantId, request, idempotencyKey, nowMs)
    if (rateLimitFailure) {
      return rateLimitFailure
    }
  } else {
    resolveBuyerCountry(typedCountry, memoryMessage, request)
  }

  // D1-04：表单传输只信任服务端 Turnstile 验证结果，绝不采信客户端 turnstileVerified 声明；验证不可用时保持拒绝
  const turnstileToken = optionalFormString(fields, 'cf-turnstile-response') ?? optionalFormString(fields, 'turnstileToken')
  const turnstileFailure = await verifyServerTurnstileToken(runtime, tenantId, turnstileToken)
  if (turnstileFailure) {
    return turnstileFailure
  }

  if (pgTarget) {
    // 蜜罐触发时静默吞掉机器人请求，不污染真库并维持非识别回执
    if (honeypotValue) {
      return jsonResponse(202, { accepted: true }, { noindex: true })
    }
    const country = resolveBuyerCountry(typedCountry, pgBaseMessage, request)
    const buyerCountry = country.code
    const attribution = resolvePublicInquiryAttribution({
      explicitLandingPath: landingPath,
      explicitUtmFields: {
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        utm_term: utmTerm,
        utm_content: utmContent,
      },
      request,
      expectedHostname,
      canonicalSiteUrl: pgTarget.site.canonicalSiteUrl,
    })
    const safeLandingPath = attribution.safeLandingPath
    let resolvedViewedProductIds: readonly string[] | undefined
    if (safeLandingPath) {
      const resolvedProduct = await (pgTarget.pgEdge.resolveProductContext ?? publishedPageProduct(runtime))({
        tenantId: pgTarget.site.tenantId,
        siteId: pgTarget.site.siteId ?? null,
        releaseId: pgTarget.site.releaseId,
        landingPath: safeLandingPath,
      })
      if (resolvedProduct && typeof resolvedProduct.productId === 'string' && UUID_RE.test(resolvedProduct.productId)) {
        resolvedViewedProductIds = [resolvedProduct.productId.toLowerCase()]
      }
    }
    const submission: PublicInquirySubmission = {
      idempotencyKey,
      message: country.message,
      consent: { explicit: true, source: 'storefront_form', value: rawConsent },
      buyerName,
      buyerEmail,
      buyerPhone: buyerPhone ?? null,
      buyerCompany: companyName ?? null,
      buyerCountry,
      subject: subject ?? null,
      shippingAddress: shippingAddress ?? null,
      preferredCallTime: preferredCallTime ?? null,
      language: pageLanguage(attribution.safeLandingPath),
      landingUrl: attribution.landingUrl,
      utm: attribution.utm,
      ...(resolvedViewedProductIds ? { viewedProductIds: resolvedViewedProductIds } : {}),
      intakeSignals:
        requestedQuantity !== undefined
          ? { entryKind: 'CONTACT_FORM', requestedQuantity, releaseId: pgTarget.site.releaseId }
          : { entryKind: 'CONTACT_FORM', releaseId: pgTarget.site.releaseId },
    }
    let storedId: string | undefined
    const receipt = await acceptPublicInquiryInDb(
      pgTarget.pgEdge.edgeDb,
      { tenantId: pgTarget.site.tenantId, siteId: pgTarget.site.siteId },
      submission,
      (id) => {
        storedId = id
      },
    )
    void sendInquiryReceipt(pgTarget.pgEdge.edgeDb, pgTarget.site.tenantId, idempotencyKey, attribution.safeLandingPath, request.headers.get('accept-language'))
    if (storedId) {
      pgTarget.pgEdge.onInquiryStored?.(request)
      void dispatchTenantWebhooksForEvent({
        db: pgTarget.pgEdge.edgeDb,
        actorMode: 'public',
        tenantId: pgTarget.site.tenantId,
        eventType: 'inquiry.created',
        payload: {
          inquiryId: storedId,
          channel: 'WEB_FORM',
          buyerName,
          buyerEmail,
          buyerCompany: companyName ?? null,
          buyerCountry,
          subject: subject ?? null,
          landingUrl: attribution.landingUrl,
          utm: attribution.utm ?? {},
        },
      }).catch(() => {})
    }
    if (request.headers.get('x-inquiry-receipt-mode')?.trim().toLowerCase() === 'durable-ref') {
      const receiptRef = computeDurableInquiryReceiptRef({ tenantId: pgTarget.site.tenantId, siteId: pgTarget.site.siteId, idempotencyKey })
      return jsonResponse(202, { accepted: true, receiptRef }, { noindex: true })
    }
    return jsonResponse(202, receipt, { noindex: true })
  }

  const resolvedMemoryCountry = resolveBuyerCountry(typedCountry, memoryMessage, request)
  const input: InquirySubmissionInput = {
    tenantId,
    idempotencyKey,
    entryKind: 'CONTACT_FORM',
    buyerName,
    buyerEmail,
    buyerPhone,
    companyName,
    message: resolvedMemoryCountry.message,
    requestedQuantity,
    turnstileVerified: true,
    honeypotValue,
    sourceIpForRateLimit: extractClientIpForRateLimit(request),
    resolvedCountryCode: resolvedMemoryCountry.code,
    utmSource,
    landingPath,
  }

  return submitAndRespondInquiry(runtime, tenantId, input)
}

async function handleInquiry(
  request: Request,
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  nowMs: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  const resolvedSite = pgEdge ? await resolvePublishedSiteByHost(runtime, hostname, pgEdge) : null
  const tenantId = resolvedSite ? resolvedSite.tenantId : await resolveTenantIdByHost(runtime, hostname)
  if (!verifySameOriginRequest(request, url, hostname)) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Cross-origin inquiry submission rejected',
      },
      { noindex: true },
    )
  }
  const mediaType = extractMediaType(request.headers.get('content-type'))

  // The basket page sends its files with the same fields as a JSON submission
  const withFiles = mediaType === 'multipart/form-data' && request.headers.get('x-inquiry-attachments') === '1'
  if (!withFiles && (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data')) {
    return handleFormInquiry(
      request,
      tenantId,
      hostname,
      runtime,
      mediaType,
      maxJsonBodyBytes,
      nowMs,
      pgEdge && resolvedSite ? { pgEdge, site: resolvedSite } : undefined,
    )
  }

  if (!withFiles && mediaType !== 'application/json') {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for inquiry submission',
      },
      { noindex: true },
    )
  }

  const sent = withFiles ? await readInquiryWithFiles(request, maxJsonBodyBytes) : { body: await parseJsonObjectBody(request, maxJsonBodyBytes), files: [] }
  if (sent instanceof Response) return sent
  const { body, files } = sent
  if (files.length > 0 && !(pgEdge && resolvedSite)) {
    return jsonResponse(503, { code: 'attachment_unavailable', message: 'Files cannot be stored right now' }, { noindex: true })
  }

  const hasCfTurnstileField = body['cf-turnstile-response'] !== undefined
  const hasTurnstileTokenField = body.turnstileToken !== undefined
  if (hasCfTurnstileField && hasTurnstileTokenField) {
    throw new AppError('invalid_input', 'Duplicate Turnstile token field')
  }
  if (body.honeypot !== undefined && body.honeypotValue !== undefined) {
    throw new AppError('invalid_input', 'Duplicate honeypot field')
  }
  if (body.address !== undefined && body.shippingAddress !== undefined) {
    throw new AppError('invalid_input', 'Duplicate shipping address field')
  }
  const jsonSlotKeys = (['slot', 'callTime', 'preferredCallTime'] as const).filter((k) => body[k] !== undefined)
  if (jsonSlotKeys.length > 1) {
    throw new AppError('invalid_input', 'Duplicate preferred call time field')
  }

  const turnstileChallenge = optionalStringField(body, 'cf-turnstile-response') ?? optionalStringField(body, 'turnstileToken')
  if (turnstileChallenge !== undefined && turnstileChallenge.length > MAX_FORM_TOKEN_CHARS) {
    throw new AppError('invalid_input', 'Turnstile token exceeds maximum length')
  }

  const rawEntryKind = body.entryKind
  const entryKind: InquirySubmissionInput['entryKind'] =
    rawEntryKind === undefined
      ? 'CONTACT_FORM'
      : typeof rawEntryKind === 'string' && VALID_ENTRY_KINDS.has(rawEntryKind as InquirySubmissionInput['entryKind'])
        ? (rawEntryKind as InquirySubmissionInput['entryKind'])
        : (() => {
            throw new AppError('validation_failed', 'Unsupported inquiry entryKind')
          })()

  let productIds: readonly string[] | undefined
  if (body.productIds !== undefined) {
    if (!Array.isArray(body.productIds) || !body.productIds.every((item) => typeof item === 'string')) {
      throw new AppError('invalid_input', 'productIds must be an array of strings')
    }
    productIds = body.productIds
  }

  let requestedQuantity: number | undefined
  if (body.requestedQuantity !== undefined) {
    if (typeof body.requestedQuantity !== 'number' || !Number.isFinite(body.requestedQuantity)) {
      if (body.requestedQuantity === null) {
        throw new AppError('invalid_input', 'requestedQuantity must be a positive finite number')
      }
      throw new AppError('validation_failed', 'requestedQuantity must be a finite number')
    }
    if (body.requestedQuantity <= 0) {
      throw new AppError('invalid_input', 'requestedQuantity must be a positive finite number')
    }
    requestedQuantity = body.requestedQuantity
  }
  if (body.quantity !== undefined && body.quantity !== null && body.quantity !== '') {
    let parsedQty: number
    if (typeof body.quantity === 'number') {
      parsedQty = body.quantity
    } else if (typeof body.quantity === 'string' && POSITIVE_NUMBER_RE.test(body.quantity.trim())) {
      parsedQty = Number(body.quantity.trim())
    } else {
      throw new AppError('invalid_input', 'quantity must be a positive finite number')
    }
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      throw new AppError('invalid_input', 'quantity must be a positive finite number')
    }
    if (requestedQuantity !== undefined && requestedQuantity !== parsedQty) {
      throw new AppError('invalid_input', 'Conflicting quantity and requestedQuantity values')
    }
    requestedQuantity = parsedQty
  }

  if (body.hasValidMxRecord !== undefined && typeof body.hasValidMxRecord !== 'boolean') {
    throw new AppError('invalid_input', 'hasValidMxRecord must be a boolean')
  }
  if (body.syntheticProbe !== undefined && typeof body.syntheticProbe !== 'boolean') {
    throw new AppError('invalid_input', 'syntheticProbe must be a boolean')
  }

  const landingPath = optionalStringField(body, 'landingPath')
  const unknownJsonKeys = Object.keys(body).filter((k) => !KNOWN_JSON_INQUIRY_KEYS.has(k))
  const merchantExtraLines: string[] = [...parseExplicitExtraFieldsObject(body.extraFields)]
  if (unknownJsonKeys.length > 0) {
    const refererPath = extractSafeSameOriginLandingPath(undefined, request, hostname)
    const publishedFields = await readPublishedFormFieldNames(runtime, hostname, [landingPath, refererPath])
    if (merchantExtraLines.length + unknownJsonKeys.length > MAX_EXTRA_FIELDS) {
      throw new AppError('invalid_input', `Too many custom inquiry fields`)
    }
    for (const key of unknownJsonKeys) {
      if (!CUSTOM_FIELD_KEY_RE.test(key) || !publishedFields.has(key)) {
        throw new AppError('invalid_input', `Unrecognized inquiry field: ${key}`)
      }
      const rawVal = body[key]
      if (rawVal === '' && withFiles) continue
      const cleanVal = validateNonEmptyPersistableField(rawVal, key, MAX_FORM_SCALAR_CHARS, false)
      merchantExtraLines.push(`${key}: ${cleanVal}`)
    }
  }

  const idempotencyKey = requireStringField(body, 'idempotencyKey')
  const buyerName = body.buyerName !== undefined || body.name === undefined ? requireStringField(body, 'buyerName') : requireStringField(body, 'name')
  const buyerEmail = body.buyerEmail !== undefined || body.email === undefined ? requireStringField(body, 'buyerEmail') : requireStringField(body, 'email')
  const buyerPhone = optionalStringField(body, 'buyerPhone') ?? optionalStringField(body, 'phone')
  const companyName = optionalStringField(body, 'companyName') ?? optionalStringField(body, 'buyerCompany') ?? optionalStringField(body, 'company')
  const rawJsonMessage = requireStringField(body, 'message')

  const rawJsonAddress = body.shippingAddress !== undefined ? body.shippingAddress : body.address
  const jsonAddress =
    rawJsonAddress === undefined || rawJsonAddress === null ? undefined : validateNonEmptyPersistableField(rawJsonAddress, 'shippingAddress', 512, true)

  const jsonSlotKey = jsonSlotKeys[0]
  const rawJsonSlot = jsonSlotKey ? body[jsonSlotKey] : undefined
  const jsonSlot =
    rawJsonSlot === undefined || rawJsonSlot === null ? undefined : validateNonEmptyPersistableField(rawJsonSlot, 'preferredCallTime', 200, false)

  const pgBaseMessage = merchantExtraLines.length > 0 ? `${merchantExtraLines.join('\n')}\n\n${rawJsonMessage}` : rawJsonMessage
  if (pgBaseMessage.length > MAX_FORM_MESSAGE_CHARS) {
    throw new AppError('invalid_input', 'Combined inquiry message exceeds maximum length')
  }

  const memoryExtras = [
    jsonSlot ? `Preferred time slot: ${jsonSlot}` : '',
    jsonAddress ? `Shipping address: ${jsonAddress}` : '',
    ...merchantExtraLines,
  ].filter(Boolean)
  const memoryMessage = memoryExtras.length > 0 ? `${memoryExtras.join('\n')}\n\n${rawJsonMessage}` : rawJsonMessage
  if (memoryMessage.length > MAX_FORM_MESSAGE_CHARS) {
    throw new AppError('invalid_input', 'Combined inquiry message exceeds maximum length')
  }

  const typedCountry = optionalStringField(body, 'buyerCountry') ?? optionalStringField(body, 'country')
  const honeypotValue = optionalStringField(body, 'honeypotValue') ?? optionalStringField(body, 'honeypot')

  let utmObj: Record<string, unknown> | undefined
  if (body.utm !== undefined && body.utm !== null) {
    if (!isPlainRecord(body.utm)) {
      throw new AppError('invalid_input', 'utm must be a JSON object')
    }
    for (const [uk, uv] of Object.entries(body.utm)) {
      if (!KNOWN_UTM_OBJECT_KEYS.has(uk)) {
        throw new AppError('invalid_input', `Unsupported utm key: ${uk}`)
      }
      if (uv !== undefined && uv !== null && (typeof uv !== 'string' || uv.length > 256)) {
        throw new AppError('invalid_input', `Invalid utm.${uk}`)
      }
    }
    utmObj = body.utm
  }

  const utmSource =
    optionalStringField(body, 'utmSource') ??
    optionalStringField(body, 'utm_source') ??
    (utmObj ? (optionalStringField(utmObj, 'source') ?? optionalStringField(utmObj, 'utm_source')) : undefined)
  const utmMedium =
    optionalStringField(body, 'utmMedium') ??
    optionalStringField(body, 'utm_medium') ??
    (utmObj ? (optionalStringField(utmObj, 'medium') ?? optionalStringField(utmObj, 'utm_medium')) : undefined)
  const utmCampaign =
    optionalStringField(body, 'utmCampaign') ??
    optionalStringField(body, 'utm_campaign') ??
    (utmObj ? (optionalStringField(utmObj, 'campaign') ?? optionalStringField(utmObj, 'utm_campaign')) : undefined)
  const utmTerm =
    optionalStringField(body, 'utmTerm') ??
    optionalStringField(body, 'utm_term') ??
    (utmObj ? (optionalStringField(utmObj, 'term') ?? optionalStringField(utmObj, 'utm_term')) : undefined)
  const utmContent =
    optionalStringField(body, 'utmContent') ??
    optionalStringField(body, 'utm_content') ??
    (utmObj ? (optionalStringField(utmObj, 'content') ?? optionalStringField(utmObj, 'utm_content')) : undefined)
  const sourceSocialPostId = optionalStringField(body, 'sourceSocialPostId')
  const subject = optionalStringField(body, 'subject')

  const verifyChatHandoffOrTurnstile = async (): Promise<Response | null> => {
    if (body.leadHandoffToken !== undefined) {
      if (entryKind !== 'AI_CHAT_HANDOFF') {
        return jsonResponse(
          403,
          {
            code: 'forbidden',
            message: 'Chat lead handoff token is only valid for AI_CHAT_HANDOFF',
          },
          { noindex: true },
        )
      }
      parseExplicitJsonInquiryConsent(body.consent)
      const handoffProof = optionalStringField(body, 'leadHandoffToken')
      const sessionId = optionalStringField(body, 'sessionId')
      const hasOriginProvenance = Boolean(
        request.headers.get('origin')?.trim() || request.headers.get('referer')?.trim() || request.headers.get('sec-fetch-site')?.trim(),
      )
      if (!hasOriginProvenance || !handoffProof || !sessionId || !verifyChatLeadHandoffToken(runtime, handoffProof, { tenantId, hostname, sessionId, nowMs })) {
        return jsonResponse(
          403,
          {
            code: 'forbidden',
            message: 'Invalid or cross-origin chat lead handoff token',
          },
          { noindex: true },
        )
      }
      if (pgEdge) {
        const keyHash = chatKeyHash(sessionId)
        const allowed =
          keyHash !== null &&
          (await pgEdge.edgeDb.asPublic({ tenantId }, async (tx) => {
            const res = await tx.query<{ allowed: boolean }>('SELECT d5_chat_lead_allowed($1) AS allowed', [keyHash])
            return res.rows[0]?.allowed === true
          }))
        if (!allowed) return jsonResponse(429, { code: 'rate_limited', message: 'This chat cannot send another inquiry now' }, { noindex: true })
      }
      // The hand-off token only says that someone sent a chat message, so it is no bot check: outside sandbox
      // Cloudflare must pass the form's own Turnstile token as well.
      if (runtime.adapters?.turnstile?.sandbox !== true || hasCfTurnstileField || hasTurnstileTokenField) {
        return verifyServerTurnstileToken(runtime, tenantId, turnstileChallenge)
      }
      return verifyServerTurnstileToken(runtime, tenantId, handoffProof, 'chat_lead_handoff')
    }
    if (hasCfTurnstileField || hasTurnstileTokenField) {
      return verifyServerTurnstileToken(runtime, tenantId, turnstileChallenge)
    }
    return null
  }

  if (pgEdge && resolvedSite) {
    // 同意不可推断：在核销一次性 Turnstile 令牌前完成明确同意与字段格式预校验
    const consent = parseExplicitJsonInquiryConsent(body.consent)
    prevalidatePublicInquiryFields({
      idempotencyKey,
      buyerName,
      buyerEmail,
      buyerPhone,
      companyName,
      subject,
    })
    if (sourceSocialPostId !== undefined && !UUID_RE.test(sourceSocialPostId)) {
      throw new AppError('invalid_input', 'sourceSocialPostId must be a valid UUID')
    }
    if (productIds !== undefined && (productIds.length > 50 || productIds.some((pid) => !UUID_RE.test(pid)))) {
      throw new AppError('invalid_input', 'productIds must contain at most 50 valid UUIDs')
    }
    resolveBuyerCountry(typedCountry, pgBaseMessage, request)

    const rateLimitFailure = checkPgPublicInquiryRateLimit(runtime, resolvedSite.tenantId, request, idempotencyKey, nowMs)
    if (rateLimitFailure) {
      return rateLimitFailure
    }

    // D1-04：公开真库入口只信任服务端 Turnstile 或服务端签名客服留资交接令牌核验结果，绝不采信客户端 turnstileVerified 自述
    if (!hasCfTurnstileField && !hasTurnstileTokenField && body.leadHandoffToken === undefined) {
      return jsonResponse(
        403,
        {
          code: 'forbidden',
          message: 'Turnstile verification failed',
        },
        { noindex: true },
      )
    }
    // A chat lead comes only out of a stored conversation, and the hand-off token is what names it
    if (entryKind === 'AI_CHAT_HANDOFF') {
      if (!chatBotCheckReady(runtime, pgEdge)) return jsonResponse(503, CHAT_CLOSED, { noindex: true })
      if (body.leadHandoffToken === undefined) {
        return jsonResponse(403, { code: 'forbidden', message: 'Start a chat before sending a chat inquiry' }, { noindex: true })
      }
    }
    const turnstileFailure = await verifyChatHandoffOrTurnstile()
    if (turnstileFailure) {
      return turnstileFailure
    }

    if (honeypotValue) {
      return jsonResponse(202, { accepted: true }, { noindex: true })
    }
    const country = resolveBuyerCountry(typedCountry, pgBaseMessage, request)
    const buyerCountry = country.code
    const attribution = resolvePublicInquiryAttribution({
      explicitLandingPath: landingPath,
      explicitUtmFields: {
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        utm_term: utmTerm,
        utm_content: utmContent,
      },
      request,
      expectedHostname: hostname,
      canonicalSiteUrl: resolvedSite.canonicalSiteUrl,
    })
    let effectiveProductIds = productIds
    if (!effectiveProductIds && attribution.safeLandingPath) {
      const resolvedProduct = await (pgEdge.resolveProductContext ?? publishedPageProduct(runtime))({
        tenantId: resolvedSite.tenantId,
        siteId: resolvedSite.siteId ?? null,
        releaseId: resolvedSite.releaseId,
        landingPath: attribution.safeLandingPath,
      })
      if (resolvedProduct && typeof resolvedProduct.productId === 'string' && UUID_RE.test(resolvedProduct.productId)) {
        effectiveProductIds = [resolvedProduct.productId.toLowerCase()]
      }
    }
    const screened = await screenInquiryFiles(files)
    if (screened instanceof Response) return screened
    const submission: PublicInquirySubmission = {
      ...(screened.length > 0 ? { attachments: screened } : {}),
      idempotencyKey,
      message: country.message,
      consent,
      buyerName,
      buyerEmail,
      buyerPhone: buyerPhone ?? null,
      buyerCompany: companyName ?? null,
      buyerCountry,
      subject: subject ?? null,
      shippingAddress: jsonAddress ?? null,
      preferredCallTime: jsonSlot ?? null,
      language: pageLanguage(attribution.safeLandingPath),
      landingUrl: attribution.landingUrl,
      utm: attribution.utm,
      viewedProductIds: effectiveProductIds,
      sourcePostId: sourceSocialPostId ?? null,
      isTest: false,
      intakeSignals:
        requestedQuantity !== undefined
          ? { entryKind, requestedQuantity, releaseId: resolvedSite.releaseId }
          : { entryKind, releaseId: resolvedSite.releaseId },
    }
    let storedId: string | undefined
    const receipt = await acceptPublicInquiryInDb(pgEdge.edgeDb, { tenantId: resolvedSite.tenantId, siteId: resolvedSite.siteId }, submission, (id) => {
      storedId = id
    })
    const chatKey = entryKind === 'AI_CHAT_HANDOFF' ? chatKeyHash(optionalStringField(body, 'sessionId')) : null
    if (chatKey) {
      await pgEdge.edgeDb.asPublic({ tenantId: resolvedSite.tenantId }, (tx) => tx.query('SELECT d5_chat_link_inquiry($1, $2)', [chatKey, idempotencyKey]))
    }
    void sendInquiryReceipt(pgEdge.edgeDb, resolvedSite.tenantId, idempotencyKey, attribution.safeLandingPath, request.headers.get('accept-language'))
    if (storedId) {
      pgEdge.onInquiryStored?.(request)
      void dispatchTenantWebhooksForEvent({
        db: pgEdge.edgeDb,
        actorMode: 'public',
        tenantId: resolvedSite.tenantId,
        eventType: 'inquiry.created',
        payload: {
          inquiryId: storedId,
          channel: 'WEB_FORM',
          entryKind,
          buyerName,
          buyerEmail,
          buyerCompany: companyName ?? null,
          buyerCountry,
          subject: subject ?? null,
          landingUrl: attribution.landingUrl,
          utm: attribution.utm ?? {},
        },
      }).catch(() => {})
    }
    if (request.headers.get('x-inquiry-receipt-mode')?.trim().toLowerCase() === 'durable-ref') {
      const receiptRef = computeDurableInquiryReceiptRef({
        tenantId: resolvedSite.tenantId,
        siteId: resolvedSite.siteId,
        idempotencyKey,
      })
      return jsonResponse(202, { accepted: true, receiptRef }, { noindex: true })
    }
    return jsonResponse(202, receipt, { noindex: true })
  }

  resolveBuyerCountry(typedCountry, memoryMessage, request)
  if (body.consent !== undefined || body.leadHandoffToken !== undefined) {
    parseExplicitJsonInquiryConsent(body.consent)
  }
  if (hasCfTurnstileField || hasTurnstileTokenField || body.leadHandoffToken !== undefined) {
    const turnstileFailure = await verifyChatHandoffOrTurnstile()
    if (turnstileFailure) {
      return turnstileFailure
    }
  } else if (body.turnstileVerified !== true) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Turnstile verification failed',
      },
      { noindex: true },
    )
  }

  const resolvedMemoryCountry = resolveBuyerCountry(typedCountry, memoryMessage, request)
  const input: InquirySubmissionInput = {
    tenantId,
    idempotencyKey,
    entryKind,
    buyerName,
    buyerEmail,
    buyerPhone,
    companyName,
    message: resolvedMemoryCountry.message,
    productIds,
    requestedQuantity,
    turnstileVerified: true,
    honeypotValue,
    hasValidMxRecord: body.hasValidMxRecord,
    sourceIpForRateLimit: extractClientIpForRateLimit(request),
    resolvedCountryCode: resolvedMemoryCountry.code,
    utmSource,
    sourceSocialPostId,
    landingPath,
    syntheticProbe: body.syntheticProbe,
  }

  return submitAndRespondInquiry(runtime, tenantId, input)
}

async function handleFooterReport(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'Footer report persistence is not configured',
      },
      { noindex: true },
    )
  }

  const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
  const mediaType = extractMediaType(request.headers.get('content-type'))

  let category: string
  let submissionId: string

  if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    const fields = await parseFormFields(request, mediaType, maxJsonBodyBytes)
    category = requireFormString(fields, 'category')
    submissionId = requireFormString(fields, 'submissionId')
  } else if (mediaType === 'application/json') {
    const body = await parseJsonObjectBody(request, maxJsonBodyBytes)
    category = requireStringField(body, 'category')
    submissionId = requireStringField(body, 'submissionId')
  } else {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for footer report submission',
      },
      { noindex: true },
    )
  }

  // 严格仅传入可信主机解析得到的 tenantId/canonicalSiteUrl 与白名单字段，忽略载荷中任何伪造租户或目标站点
  const receipt = await acceptFooterReportInDb(pgEdge.edgeDb, { tenantId: site.tenantId, canonicalSiteUrl: site.canonicalSiteUrl }, { category, submissionId })
  // the form on the report page is sent by a browser, which asks for a page; API callers keep the JSON receipt
  if (mediaType !== 'application/json' && (request.headers.get('accept') ?? '').includes('text/html')) {
    return new Response(renderBuyerReportThanksHtml({ canonicalSiteUrl: site.canonicalSiteUrl, siteLanguage: site.siteLanguage }), {
      status: 202,
      headers: buildSafeResponseHeaders(undefined, { contentType: 'text/html; charset=utf-8', noindex: true, cacheControl: 'no-store' }),
    })
  }
  return jsonResponse(202, receipt, { noindex: true })
}

async function handleFooterReportFormPage(
  method: string,
  hostname: string,
  runtime: PlatformBackendRuntime,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  let canonicalSiteUrl: string
  let siteLanguage: string | undefined
  if (pgEdge) {
    const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
    canonicalSiteUrl = site.canonicalSiteUrl
    siteLanguage = site.siteLanguage
  } else {
    await resolveTenantIdByHost(runtime, hostname)
    canonicalSiteUrl = `https://${normalizeHostname(hostname)}/`
  }

  const html = renderBuyerReportFormHtml({
    canonicalSiteUrl,
    submissionId: randomUUID(),
    ...(siteLanguage ? { siteLanguage } : {}),
  })
  const headers = buildSafeResponseHeaders(undefined, {
    contentType: 'text/html; charset=utf-8',
    noindex: true,
    cacheControl: 'no-store',
  })
  return new Response(method === 'HEAD' ? null : html, { status: 200, headers })
}

async function handleDsarRequest(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'DSAR persistence is not configured',
      },
      { noindex: true },
    )
  }

  const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
  const mediaType = extractMediaType(request.headers.get('content-type'))

  let requestType: string
  let requesterEmail: string
  let idempotencyKey: string
  let jurisdiction: string | undefined
  let requesterName: string | undefined
  let details: string | undefined

  if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    const fields = await parseFormFields(request, mediaType, maxJsonBodyBytes)
    requestType = requireFormString(fields, 'requestType').toUpperCase()
    requesterEmail = requireFormString(fields, 'requesterEmail')
    idempotencyKey = requireFormString(fields, 'idempotencyKey')
    jurisdiction = optionalFormString(fields, 'jurisdiction')?.toUpperCase()
    requesterName = optionalFormString(fields, 'requesterName')
    details = optionalFormString(fields, 'details')
  } else if (mediaType === 'application/json') {
    const body = await parseJsonObjectBody(request, maxJsonBodyBytes)
    requestType = requireStringField(body, 'requestType').toUpperCase()
    requesterEmail = requireStringField(body, 'requesterEmail')
    idempotencyKey = requireStringField(body, 'idempotencyKey')
    jurisdiction = optionalStringField(body, 'jurisdiction')?.toUpperCase()
    requesterName = optionalStringField(body, 'requesterName')
    details = optionalStringField(body, 'details')
  } else {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for DSAR submission',
      },
      { noindex: true },
    )
  }

  if (!VALID_DSAR_REQUEST_TYPES.has(requestType)) {
    throw new AppError('validation_failed', 'Unsupported DSAR requestType')
  }
  if (!BASIC_EMAIL_RE.test(requesterEmail) || requesterEmail.length > 320) {
    throw new AppError('validation_failed', 'requesterEmail must be a valid email address')
  }
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError('validation_failed', 'idempotencyKey must be 16-128 characters of [A-Za-z0-9_.:-]')
  }
  if (jurisdiction !== undefined && !ISO2_COUNTRY_RE.test(jurisdiction)) {
    throw new AppError('validation_failed', 'jurisdiction must be an ISO-3166 alpha-2 code')
  }
  if (requesterName !== undefined && requesterName.length > 200) {
    throw new AppError('validation_failed', 'requesterName exceeds 200 characters')
  }
  if (details !== undefined && details.length > 5000) {
    throw new AppError('validation_failed', 'details exceeds 5000 characters')
  }

  // I5-04: the form mails the address typed into it, so it is limited like the inquiry form, on a counter of its own
  const rateLimited = checkPgPublicInquiryRateLimit(runtime, `dsar:${site.tenantId}`, request, idempotencyKey, Date.now())
  if (rateLimited) return rateLimited

  try {
    await pgEdge.edgeDb.asPublic({ tenantId: site.tenantId }, async (tx) => {
      await tx.query(
        `INSERT INTO public.data_subject_request (
           tenant_id,
           request_type,
           subject_kind,
           jurisdiction,
           requester_name,
           requester_email,
           details,
           idempotency_key
         ) VALUES ($1, $2, 'BUYER', $3, $4, $5, $6, $7)`,
        [site.tenantId, requestType, jurisdiction ?? null, requesterName ?? null, requesterEmail, details ?? null, idempotencyKey],
      )
    })
  } catch (err) {
    if (readPgErrorCode(err) !== '23505') {
      throw err
    }
  }
  void sendDsarAck(pgEdge.edgeDb, site.tenantId, idempotencyKey, request.headers.get('accept-language'))

  return jsonResponse(202, { accepted: true }, { noindex: true })
}

async function handleSubscribe(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'Subscription persistence is not configured',
      },
      { noindex: true },
    )
  }

  const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
  const mediaType = extractMediaType(request.headers.get('content-type'))

  let email: string
  let consentValue: string | boolean
  let buyerName: string | undefined
  let landingPath: string | undefined
  let utmSource: string | undefined
  let providedKey: string | undefined

  if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    const fields = await parseFormFields(request, mediaType, maxJsonBodyBytes)
    email = requireFormString(fields, 'email')
    const rawConsent = fields.get('marketing_consent')?.trim().toLowerCase()
    if (!rawConsent || !EXPLICIT_CONSENT_VALUES.has(rawConsent)) {
      throw new AppError('validation_failed', 'Explicit marketing_consent is required')
    }
    consentValue = rawConsent
    buyerName = optionalFormString(fields, 'name')
    landingPath = optionalFormString(fields, 'landingPath')
    utmSource = optionalFormString(fields, 'utmSource')
    providedKey = optionalFormString(fields, 'idempotencyKey')
  } else if (mediaType === 'application/json') {
    const body = await parseJsonObjectBody(request, maxJsonBodyBytes)
    email = requireStringField(body, 'email')
    const rawConsent = body.marketing_consent ?? body.marketingConsent
    const consentOk = rawConsent === true || (typeof rawConsent === 'string' && EXPLICIT_CONSENT_VALUES.has(rawConsent.trim().toLowerCase()))
    if (!consentOk) {
      throw new AppError('validation_failed', 'Explicit marketing_consent is required')
    }
    consentValue = rawConsent === true ? true : String(rawConsent).trim().toLowerCase()
    buyerName = optionalStringField(body, 'name') ?? optionalStringField(body, 'buyerName')
    landingPath = optionalStringField(body, 'landingPath')
    utmSource = optionalStringField(body, 'utmSource')
    providedKey = optionalStringField(body, 'idempotencyKey')
  } else {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for subscription submission',
      },
      { noindex: true },
    )
  }

  if (!BASIC_EMAIL_RE.test(email) || email.length > 320) {
    throw new AppError('validation_failed', 'email must be a valid email address')
  }

  let idempotencyKey: string
  if (providedKey !== undefined) {
    if (!IDEMPOTENCY_KEY_RE.test(providedKey)) {
      throw new AppError('validation_failed', 'idempotencyKey must be 16-128 characters of [A-Za-z0-9_.:-]')
    }
    idempotencyKey = providedKey
  } else {
    const emailDigest = createHash('sha256').update(`${site.tenantId}:${email.toLowerCase()}`).digest('hex').slice(0, 32)
    idempotencyKey = `sub-${emailDigest}`
  }

  const rawCountry = extractCountryCode(request)
  const buyerCountry = rawCountry && ISO2_COUNTRY_RE.test(rawCountry) ? rawCountry : null

  const subAttribution = resolvePublicInquiryAttribution({
    explicitLandingPath: landingPath,
    explicitUtmFields: { utm_source: utmSource },
    request,
    expectedHostname: hostname,
    canonicalSiteUrl: site.canonicalSiteUrl,
  })

  const submission: PublicInquirySubmission = {
    idempotencyKey,
    message: 'Newsletter subscription request',
    consent: { explicit: true, marketing: true, source: 'storefront_subscribe', value: consentValue },
    buyerName: buyerName ?? null,
    buyerEmail: email,
    buyerCountry,
    subject: 'Newsletter Subscription',
    landingUrl: subAttribution.landingUrl,
    utm: subAttribution.utm,
    intakeSignals: { entryKind: 'SUBSCRIBE', marketingConsent: true, releaseId: site.releaseId },
  }

  const receipt = await acceptPublicInquiryInDb(pgEdge.edgeDb, { tenantId: site.tenantId, siteId: site.siteId }, submission)
  return jsonResponse(202, receipt, { noindex: true })
}

async function handleWireSlipSubmission(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(
      503,
      {
        code: 'service_unavailable',
        message: 'Wire transfer slip persistence is not configured',
      },
      { noindex: true },
    )
  }

  const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
  const mediaType = extractMediaType(request.headers.get('content-type'))

  let buyerQuoteCode: string | undefined
  let paymentRequestId: string
  let currency: string
  let amountMinor: number
  let slipStorageKey: string
  let slipSha256: string
  let slipMimeType: string
  let slipSizeBytes: number
  let payerReference: string | undefined
  let paidOn: string | undefined

  if (mediaType === 'application/json') {
    const body = await parseJsonObjectBody(request, maxJsonBodyBytes)
    buyerQuoteCode = optionalStringField(body, 'buyerToken')
    paymentRequestId = requireStringField(body, 'paymentRequestId')
    currency = requireStringField(body, 'currency').toUpperCase()
    amountMinor = parsePositiveInt(body.amountMinor, 'amountMinor')
    slipStorageKey = requireStringField(body, 'slipStorageKey')
    slipSha256 = requireStringField(body, 'slipSha256').toLowerCase()
    slipMimeType = requireStringField(body, 'slipMimeType').toLowerCase()
    slipSizeBytes = parsePositiveInt(body.slipSizeBytes, 'slipSizeBytes', MAX_SLIP_SIZE_BYTES)
    payerReference = optionalStringField(body, 'payerReference')
    paidOn = optionalStringField(body, 'paidOn')
  } else if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    const fields = await parseFormFields(request, mediaType, maxJsonBodyBytes)
    buyerQuoteCode = optionalFormString(fields, 'buyerToken')
    paymentRequestId = requireFormString(fields, 'paymentRequestId')
    currency = requireFormString(fields, 'currency').toUpperCase()
    amountMinor = parsePositiveInt(fields.get('amountMinor'), 'amountMinor')
    slipStorageKey = requireFormString(fields, 'slipStorageKey')
    slipSha256 = requireFormString(fields, 'slipSha256').toLowerCase()
    slipMimeType = requireFormString(fields, 'slipMimeType').toLowerCase()
    slipSizeBytes = parsePositiveInt(fields.get('slipSizeBytes'), 'slipSizeBytes', MAX_SLIP_SIZE_BYTES)
    payerReference = optionalFormString(fields, 'payerReference')
    paidOn = optionalFormString(fields, 'paidOn')
  } else {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for wire slip submission',
      },
      { noindex: true },
    )
  }

  if (!buyerQuoteCode || buyerQuoteCode.length < 20 || buyerQuoteCode.length > 256) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Valid buyer quote token is required',
      },
      { noindex: true },
    )
  }
  if (!UUID_RE.test(paymentRequestId)) {
    throw new AppError('validation_failed', 'paymentRequestId must be a valid UUID')
  }
  if (!CURRENCY_RE.test(currency)) {
    throw new AppError('validation_failed', 'currency must be a 3-letter ISO-4217 code')
  }
  if (slipStorageKey.length > 1024) {
    throw new AppError('validation_failed', 'slipStorageKey exceeds 1024 characters')
  }
  if (!SHA256_HEX_RE.test(slipSha256)) {
    throw new AppError('validation_failed', 'slipSha256 must be a 64-character lowercase hex digest')
  }
  if (!ALLOWED_SLIP_MIME_TYPES.has(slipMimeType)) {
    throw new AppError('validation_failed', 'Unsupported slipMimeType')
  }
  if (payerReference !== undefined && payerReference.length > 140) {
    throw new AppError('validation_failed', 'payerReference exceeds 140 characters')
  }
  if (paidOn !== undefined && !ISO_DATE_RE.test(paidOn)) {
    throw new AppError('validation_failed', 'paidOn must match YYYY-MM-DD')
  }

  try {
    await pgEdge.edgeDb.asPublic({ tenantId: site.tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [buyerQuoteCode])
      await tx.query(
        `INSERT INTO public.bank_transfer_claim (
           tenant_id,
           payment_request_id,
           currency,
           amount_minor,
           payer_reference,
           paid_on,
           slip_storage_key,
           slip_sha256,
           slip_mime_type,
           slip_size_bytes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          site.tenantId,
          paymentRequestId,
          currency,
          amountMinor,
          payerReference ?? null,
          paidOn ?? null,
          slipStorageKey,
          slipSha256,
          slipMimeType,
          slipSizeBytes,
        ],
      )
    })
  } catch (err) {
    const pgCode = readPgErrorCode(err)
    if (pgCode === '23505') {
      return jsonResponse(202, { accepted: true }, { noindex: true })
    }
    if (pgCode === 'E3003') {
      return jsonResponse(409, { code: 'slip_limit', message: 'Three slips are already waiting for the seller to check' }, { noindex: true })
    }
    if (pgCode === '42501') {
      return jsonResponse(
        403,
        {
          code: 'forbidden',
          message: 'Wire transfer claim rejected for payment request',
        },
        { noindex: true },
      )
    }
    if (pgCode === '23503') {
      return jsonResponse(
        404,
        {
          code: 'not_found',
          message: 'Payment request not found',
        },
        { noindex: true },
      )
    }
    if (pgCode === '22007' || pgCode === '22008') {
      throw new AppError('validation_failed', 'paidOn must be a valid calendar date')
    }
    throw err
  }

  return jsonResponse(202, { accepted: true }, { noindex: true })
}

async function handlePageview(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  const pathname = optionalStringField(body, 'pathname') ?? '/'
  const referrerHost = optionalStringField(body, 'referrerHost')
  const utmSource = optionalStringField(body, 'utmSource') ?? optionalStringField(body, 'utm_source')
  const utmMedium = optionalStringField(body, 'utmMedium') ?? optionalStringField(body, 'utm_medium')
  const utmCampaign = optionalStringField(body, 'utmCampaign') ?? optionalStringField(body, 'utm_campaign')
  const socialPostId = optionalStringField(body, 'socialPostId')
  const countryCode = optionalStringField(body, 'countryCode') ?? extractCountryCode(request) ?? undefined

  const visitResult = runtime.growthOps.recordStorefrontVisit({
    tenantId,
    pathname,
    userAgent: request.headers.get('user-agent') ?? '',
    referrerHost,
    utmCampaign,
    socialPostId,
    countryCode,
  })

  if (pgEdge && visitResult.counted) {
    void recordPublicStorefrontPageviewInDb(pgEdge.edgeDb, {
      tenantId,
      siteId: null,
      pagePath: pathname,
      referrer: referrerHost ?? request.headers.get('referer'),
      searchParams: {
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
      },
    }).catch(() => {})
  }

  return jsonResponse(
    200,
    {
      ok: true,
      counted: visitResult.counted,
    },
    { noindex: true },
  )
}

const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

/** The visitor's random key from the widget; only its hash is stored. */
const chatKeyHash = (sessionId: string | undefined) => (sessionId && sessionId.length >= 16 && sessionId.length <= 200 ? sha256Hex(sessionId) : null)

/** The stored chat opens only with both Turnstile keys: the secret (a live verifier) and the site key (the widget). */
const chatBotCheckReady = (runtime: PlatformBackendRuntime, pgEdge: StorefrontPgEdgeConfig) =>
  runtime.adapters?.turnstile?.sandbox === false && Boolean(pgEdge.turnstileSiteKey)

const CHAT_CLOSED = { code: 'service_unavailable', message: 'Chat is not available on this site' }

/**
 * Facts the automatic answer may quote, read from the published page the buyer is on. The browser's own copy is not
 * trusted once the exchange is stored: the merchant reads it as what their site said.
 */
async function publishedPageFacts(runtime: PlatformBackendRuntime, hostname: string, pagePath: string): Promise<readonly string[]> {
  const pointer = await runtime.adapters.edgeKv.resolveHost(normalizeHostname(hostname))
  if (!pointer?.storagePrefix) return []
  const prefix = pointer.storagePrefix.replace(/\/+$/, '')
  const dir = /^\/(?:[A-Za-z0-9_-]+\/)*$/.test(pagePath) ? pagePath : '/'
  const page = await runtime.adapters.storage.getObject({ tenantId: pointer.tenantId, path: `${prefix}${dir}index.html` })
  if (!page) return []
  const attr = /data-published-facts="([^"]*)"/.exec(Buffer.from(page.body).toString('utf8'))?.[1]
  if (!attr) return []
  const json = attr
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  const parsed: unknown = JSON.parse(json)
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
}

/** The product a published page is about, as the live release itself names it; the browser's word is never taken for it. */
function publishedPageProduct(runtime: PlatformBackendRuntime): NonNullable<StorefrontPgEdgeConfig['resolveProductContext']> {
  return async ({ tenantId, releaseId, landingPath }) => {
    const dir = `${landingPath.replace(/\/+$/, '')}/`
    if (!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(dir)) return null
    const page = await runtime.adapters.storage.getObject({ tenantId, path: `releases/${tenantId}/${releaseId}${dir}index.html` })
    const productId = page && /data-page-product="([^"]*)"/.exec(Buffer.from(page.body).toString('utf8'))?.[1]
    return productId ? { productId } : null
  }
}

async function readChatHistory(pgEdge: StorefrontPgEdgeConfig, tenantId: string, keyHash: string) {
  return pgEdge.edgeDb.asPublic({ tenantId }, async (tx) => {
    const res = await tx.query<{ id: string; sender_type: string; body: string }>('SELECT id::text AS id, sender_type, body FROM d5_chat_visitor_history($1)', [
      keyHash,
    ])
    return res.rows.map((row) => ({ id: row.id, from: row.sender_type === 'BUYER' ? 'visitor' : row.sender_type === 'AI' ? 'ai' : 'team', text: row.body }))
  })
}

async function handleChat(
  request: Request,
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  nowMs: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  const site = pgEdge ? await resolvePublishedSiteByHost(runtime, hostname, pgEdge) : null
  const tenantId = site ? site.tenantId : await resolveTenantIdByHost(runtime, hostname)
  if (!verifySameOriginRequest(request, url, hostname)) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Cross-origin chat request rejected',
      },
      { noindex: true },
    )
  }
  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  const sessionId = requireStringField(body, 'sessionId')
  const keyHash = chatKeyHash(sessionId)

  // The widget asks for new messages (the team's replies) with the same key it chats with
  if (body.action === 'history') {
    const messages = pgEdge && keyHash ? await readChatHistory(pgEdge, tenantId, keyHash) : []
    return jsonResponse(200, { messages }, { noindex: true })
  }

  const visitorMessage = requireStringField(body, 'visitorMessage')

  let publishedFactsSummary: readonly string[] = []
  if (body.publishedFactsSummary !== undefined) {
    if (!Array.isArray(body.publishedFactsSummary) || !body.publishedFactsSummary.every((item) => typeof item === 'string')) {
      throw new AppError('invalid_input', 'publishedFactsSummary must be an array of strings')
    }
    publishedFactsSummary = body.publishedFactsSummary
  }

  if (body.dailyChatBudgetExhausted !== undefined && typeof body.dailyChatBudgetExhausted !== 'boolean') {
    throw new AppError('invalid_input', 'dailyChatBudgetExhausted must be a boolean')
  }

  const pagePath = optionalStringField(body, 'pagePath') ?? '/'
  if (pgEdge) {
    if (!chatBotCheckReady(runtime, pgEdge)) return jsonResponse(503, CHAT_CLOSED, { noindex: true })
    // A new conversation takes a bot check: otherwise made-up visitor keys fill the workspace's hourly allowance
    if (keyHash && (await readChatHistory(pgEdge, tenantId, keyHash)).length === 0) {
      const answer = optionalStringField(body, 'cf-turnstile-response')
      const failure = await verifyServerTurnstileToken(runtime, tenantId, answer, 'chat_start')
      if (failure) return failure
    }
    publishedFactsSummary = await publishedPageFacts(runtime, hostname, pagePath)
  }

  const lang = /^\/zh-(cn|tw)\//i.test(pagePath) || /^zh-(cn|tw)$/i.test(optionalStringField(body, 'locale') ?? '') ? 'zh' : 'en'
  const traditional = /^\/zh-tw\//i.test(pagePath) || /^zh-tw$/i.test(optionalStringField(body, 'locale') ?? '')
  const replyLocale = traditional ? 'zh-TW' : lang

  const reply = await runtime.crmInquiries.handleStorefrontChatTurn({
    tenantId,
    sessionId,
    visitorMessage,
    publishedFactsSummary,
    dailyChatBudgetExhausted: body.dailyChatBudgetExhausted,
    locale: replyLocale,
  })

  let answer: Record<string, unknown> = { ...reply }
  if (pgEdge && keyHash) {
    const outcome = await pgEdge.edgeDb.asPublic({ tenantId }, async (tx) => {
      const res = await tx.query<{ outcome: string }>('SELECT d5_chat_visitor_say($1::uuid, $2, $3, $4, $5, $6) AS outcome', [
        site?.siteId ?? null,
        keyHash,
        visitorMessage,
        reply.replyText,
        STOREFRONT_CHAT_REPLIES[replyLocale].disclosure,
        lang,
      ])
      return res.rows[0]?.outcome
    })
    if (outcome === 'LIMIT') {
      return jsonResponse(429, { code: 'rate_limited', message: 'Too many chat messages, try again later' }, { noindex: true })
    }
    // A person has taken the conversation over: stored, and no automatic answer
    if (outcome === 'HUMAN') answer = { ...reply, mode: 'HANDOFF_TO_COLLEAGUE', replyText: '' }
    if (outcome !== 'OFF') answer.stored = true
  }

  // No stored conversation (chat switched off), no hand-off token
  if ((!pgEdge || answer.stored === true) && (answer.mode === 'LEAD_CAPTURE_PROMPT' || answer.mode === 'BUDGET_DEGRADED_LEAVE_MESSAGE')) {
    const handoffProof = issueChatLeadHandoffToken(runtime, {
      tenantId,
      hostname,
      sessionId,
      nowMs,
    })
    return jsonResponse(200, { ...answer, leadHandoffToken: handoffProof }, { noindex: true })
  }

  return jsonResponse(200, answer, { noindex: true })
}

async function resolveQuoteSite(hostname: string, runtime: PlatformBackendRuntime, pgEdge: StorefrontPgEdgeConfig) {
  const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
  if (typeof runtime.siteEngine?.handleStorefrontRequest === 'function') {
    const probe = await runtime.siteEngine.handleStorefrontRequest({
      method: 'HEAD',
      hostname,
      pathname: '/',
    })
    if (probe.status === 451 || probe.status === 503 || probe.status === 403) {
      throw new AppError('not_found', 'Quote not found for this storefront')
    }
  }
  return site
}

/** Buyer answers to a quote: POST /_api/quote/<token>/view records the first view, /accept accepts it. */
async function handleQuoteResponse(
  request: Request,
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  buyerQuoteCode: string,
  action: 'view' | 'accept',
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(503, { code: 'service_unavailable', message: 'Quote persistence is not configured' }, { noindex: true })
  }
  const site = await resolveQuoteSite(hostname, runtime, pgEdge)
  if (!verifySameOriginRequest(request, url, hostname)) {
    return jsonResponse(403, { code: 'forbidden', message: 'Cross-origin quote request rejected' }, { noindex: true })
  }
  const target = { tenantId: site.tenantId, siteId: site.siteId, hostname }
  if (action === 'view') {
    return jsonResponse(200, await recordPublicQuoteViewInDb(pgEdge.edgeDb, target, buyerQuoteCode), { noindex: true })
  }
  if (extractMediaType(request.headers.get('content-type')) !== 'application/json') {
    return jsonResponse(415, { code: 'invalid_input', message: 'Content-Type must be application/json' }, { noindex: true })
  }
  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)
  const acceptedByName = requireStringField(body, 'acceptedByName')
  const revision = body.revision
  if (acceptedByName.length > 120) {
    throw new AppError('validation_failed', 'acceptedByName exceeds 120 characters')
  }
  if (typeof revision !== 'number' || !Number.isInteger(revision)) {
    throw new AppError('invalid_input', 'revision must be an integer')
  }
  const receipt = await acceptPublicQuoteInDb(pgEdge.edgeDb, target, buyerQuoteCode, { acceptedByName, revision })
  return jsonResponse(200, receipt, { noindex: true })
}

/** E1-06: GET /_api/quote/<token>/messages lists what was written on this quote; POST { body } adds one. */
async function handleQuoteMessages(
  request: Request,
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  buyerQuoteCode: string,
  nowMs: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  if (!pgEdge) {
    return jsonResponse(503, { code: 'service_unavailable', message: 'Quote persistence is not configured' }, { noindex: true })
  }
  const site = await resolveQuoteSite(hostname, runtime, pgEdge)
  const target = { tenantId: site.tenantId, siteId: site.siteId, hostname }
  if (request.method.toUpperCase() === 'GET') {
    return jsonResponse(200, await listPublicQuoteMessagesInDb(pgEdge.edgeDb, target, buyerQuoteCode), { noindex: true })
  }
  if (!verifySameOriginRequest(request, url, hostname)) {
    return jsonResponse(403, { code: 'forbidden', message: 'Cross-origin quote request rejected' }, { noindex: true })
  }
  if (extractMediaType(request.headers.get('content-type')) !== 'application/json') {
    return jsonResponse(415, { code: 'invalid_input', message: 'Content-Type must be application/json' }, { noindex: true })
  }
  const message = requireStringField(await parseJsonObjectBody(request, maxJsonBodyBytes), 'body').trim()
  if (message.length === 0 || message.length > 2000) {
    throw new AppError('validation_failed', 'body must be 1 to 2000 characters')
  }
  // Limited like the inquiry form, on a counter of its own; every message counts
  const limited = checkPgPublicInquiryRateLimit(runtime, `quote-message:${site.tenantId}`, request, randomUUID(), nowMs)
  if (limited) return limited
  return jsonResponse(201, await postPublicQuoteMessageInDb(pgEdge.edgeDb, target, buyerQuoteCode, message), { noindex: true })
}

async function handleQuoteView(pathname: string, hostname: string, runtime: PlatformBackendRuntime, pgEdge?: StorefrontPgEdgeConfig): Promise<Response> {
  const buyerViewCode = decodeSingleSegment(pathname, '/_api/quote/')
  if (pgEdge) {
    const site = await resolveQuoteSite(hostname, runtime, pgEdge)
    const quote = await readPublicQuoteByTokenInDb(
      pgEdge.edgeDb,
      {
        tenantId: site.tenantId,
        siteId: site.siteId,
        hostname,
      },
      buyerViewCode,
    )
    return jsonResponse(200, quote, { noindex: true })
  }
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const quote = runtime.tradePayments.viewQuoteByBuyerToken(buyerViewCode)
  if (quote.tenantId !== tenantId) {
    throw new AppError('not_found', 'Quote not found for this storefront')
  }
  return jsonResponse(200, quote, { noindex: true })
}

async function handleInvoiceVerify(pathname: string, hostname: string, runtime: PlatformBackendRuntime, pgEdge?: StorefrontPgEdgeConfig): Promise<Response> {
  const qrCode = decodeSingleSegment(pathname, '/_api/invoice-verify/')
  if (pgEdge) {
    const site = await resolveQuoteSite(hostname, runtime, pgEdge)
    try {
      const quote = await readPublicQuoteByTokenInDb(
        pgEdge.edgeDb,
        {
          tenantId: site.tenantId,
          siteId: site.siteId,
          hostname,
        },
        qrCode,
      )
      const bankTransferReq = quote.paymentRequests.find((pr) => pr.method === 'BANK_TRANSFER' && pr.transferReference)
      return jsonResponse(
        200,
        {
          valid: true,
          quoteNumber: quote.quoteNumber,
          beneficiaryName: quote.sellerLegalName ?? undefined,
          maskedAccountDisplay: bankTransferReq?.transferReference ?? undefined,
          currency: quote.currency,
          totalMinor: quote.totalMinor,
          contentSha256: quote.contentSha256,
        },
        { noindex: true },
      )
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') {
        return jsonResponse(200, { valid: false }, { noindex: true })
      }
      throw err
    }
  }
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const probeQuote = (() => {
    try {
      return runtime.tradePayments.viewQuoteByBuyerToken(qrCode)
    } catch {
      return null
    }
  })()
  if (probeQuote && probeQuote.tenantId !== tenantId) {
    return jsonResponse(200, { valid: false }, { noindex: true })
  }
  const result = runtime.tradePayments.verifyInvoiceQrToken(qrCode)
  return jsonResponse(200, result, { noindex: true })
}

export async function handleApiRequest(ctx: {
  readonly request: Request
  readonly url: URL
  readonly hostname: string
  readonly runtime: PlatformBackendRuntime
  readonly maxJsonBodyBytes: number
  readonly nowMs?: number
  readonly pgEdge?: StorefrontPgEdgeConfig
  readonly firstPartyPageviewBeacon?: FirstPartyPageviewBeaconConfig
}): Promise<Response> {
  const { request, url, hostname, runtime, maxJsonBodyBytes, pgEdge, firstPartyPageviewBeacon } = ctx
  const currentNowMs = ctx.nowMs ?? Date.now()
  const method = request.method.toUpperCase()
  const pathname = url.pathname

  if (pathname === '/_api/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return jsonResponse(200, { ok: true }, { noindex: true })
  }

  if (pathname === '/_api/inquiry') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleInquiry(request, url, hostname, runtime, maxJsonBodyBytes, currentNowMs, pgEdge)
  }

  if (pathname === '/_api/report') {
    if (method === 'GET' || method === 'HEAD') {
      return handleFooterReportFormPage(method, hostname, runtime, pgEdge)
    }
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleFooterReport(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === '/_api/dsar') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleDsarRequest(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === '/_api/subscribe') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleSubscribe(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === WIRE_SLIP_FILE_PATH) {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    if (!pgEdge) return jsonResponse(503, { code: 'service_unavailable' }, { noindex: true })
    const site = await resolvePublishedSiteByHost(runtime, hostname, pgEdge)
    return handleWireSlipUpload(request, pgEdge.edgeDb, site.tenantId)
  }

  if (pathname === '/_api/payments/wire-slip') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleWireSlipSubmission(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === FIRST_PARTY_PAGEVIEW_BEACON_PATH) {
    return handleFirstPartyPageviewBeacon({
      request,
      url,
      hostname,
      runtime,
      maxJsonBodyBytes,
      beaconConfig: firstPartyPageviewBeacon,
    })
  }

  if (pathname === '/_api/pageview') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handlePageview(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === '/_api/chat') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleChat(request, url, hostname, runtime, maxJsonBodyBytes, currentNowMs, pgEdge)
  }

  if (pathname.startsWith('/_api/quote/')) {
    const messages = /^\/_api\/quote\/([^/]+)\/messages$/.exec(pathname)
    if (messages) {
      if (method !== 'GET' && method !== 'POST') {
        return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
      }
      const code = decodeSingleSegment(`/${messages[1]}`, '/')
      return handleQuoteMessages(request, url, hostname, runtime, maxJsonBodyBytes, code, currentNowMs, pgEdge)
    }
    const response = /^\/_api\/quote\/([^/]+)\/(view|accept)$/.exec(pathname)
    if (response) {
      if (method !== 'POST') {
        return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
      }
      const buyerQuoteCode = decodeSingleSegment(`/${response[1]}`, '/')
      return handleQuoteResponse(request, url, hostname, runtime, maxJsonBodyBytes, buyerQuoteCode, response[2] as 'view' | 'accept', pgEdge)
    }
    if (method !== 'GET') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleQuoteView(pathname, hostname, runtime, pgEdge)
  }

  if (pathname.startsWith('/_api/invoice-verify/')) {
    if (method !== 'GET') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleInvoiceVerify(pathname, hostname, runtime, pgEdge)
  }

  return jsonResponse(404, { code: 'not_found', message: 'API route not found' }, { noindex: true })
}
