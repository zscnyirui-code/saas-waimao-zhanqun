// G1-BUYER-PAGEVIEW-BEACON: 合规的本地第一方买家页匿名汇总接线。
// 严格默认关闭（不授权真实采集或上线），仅在显式启用且同版合成普通买家已给出统计许可时计数 1 次。
// 未许可、拒绝、禁用、自测、商户及爬虫 6 类情形一律不计；绝不设置 Cookie、不生成标识、不保留 IP 或 UA 原文、不发起第三方请求。

import type { PlatformBackendRuntime } from '@platform/orchestration'
import { jsonResponse, normalizeHostname, parseJsonObjectBody } from './http.ts'

export const FIRST_PARTY_PAGEVIEW_BEACON_PATH = '/_api/beacon/pageview'

/** 传给 growthOps 的匿名常量 UA，确保真实买家 User-Agent 原文绝不下传或落库 */
const ANONYMOUS_FIRST_PARTY_UA = 'StorefrontFirstPartyAnonymous/1.0'

/** 常见爬虫、无头浏览器与脚本探针 User-Agent 识别规则（仅内存瞬时判定，不留存原文） */
export const BOT_USER_AGENT_PATTERN =
  /(?:bot|crawl|spider|slurp|mediapartners|headlesschrome|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|go-http-client|ahrefs|semrush|mj12bot|dotbot|bytespider|gptbot|claudebot|bingpreview|lighthouse|pingdom|uptimerobot|statuscake)/i

/** 仅检测是否存在商户/后台会话 Cookie 名称，绝不读取、记录或回显 Cookie 值 */
const MERCHANT_SESSION_COOKIE_PATTERN = /(?:^|;\s*)(?:admin_session|merchant_session|wm_session|session)=/i

export type BuyerPageviewBeaconReason =
  | 'counted'
  | 'disabled'
  | 'cross_origin'
  | 'release_mismatch'
  | 'missing_consent'
  | 'consent_rejected'
  | 'self_test'
  | 'merchant_session'
  | 'bot_filtered'

export interface FirstPartyPageviewBeaconConfig {
  /** 是否显式允许本地第一方匿名汇总通路；默认 false（不授权真实采集或上线） */
  readonly enabled: boolean
}

export interface BuyerPageviewBeaconEvaluationInput {
  readonly enabled: boolean
  readonly sameOrigin: boolean
  readonly activeReleaseId?: string | null
  readonly requestReleaseId?: string | null
  readonly analyticsConsent?: unknown
  readonly selfTest?: boolean
  readonly synthetic?: boolean
  readonly isPreview?: boolean
  readonly trafficKind?: string
  readonly isMerchant?: boolean
  readonly merchantSession?: boolean
  readonly hasMerchantHeader?: boolean
  readonly hasAuthorizationHeader?: boolean
  readonly hasMerchantCookie?: boolean
  readonly userAgent?: string
  readonly pathname?: string
}

export interface BuyerPageviewBeaconDecision {
  readonly allowCount: boolean
  readonly reason: BuyerPageviewBeaconReason
  readonly normalizedPathname: string
}

export function normalizeBeaconPathname(rawPathname: string | undefined): string {
  if (!rawPathname || typeof rawPathname !== 'string') return '/'
  const trimmed = rawPathname.trim()
  if (!trimmed) return '/'
  const withoutHash = trimmed.split('#', 1)[0] ?? '/'
  const withoutQuery = withoutHash.split('?', 1)[0] ?? '/'
  if (!withoutQuery.startsWith('/')) return `/${withoutQuery}`
  return withoutQuery.slice(0, 256) || '/'
}

function isBotUserAgent(rawUa: string | undefined): boolean {
  const trimmed = (rawUa ?? '').trim()
  return trimmed.length === 0 || BOT_USER_AGENT_PATTERN.test(trimmed)
}

function isTruthyHeader(value: string | null): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes'
}

function verifyBeaconSameOrigin(request: Request, url: URL, hostname: string): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false
  }
  const origin = request.headers.get('origin')
  if (!origin) return true
  if (origin === 'null') return false
  try {
    const parsedOrigin = new URL(origin)
    return normalizeHostname(parsedOrigin.hostname) === normalizeHostname(hostname) && parsedOrigin.protocol === url.protocol
  } catch {
    return false
  }
}

function optionalCleanString(body: Record<string, unknown>, key: string, maxLen: number): string | undefined {
  const raw = body[key]
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > maxLen) return undefined
  return trimmed
}

function sanitizeCountryCode(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(trimmed) ? trimmed : undefined
}

/**
 * 纯函数门禁判定器：按严格失败关闭顺序评估 6 类不计场景与同源/同版校验。
 * 返回值绝不包含 IP、User-Agent 原文或任何访客标识。
 */
export function evaluateBuyerPageviewBeacon(input: BuyerPageviewBeaconEvaluationInput): BuyerPageviewBeaconDecision {
  const normalizedPathname = normalizeBeaconPathname(input.pathname)

  if (!input.sameOrigin) {
    return { allowCount: false, reason: 'cross_origin', normalizedPathname }
  }

  if (input.enabled !== true) {
    return { allowCount: false, reason: 'disabled', normalizedPathname }
  }

  if (input.activeReleaseId && input.requestReleaseId && input.requestReleaseId !== input.activeReleaseId) {
    return { allowCount: false, reason: 'release_mismatch', normalizedPathname }
  }

  const normalizedTrafficKind = typeof input.trafficKind === 'string' ? input.trafficKind.trim().toLowerCase() : ''

  if (
    input.selfTest === true ||
    input.synthetic === true ||
    input.isPreview === true ||
    normalizedTrafficKind === 'synthetic' ||
    normalizedTrafficKind === 'preview' ||
    normalizedTrafficKind === 'self_test'
  ) {
    return { allowCount: false, reason: 'self_test', normalizedPathname }
  }

  if (
    input.isMerchant === true ||
    input.merchantSession === true ||
    normalizedTrafficKind === 'merchant' ||
    input.hasMerchantHeader === true ||
    input.hasAuthorizationHeader === true ||
    input.hasMerchantCookie === true
  ) {
    return { allowCount: false, reason: 'merchant_session', normalizedPathname }
  }

  if (isBotUserAgent(input.userAgent)) {
    return { allowCount: false, reason: 'bot_filtered', normalizedPathname }
  }

  const rawConsent = typeof input.analyticsConsent === 'string' ? input.analyticsConsent.trim().toLowerCase() : ''
  if (rawConsent === 'denied' || rawConsent === 'rejected' || input.analyticsConsent === false) {
    return { allowCount: false, reason: 'consent_rejected', normalizedPathname }
  }
  if (rawConsent !== 'granted' && input.analyticsConsent !== true) {
    return { allowCount: false, reason: 'missing_consent', normalizedPathname }
  }

  return { allowCount: true, reason: 'counted', normalizedPathname }
}

export async function handleFirstPartyPageviewBeacon(input: {
  readonly request: Request
  readonly url: URL
  readonly hostname: string
  readonly runtime: PlatformBackendRuntime
  readonly maxJsonBodyBytes: number
  readonly beaconConfig?: FirstPartyPageviewBeaconConfig
}): Promise<Response> {
  const { request, url, hostname, runtime, maxJsonBodyBytes, beaconConfig } = input

  if (request.method.toUpperCase() !== 'POST') {
    return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
  }

  const sameOrigin = verifyBeaconSameOrigin(request, url, hostname)
  if (!sameOrigin) {
    return jsonResponse(403, { ok: false, counted: false, reason: 'cross_origin' }, { noindex: true })
  }

  // 默认关闭时直接短路，绝不触碰存储或计数
  if (beaconConfig?.enabled !== true) {
    return jsonResponse(200, { ok: true, counted: false, reason: 'disabled' }, { noindex: true })
  }

  const route = await runtime.adapters.edgeKv.resolveHost(hostname)
  if (!route) {
    return jsonResponse(404, { code: 'not_found', message: 'Unknown storefront host' }, { noindex: true })
  }

  const body = await parseJsonObjectBody(request, maxJsonBodyBytes)

  const hasSyntheticHeader = isTruthyHeader(request.headers.get('x-synthetic-probe')) || isTruthyHeader(request.headers.get('x-storefront-preview'))
  const hasMerchantHeader = isTruthyHeader(request.headers.get('x-merchant-session'))
  const hasAuthorizationHeader = Boolean(request.headers.get('authorization')?.trim())
  const cookieHeader = request.headers.get('cookie') ?? ''
  const hasMerchantCookie = MERCHANT_SESSION_COOKIE_PATTERN.test(cookieHeader)

  const decision = evaluateBuyerPageviewBeacon({
    enabled: true,
    sameOrigin: true,
    activeReleaseId: route.releaseId,
    requestReleaseId: optionalCleanString(body, 'releaseId', 128) ?? null,
    analyticsConsent: body.analyticsConsent,
    selfTest: body.selfTest === true || hasSyntheticHeader,
    synthetic: body.synthetic === true,
    isPreview: body.isPreview === true,
    trafficKind: optionalCleanString(body, 'trafficKind', 32),
    isMerchant: body.isMerchant === true,
    merchantSession: body.merchantSession === true,
    hasMerchantHeader,
    hasAuthorizationHeader,
    hasMerchantCookie,
    userAgent: request.headers.get('user-agent') ?? '',
    pathname: optionalCleanString(body, 'pathname', 512),
  })

  if (!decision.allowCount) {
    return jsonResponse(
      200,
      {
        ok: true,
        counted: false,
        reason: decision.reason,
      },
      { noindex: true },
    )
  }

  const referrerHost = optionalCleanString(body, 'referrerHost', 255)
  const utmCampaign = optionalCleanString(body, 'utmCampaign', 128)
  const socialPostId = optionalCleanString(body, 'socialPostId', 128)
  const countryCode = sanitizeCountryCode(optionalCleanString(body, 'countryCode', 2) ?? request.headers.get('cf-ipcountry'))

  // 仅向同域第一方 growthOps 匿名汇总写入 1 次；不传原始 UA/IP，不生成任何访客标识或 Cookie
  const result = runtime.growthOps.recordStorefrontVisit({
    tenantId: route.tenantId,
    pathname: decision.normalizedPathname,
    userAgent: ANONYMOUS_FIRST_PARTY_UA,
    referrerHost,
    utmCampaign,
    socialPostId,
    countryCode,
  })

  return jsonResponse(
    200,
    {
      ok: true,
      counted: result.counted,
      reason: result.counted ? 'counted' : 'bot_filtered',
    },
    { noindex: true },
  )
}
