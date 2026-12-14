// 同域 /_api/* 买家侧 REST 接口（健康检查、询盘提交、无 Cookie 统计、AI 客服对话、报价只读查看、形式发票验真）。

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { AppError } from '@platform/core'
import type { InquirySubmissionInput } from '@platform/crm-inquiries'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { jsonResponse, normalizeHostname, parseJsonObjectBody, readBoundedBytes } from './http.ts'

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

async function verifyServerTurnstileToken(runtime: PlatformBackendRuntime, tenantId: string, token: string, remoteAction: string): Promise<Response | null> {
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
      token,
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
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  nowMs: number,
): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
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

  if (mediaType === 'application/x-www-form-urlencoded' || mediaType === 'multipart/form-data') {
    return handleFormInquiry(request, tenantId, runtime, mediaType, maxJsonBodyBytes)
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

  const rawEntryKind = body.entryKind
  const entryKind: InquirySubmissionInput['entryKind'] =
    rawEntryKind === undefined
      ? 'CONTACT_FORM'
      : typeof rawEntryKind === 'string' && VALID_ENTRY_KINDS.has(rawEntryKind as InquirySubmissionInput['entryKind'])
        ? (rawEntryKind as InquirySubmissionInput['entryKind'])
        : (() => {
            throw new AppError('validation_failed', 'Unsupported inquiry entryKind')
          })()

  if (body.consent !== undefined && body.consent !== true) {
    throw new AppError('validation_failed', 'Explicit consent is required')
  }

  const hasCfTurnstileField = body['cf-turnstile-response'] !== undefined
  const hasTurnstileTokenField = body.turnstileToken !== undefined
  if (hasCfTurnstileField && hasTurnstileTokenField) {
    throw new AppError('invalid_input', 'Duplicate Turnstile token field')
  }

  if (hasCfTurnstileField || hasTurnstileTokenField) {
    const turnstileProof = optionalStringField(body, 'cf-turnstile-response') ?? optionalStringField(body, 'turnstileToken')
    if (!turnstileProof) {
      return jsonResponse(
        403,
        {
          code: 'forbidden',
          message: 'Turnstile verification failed',
        },
        { noindex: true },
      )
    }
    const turnstileErr = await verifyServerTurnstileToken(runtime, tenantId, turnstileProof, 'inquiry_json')
    if (turnstileErr) return turnstileErr
  } else if (body.leadHandoffToken !== undefined) {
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
    if (body.consent !== true) {
      throw new AppError('validation_failed', 'Explicit consent is required')
    }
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
    const turnstileErr = await verifyServerTurnstileToken(runtime, tenantId, handoffProof, 'chat_lead_handoff')
    if (turnstileErr) return turnstileErr
  } else if (body.turnstileVerified !== true) {
    // D1-04：Turnstile 未通过的请求在网关直接拦截，不落库（亦完全忽略请求体伪造的 tenantId）
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Turnstile verification failed',
      },
      { noindex: true },
    )
  }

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

  const input: InquirySubmissionInput = {
    tenantId,
    idempotencyKey: requireStringField(body, 'idempotencyKey'),
    entryKind,
    buyerName: requireStringField(body, 'buyerName'),
    buyerEmail: requireStringField(body, 'buyerEmail'),
    buyerPhone: optionalStringField(body, 'buyerPhone'),
    companyName: optionalStringField(body, 'companyName'),
    message: requireStringField(body, 'message'),
    productIds,
    requestedQuantity,
    turnstileVerified: true,
    honeypotValue: optionalStringField(body, 'honeypotValue'),
    hasValidMxRecord: body.hasValidMxRecord,
    sourceIpForRateLimit: extractClientIpForRateLimit(request),
    resolvedCountryCode: extractCountryCode(request),
    utmSource: optionalStringField(body, 'utmSource'),
    sourceSocialPostId: optionalStringField(body, 'sourceSocialPostId'),
    landingPath: optionalStringField(body, 'landingPath'),
    syntheticProbe: body.syntheticProbe,
  }

  return submitAndRespondInquiry(runtime, tenantId, input)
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

async function handleChat(
  request: Request,
  url: URL,
  hostname: string,
  runtime: PlatformBackendRuntime,
  maxJsonBodyBytes: number,
  nowMs: number,
): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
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

  if (reply.mode === 'LEAD_CAPTURE_PROMPT' || reply.mode === 'BUDGET_DEGRADED_LEAVE_MESSAGE') {
    const handoffProof = issueChatLeadHandoffToken(runtime, {
      tenantId,
      hostname,
      sessionId,
      nowMs,
    })
    return jsonResponse(200, { ...reply, leadHandoffToken: handoffProof }, { noindex: true })
  }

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
  readonly nowMs?: number
}): Promise<Response> {
  const { request, url, hostname, runtime, maxJsonBodyBytes } = ctx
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
    return handleInquiry(request, url, hostname, runtime, maxJsonBodyBytes, currentNowMs)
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
    return handleChat(request, url, hostname, runtime, maxJsonBodyBytes, currentNowMs)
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
