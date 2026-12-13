// 同域 /_api/* 买家侧 REST 接口（健康检查、询盘提交、无 Cookie 统计、AI 客服对话、报价只读查看、形式发票验真）。

import { AppError } from '@platform/core'
import type { InquirySubmissionInput } from '@platform/crm-inquiries'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { jsonResponse, parseJsonObjectBody } from './http.ts'

const VALID_ENTRY_KINDS = new Set<InquirySubmissionInput['entryKind']>([
  'CONTACT_FORM',
  'QUOTE_FORM',
  'STICKY_BAR',
  'PRODUCT_BUTTON',
  'INQUIRY_CART',
  'AI_CHAT_HANDOFF',
])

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

async function handleInquiry(request: Request, hostname: string, runtime: PlatformBackendRuntime, maxJsonBodyBytes: number): Promise<Response> {
  const tenantId = await resolveTenantIdByHost(runtime, hostname)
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
}): Promise<Response> {
  const { request, url, hostname, runtime, maxJsonBodyBytes } = ctx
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
    return handleInquiry(request, hostname, runtime, maxJsonBodyBytes)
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
