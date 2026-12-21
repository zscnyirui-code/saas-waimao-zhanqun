// G1-BUYER-PAGEVIEW-BEACON: 合规的本地第一方买家页匿名汇总接线独立锁定验收测试。
// 验证默认关闭、仅显式启用且同版合成普通买家许可后精确计一次；
// 未许可、拒绝、禁用、自测、商户及爬虫 6 类情形一律不计；零 Cookie、零标识、零第三方请求。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { evaluateBuyerPageviewBeacon, FIRST_PARTY_PAGEVIEW_BEACON_PATH } from '../src/buyer-pageview-beacon.ts'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_ID = 'g1000000-0000-4000-8000-000000000101'
const RELEASE_ID = 'rel-g1-beacon-v1'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36'
const CLIENT_IP = '198.51.100.77'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function setupHarness(options?: { readonly beaconEnabled?: boolean }) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)

  const externalFetch = vi.fn(() => {
    throw new Error('Third-party or external network request is strictly forbidden')
  })
  vi.stubGlobal('fetch', externalFetch)

  const nowMs = Date.parse('2026-12-21T10:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now: () => new Date(nowMs) })
  expect(runtime.adapters.mail.sandbox).toBe(true)

  const hostname = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'g1-beacon-demo')
  expect(hostname).toMatch(/\.test$/)

  await runtime.adapters.edgeKv.putRoute({
    hostname,
    tenantId: TENANT_ID,
    releaseId: RELEASE_ID,
    storagePrefix: `${TENANT_ID}/`,
  })

  const worker = createStorefrontWorker({
    runtime,
    nowMs: () => nowMs,
    ...(options?.beaconEnabled !== undefined ? { firstPartyPageviewBeacon: { enabled: options.beaconEnabled } } : {}),
  })

  async function sendBeacon(init?: { readonly body?: Record<string, unknown>; readonly headers?: Record<string, string>; readonly origin?: string }) {
    const url = `https://${hostname}${FIRST_PARTY_PAGEVIEW_BEACON_PATH}`
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': BROWSER_UA,
      origin: init?.origin ?? `https://${hostname}`,
      'cf-connecting-ip': CLIENT_IP,
      'x-forwarded-for': CLIENT_IP,
      ...init?.headers,
    }
    const response = await worker.fetch(
      new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          pathname: '/products/lamp?token=secret-query#frag',
          releaseId: RELEASE_ID,
          analyticsConsent: 'granted',
          ...init?.body,
        }),
      }),
    )
    const json = (await response.json()) as Record<string, unknown>
    return { response, json }
  }

  return {
    runtime,
    worker,
    hostname,
    externalFetch,
    sendBeacon,
    totalVisits: () => runtime.growthOps.buildWeeklyDigest(TENANT_ID).totalVisits,
    botFilteredCount: () => runtime.growthOps.buildWeeklyDigest(TENANT_ID).botFilteredCount,
  }
}

describe('G1-BUYER-PAGEVIEW-BEACON | 合规第一方买家页匿名汇总接线', () => {
  it('默认关闭（未显式开启本地第一方通路时严禁采集与计数）', async () => {
    const h = await setupHarness()
    const { response, json } = await h.sendBeacon()

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(json).toMatchObject({ ok: true, counted: false, reason: 'disabled' })
    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('显式启用且同版合成普通买家已许可时，精确计入 1 次且零 Cookie、零标识、零第三方请求', async () => {
    const h = await setupHarness({ beaconEnabled: true })
    const { response, json } = await h.sendBeacon({
      body: {
        pathname: '/products/solar-lamp',
        releaseId: RELEASE_ID,
        analyticsConsent: 'granted',
        referrerHost: 'google.com',
        socialPostId: 'post-g1-01',
      },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(json).toEqual({ ok: true, counted: true, reason: 'counted' })

    // 隐私硬红线：响应不包含任何访客标识、IP 或原始 UA
    const serialized = JSON.stringify(json)
    expect(serialized).not.toContain(CLIENT_IP)
    expect(serialized).not.toContain(BROWSER_UA)
    expect(serialized).not.toMatch(/visitorId|deviceId|fingerprint|sessionId|clientId/i)

    const digest = h.runtime.growthOps.buildWeeklyDigest(TENANT_ID)
    expect(digest.totalVisits).toBe(1)
    expect(digest.socialAttributedVisits).toBe(1)
    expect(digest.botFilteredCount).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('同版校验：releaseId 与当前线上边缘指针版本不一致时不计数', async () => {
    const h = await setupHarness({ beaconEnabled: true })
    const { response, json } = await h.sendBeacon({
      body: { releaseId: 'rel-stale-v0' },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(json).toMatchObject({ ok: true, counted: false, reason: 'release_mismatch' })
    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁① 未给出许可（missing / pending）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: true })

    for (const analyticsConsent of [undefined, '', 'pending']) {
      const { response, json } = await h.sendBeacon({
        body: { analyticsConsent },
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(json).toMatchObject({ ok: true, counted: false, reason: 'missing_consent' })
    }

    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁② 明确拒绝许可（rejected / denied）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: true })

    for (const analyticsConsent of ['rejected', 'denied']) {
      const { response, json } = await h.sendBeacon({
        body: { analyticsConsent },
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(json).toMatchObject({ ok: true, counted: false, reason: 'consent_rejected' })
    }

    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁③ 显式禁用（enabled: false）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: false })
    const { response, json } = await h.sendBeacon()

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(json).toMatchObject({ ok: true, counted: false, reason: 'disabled' })
    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁④ 平台/预览自测流量（synthetic / preview / selfTest / header）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: true })

    const cases: Array<{ body?: Record<string, unknown>; headers?: Record<string, string> }> = [
      { body: { selfTest: true } },
      { body: { synthetic: true } },
      { body: { isPreview: true } },
      { body: { trafficKind: 'synthetic' } },
      { headers: { 'x-synthetic-probe': '1' } },
      { headers: { 'x-storefront-preview': 'true' } },
    ]

    for (const item of cases) {
      const { response, json } = await h.sendBeacon(item)
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(json).toMatchObject({ ok: true, counted: false, reason: 'self_test' })
    }

    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁⑤ 商户/后台会话访问（body / header / cookie / authorization）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: true })

    const cases: Array<{ body?: Record<string, unknown>; headers?: Record<string, string> }> = [
      { body: { isMerchant: true } },
      { body: { merchantSession: true } },
      { body: { trafficKind: 'merchant' } },
      { headers: { 'x-merchant-session': '1' } },
      { headers: { authorization: 'Bearer merchant-token-redacted' } },
      { headers: { cookie: 'admin_session=redacted; path=/' } },
      { headers: { cookie: 'merchant_session=redacted' } },
    ]

    for (const item of cases) {
      const { response, json } = await h.sendBeacon(item)
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(json).toMatchObject({ ok: true, counted: false, reason: 'merchant_session' })
    }

    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('门禁⑥ 爬虫 User-Agent（Googlebot / curl / headless / 空 UA）严格不计', async () => {
    const h = await setupHarness({ beaconEnabled: true })

    const botAgents = ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Bingbot/2.0', 'curl/8.7.1', 'HeadlessChrome/128.0.0.0', '']

    for (const ua of botAgents) {
      const { response, json } = await h.sendBeacon({
        headers: { 'user-agent': ua },
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(json).toMatchObject({ ok: true, counted: false, reason: 'bot_filtered' })
    }

    expect(h.totalVisits()).toBe(0)
    expect(h.botFilteredCount()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('跨源请求被拒绝且不计数、不触发外部 fetch', async () => {
    const h = await setupHarness({ beaconEnabled: true })
    const { response, json } = await h.sendBeacon({
      origin: 'https://third-party-tracker.example',
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(json).toMatchObject({ ok: false, counted: false, reason: 'cross_origin' })
    expect(h.totalVisits()).toBe(0)
    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('纯判定函数 evaluateBuyerPageviewBeacon 对全部门禁保持确定性且不保留 IP/UA 原文', () => {
    const decision = evaluateBuyerPageviewBeacon({
      enabled: true,
      sameOrigin: true,
      activeReleaseId: RELEASE_ID,
      requestReleaseId: RELEASE_ID,
      analyticsConsent: 'granted',
      userAgent: BROWSER_UA,
      pathname: '/catalog/led?utm=secret#top',
    })
    expect(decision).toEqual({
      allowCount: true,
      reason: 'counted',
      normalizedPathname: '/catalog/led',
    })

    const keys = Object.keys(decision)
    expect(keys).not.toContain('ip')
    expect(keys).not.toContain('userAgent')
    expect(keys).not.toContain('visitorId')
  })
})
