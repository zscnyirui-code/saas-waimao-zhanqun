// 同域 /_api/* 买家侧 REST 接口（健康检查、询盘提交、页脚举报、无 Cookie 统计、AI 客服对话、报价只读查看、形式发票验真）。

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { InquirySubmissionInput } from '@platform/crm-inquiries'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { acceptFooterReportInDb } from '../../../packages/db-repositories/src/footer-report-intake.ts'
import { acceptPublicInquiryInDb, type PublicInquirySubmission } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { jsonResponse, normalizeHostname, parseJsonObjectBody, readBoundedBytes } from './http.ts'
import type { ResolvedPublishedSiteTarget, StorefrontPgEdgeConfig } from './types.ts'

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
const EXPLICIT_CONSENT_VALUES = new Set(['on', 'true', '1'])
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const POSITIVE_NUMBER_RE = /^\d+(?:\.\d+)?$/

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

function extractClientIpForRateLimit(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp
  const xff = request.headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }
  return '0.0.0.0'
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
): Promise<ResolvedPublishedSiteTarget> {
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

  const defaultTarget: ResolvedPublishedSiteTarget = {
    tenantId: pointer.tenantId,
    siteId: null,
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
    tenantId: resolved.tenantId,
    siteId: resolved.siteId ?? null,
    releaseId: resolved.releaseId,
    canonicalSiteUrl: resolved.canonicalSiteUrl || defaultTarget.canonicalSiteUrl,
  }
}

function buildLandingUrl(canonicalSiteUrl: string, landingPath?: string): string | undefined {
  if (!landingPath) return undefined
  if (landingPath.startsWith('/')) {
    return `${canonicalSiteUrl.replace(/\/+$/, '')}${landingPath}`
  }
  return undefined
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
  runtime: PlatformBackendRuntime,
  mediaType: 'application/x-www-form-urlencoded' | 'multipart/form-data',
  maxBytes: number,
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

  // 同意不可推断：必须显式提供且为勾选确认值
  const rawConsent = fields.get('consent')?.trim().toLowerCase()
  if (!rawConsent || !EXPLICIT_CONSENT_VALUES.has(rawConsent)) {
    throw new AppError('validation_failed', 'Explicit consent is required')
  }

  const buyerName = requireFormString(fields, 'name')
  const buyerEmail = requireFormString(fields, 'email')
  if (!BASIC_EMAIL_RE.test(buyerEmail)) {
    throw new AppError('validation_failed', 'email must be a valid email address')
  }
  const baseMessage = requireFormString(fields, 'message')
  const subject = optionalFormString(fields, 'subject')
  const message = subject ? `Subject: ${subject}\n\n${baseMessage}` : baseMessage

  const buyerPhone = optionalFormString(fields, 'phone')
  const companyName = optionalFormString(fields, 'company')
  const honeypotValue = optionalFormString(fields, 'honeypot') ?? optionalFormString(fields, 'honeypotValue')
  const landingPath = optionalFormString(fields, 'landingPath')
  const utmSource = optionalFormString(fields, 'utmSource')
  const idempotencyKey = optionalFormString(fields, 'idempotencyKey') ?? `form-${randomUUID()}`

  let requestedQuantity: number | undefined
  const rawQuantity = optionalFormString(fields, 'quantity')
  if (rawQuantity !== undefined) {
    if (!POSITIVE_NUMBER_RE.test(rawQuantity)) {
      throw new AppError('validation_failed', 'quantity must be a positive finite number')
    }
    const parsedQuantity = Number(rawQuantity)
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      throw new AppError('validation_failed', 'quantity must be a positive finite number')
    }
    requestedQuantity = parsedQuantity
  }

  // D1-04：表单传输只信任服务端 Turnstile 验证结果，绝不采信客户端 turnstileVerified 声明；验证不可用时保持拒绝
  const turnstileToken = optionalFormString(fields, 'cf-turnstile-response') ?? optionalFormString(fields, 'turnstileToken')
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
      remoteAction: 'inquiry_form',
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

  if (pgTarget) {
    // 蜜罐触发时静默吞掉机器人请求，不污染真库并维持非识别回执
    if (honeypotValue) {
      return jsonResponse(202, { accepted: true }, { noindex: true })
    }
    const rawCountry = extractCountryCode(request)
    const buyerCountry = rawCountry && /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null
    const submission: PublicInquirySubmission = {
      idempotencyKey,
      message: baseMessage,
      consent: { explicit: true, source: 'storefront_form', value: rawConsent },
      buyerName,
      buyerEmail,
      buyerPhone: buyerPhone ?? null,
      buyerCompany: companyName ?? null,
      buyerCountry,
      subject: subject ?? null,
      landingUrl: buildLandingUrl(pgTarget.site.canonicalSiteUrl, landingPath) ?? null,
      utm: utmSource ? { source: utmSource } : undefined,
      intakeSignals:
        requestedQuantity !== undefined
          ? { entryKind: 'CONTACT_FORM', requestedQuantity, releaseId: pgTarget.site.releaseId }
          : { entryKind: 'CONTACT_FORM', releaseId: pgTarget.site.releaseId },
    }
    const receipt = await acceptPublicInquiryInDb(pgTarget.pgEdge.edgeDb, { tenantId: pgTarget.site.tenantId, siteId: pgTarget.site.siteId }, submission)
    return jsonResponse(202, receipt, { noindex: true })
  }

  const input: InquirySubmissionInput = {
    tenantId,
    idempotencyKey,
    entryKind: 'CONTACT_FORM',
    buyerName,
    buyerEmail,
    buyerPhone,
    companyName,
    message,
    requestedQuantity,
    turnstileVerified: true,
    honeypotValue,
    sourceIpForRateLimit: extractClientIpForRateLimit(request),
    resolvedCountryCode: extractCountryCode(request),
    utmSource,
    landingPath,
  }

  return submitAndRespondInquiry(runtime, tenantId, input)
}

async function handleInquiry(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  pgEdge?: StorefrontPgEdgeConfig,
): Promise<Response> {
  const resolvedSite = pgEdge ? await resolvePublishedSiteByHost(runtime, hostname, pgEdge) : null
  const tenantId = resolvedSite ? resolvedSite.tenantId : await resolveTenantIdByHost(runtime, hostname)
  const mediaType = extractMediaType(request.headers.get('content-type'))

  if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    return handleFormInquiry(request, tenantId, runtime, mediaType, maxJsonBodyBytes, pgEdge && resolvedSite ? { pgEdge, site: resolvedSite } : undefined)
  }

  if (mediaType !== 'application/json') {
    return jsonResponse(
      415,
      {
        code: 'invalid_input',
        message: 'Unsupported Content-Type for inquiry submission',
      },
      { noindex: true },
    )
  }

  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  // D1-04：Turnstile 未通过的请求在网关直接拦截，不落库（亦完全忽略请求体伪造的 tenantId）
  if (body.turnstileVerified !== true) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Turnstile verification failed',
      },
      { noindex: true },
    )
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
      throw new AppError('validation_failed', 'requestedQuantity must be a finite number')
    }
    requestedQuantity = body.requestedQuantity
  }

  if (body.hasValidMxRecord !== undefined && typeof body.hasValidMxRecord !== 'boolean') {
    throw new AppError('invalid_input', 'hasValidMxRecord must be a boolean')
  }
  if (body.syntheticProbe !== undefined && typeof body.syntheticProbe !== 'boolean') {
    throw new AppError('invalid_input', 'syntheticProbe must be a boolean')
  }

  const idempotencyKey = requireStringField(body, 'idempotencyKey')
  const buyerName = requireStringField(body, 'buyerName')
  const buyerEmail = requireStringField(body, 'buyerEmail')
  const buyerPhone = optionalStringField(body, 'buyerPhone')
  const companyName = optionalStringField(body, 'companyName')
  const message = requireStringField(body, 'message')
  const honeypotValue = optionalStringField(body, 'honeypotValue')
  const utmSource = optionalStringField(body, 'utmSource')
  const sourceSocialPostId = optionalStringField(body, 'sourceSocialPostId')
  const landingPath = optionalStringField(body, 'landingPath')

  if (pgEdge && resolvedSite) {
    if (honeypotValue) {
      return jsonResponse(202, { accepted: true }, { noindex: true })
    }
    const rawConsent = body.consent
    const consent: Record<string, unknown> =
      rawConsent !== null && typeof rawConsent === 'object' && !Array.isArray(rawConsent)
        ? (rawConsent as Record<string, unknown>)
        : { explicit: true, source: 'storefront_json' }
    const rawCountry = extractCountryCode(request)
    const buyerCountry = rawCountry && /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null
    const submission: PublicInquirySubmission = {
      idempotencyKey,
      message,
      consent,
      buyerName,
      buyerEmail,
      buyerPhone: buyerPhone ?? null,
      buyerCompany: companyName ?? null,
      buyerCountry,
      subject: optionalStringField(body, 'subject') ?? null,
      landingUrl: buildLandingUrl(resolvedSite.canonicalSiteUrl, landingPath) ?? null,
      utm: utmSource ? { source: utmSource } : undefined,
      viewedProductIds: productIds,
      sourcePostId: sourceSocialPostId ?? null,
      isTest: body.syntheticProbe === true,
      intakeSignals:
        requestedQuantity !== undefined
          ? { entryKind, requestedQuantity, releaseId: resolvedSite.releaseId }
          : { entryKind, releaseId: resolvedSite.releaseId },
    }
    const receipt = await acceptPublicInquiryInDb(pgEdge.edgeDb, { tenantId: resolvedSite.tenantId, siteId: resolvedSite.siteId }, submission)
    return jsonResponse(202, receipt, { noindex: true })
  }

  const input: InquirySubmissionInput = {
    tenantId,
    idempotencyKey,
    entryKind,
    buyerName,
    buyerEmail,
    buyerPhone,
    companyName,
    message,
    productIds,
    requestedQuantity,
    turnstileVerified: true,
    honeypotValue,
    hasValidMxRecord: body.hasValidMxRecord,
    sourceIpForRateLimit: extractClientIpForRateLimit(request),
    resolvedCountryCode: extractCountryCode(request),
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
  return jsonResponse(202, receipt, { noindex: true })
}

async function handlePageview(request: Request, hostname: string, runtime: PlatformBackendRuntime, maxJsonBodyBytes: number): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  const pathname = optionalStringField(body, 'pathname') ?? '/'
  const referrerHost = optionalStringField(body, 'referrerHost')
  const utmCampaign = optionalStringField(body, 'utmCampaign')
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

  return jsonResponse(
    200,
    {
      ok: true,
      counted: visitResult.counted,
    },
    { noindex: true },
  )
}

async function handleChat(request: Request, hostname: string, runtime: PlatformBackendRuntime, maxJsonBodyBytes: number): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  const sessionId = requireStringField(body, 'sessionId')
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

  const reply = await runtime.crmInquiries.handleStorefrontChatTurn({
    tenantId,
    sessionId,
    visitorMessage,
    publishedFactsSummary,
    dailyChatBudgetExhausted: body.dailyChatBudgetExhausted,
  })

  return jsonResponse(200, reply, { noindex: true })
}

async function handleQuoteView(pathname: string, hostname: string, runtime: PlatformBackendRuntime): Promise<Response> {
  const buyerViewCode = decodeSingleSegment(pathname, '/_api/quote/')
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
  const quote = runtime.tradePayments.viewQuoteByBuyerToken(buyerViewCode)
  if (quote.tenantId !== tenantId) {
    throw new AppError('not_found', 'Quote not found for this storefront')
  }
  return jsonResponse(200, quote, { noindex: true })
}

async function handleInvoiceVerify(pathname: string, hostname: string, runtime: PlatformBackendRuntime): Promise<Response> {
  const qrCode = decodeSingleSegment(pathname, '/_api/invoice-verify/')
  await resolveTenantIdByHost(runtime, hostname)
  const result = runtime.tradePayments.verifyInvoiceQrToken(qrCode)
  return jsonResponse(200, result, { noindex: true })
}

export async function handleApiRequest(ctx: {
  readonly request: Request
  readonly url: URL
  readonly hostname: string
  readonly runtime: PlatformBackendRuntime
  readonly maxJsonBodyBytes: number
  readonly pgEdge?: StorefrontPgEdgeConfig
}): Promise<Response> {
  const { request, url, hostname, runtime, maxJsonBodyBytes, pgEdge } = ctx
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
    return handleInquiry(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === '/_api/report') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleFooterReport(request, hostname, runtime, maxJsonBodyBytes, pgEdge)
  }

  if (pathname === '/_api/pageview') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handlePageview(request, hostname, runtime, maxJsonBodyBytes)
  }

  if (pathname === '/_api/chat') {
    if (method !== 'POST') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleChat(request, hostname, runtime, maxJsonBodyBytes)
  }

  if (pathname.startsWith('/_api/quote/')) {
    if (method !== 'GET') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleQuoteView(pathname, hostname, runtime)
  }

  if (pathname.startsWith('/_api/invoice-verify/')) {
    if (method !== 'GET') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    return handleInvoiceVerify(pathname, hostname, runtime)
  }

  return jsonResponse(404, { code: 'not_found', message: 'API route not found' }, { noindex: true })
}
