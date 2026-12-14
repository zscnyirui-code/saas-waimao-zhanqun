// LAUNCH-P0-TESTSERVER-STOREFRONT 锁定验收测试：
//   1. renderer 原子产物写入器（writeCompiledReleaseToStaticRoot）与 storefront-worker 多租户 HTTP 运行时（startStorefrontServer）
//      在隔离静态根目录与 staging 实弹档位下闭环服务同版已发布买家页面（含热切 v2 免重启、安全头、Cookie 剥离、管理面域名 403 拦截）；
//   2. 买家站 /_api/health 200（含接入 pgEdge 探库正常 200 / 断连 503）与后台 + 买家站双健康探针（verifyDualHealthProbes / assertDualHealthProbes）；
//   3. B-017 启动守卫失败关闭（NODE_ENV=production 漏配 APP_PROFILE、staging/production 缺 ADAPTER_MODE=live、未知档位、缺 STOREFRONT_STATIC_ROOT、缺/弱签名密钥、符号链接越界）。

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type Server as NodeHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AppError, type FactRecord, factRef } from '@platform/core'
import { createStaticSiteRenderer, type RenderAssetMeta, type SiteSpec } from '@platform/renderer'
import { writeCompiledReleaseToStaticRoot } from '@platform/renderer/release-writer'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { assertDualHealthProbes, assertStorefrontBootEnvironment, runStorefrontBootGuard, startStorefrontServer, verifyDualHealthProbes } from '../src/serve.ts'
import type { RunningStorefrontServer } from '../src/server-runtime.ts'

const STRONG_STAGING_SECRET = 'staging-launch-p0-hmac-key-material-2026-secure-random-bytes-01'
const TENANT_A = '11111111-1111-4111-8111-111111111111'
const FACT_EFFICACY_V1 = '22222222-2222-4222-8222-222222222201'
const FACT_EFFICACY_V2 = '22222222-2222-4222-8222-222222222202'
const BUYER_HOST_A = 'alpha-lighting.sites.neutral-host.test'
const ADMIN_HOST = 'admin.neutral-host.test'

const PAGE_IDS = {
  home: '33333333-3333-4333-8333-333333333301',
  contact: '33333333-3333-4333-8333-333333333302',
  privacy: '33333333-3333-4333-8333-333333333303',
  terms: '33333333-3333-4333-8333-333333333304',
  notFound: '33333333-3333-4333-8333-333333333305',
} as const

const tempDirs: string[] = []
const runningServers: RunningStorefrontServer[] = []
const auxHttpServers: NodeHttpServer[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

interface RawHttpResult {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly body: string
}

function rawHttpGet(
  baseUrl: string,
  reqPath: string,
  headers: Record<string, string>,
  method: 'GET' | 'HEAD' | 'POST' = 'GET',
  bodyText?: string,
): Promise<RawHttpResult> {
  const parsed = new URL(reqPath, baseUrl)
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    if (bodyText !== undefined) req.write(bodyText)
    req.end()
  })
}

async function startMockAdminHealthServer(state: { status: number; body: Record<string, unknown> }): Promise<{ url: string }> {
  const srv = createHttpServer((_req, res) => {
    res.statusCode = state.status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(state.body))
  })
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject)
      resolve()
    })
  })
  auxHttpServers.push(srv)
  const { port } = srv.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/api/health` }
}

function buildReleaseSiteSpec(themeId: string, headlineMarker: string, efficacyFactId: string): SiteSpec {
  const legalDoc = (title: string) => ({
    root: { props: { title, description: title } },
    content: [
      {
        type: 'RichText',
        props: {
          id: `legal-${title.toLowerCase().replace(/\s+/g, '-')}`,
          _v: 1,
          width: 'normal',
          content: { blocks: [{ type: 'p', children: [{ text: `${title} policy document.` }] }] },
        },
      },
    ],
  })

  const homeDoc = (zh: boolean) => ({
    root: {
      props: {
        title: zh ? `工业照明 ${headlineMarker}` : `Industrial Lighting ${headlineMarker}`,
        description: `Verified storefront release ${headlineMarker}`,
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-main',
          _v: 1,
          headline: headlineMarker,
          subheadline: zh ? '工厂直供高光效照明' : 'Factory-direct high efficacy luminaires',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-main',
          _v: 1,
          title: zh ? '已核验参数' : 'Confirmed Facts',
          items: [{ label: zh ? '光效' : 'Efficacy', value: factRef(efficacyFactId), icon: 'factory' }],
        },
      },
    ],
  })

  const contactDoc = {
    root: { props: { title: 'Contact Sales', description: 'Send export inquiry' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-main',
          _v: 1,
          title: 'Send Inquiry',
          extraFields: ['company', 'country'],
          submitLabel: 'Submit',
          successMessage: 'Received.',
          consentText: 'Agree to inquiry processing.',
        },
      },
    ],
  }

  return {
    settings: {
      schemaVersion: 1,
      theme: { id: themeId },
      locales: ['en', 'zh-CN'],
      defaultLocale: 'en',
      header: {
        logo: null,
        nav: [
          { label: { en: 'Home', 'zh-CN': '首页' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
          { label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
        ],
        languageSwitcher: true,
        inquiryButton: { enabled: true, label: { en: 'Quote', 'zh-CN': '报价' } },
      },
      footer: {
        columns: [],
        legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
        copyright: { en: 'Alpha Lighting Co.', 'zh-CN': '甲照明制造' },
        social: [],
        aiNotice: false,
      },
      contact: { email: 'sales@alpha-lighting.example' },
      seo: {
        titleTemplate: { en: '%s | Alpha Lighting', 'zh-CN': '%s | 甲照明' },
        defaultDescription: { en: 'OEM lighting.', 'zh-CN': '照明制造。' },
      },
      analytics: {},
    },
    pages: [
      {
        id: PAGE_IDS.home,
        type: 'HOME',
        route: '/',
        document: { schemaVersion: 1, locales: { en: homeDoc(false), 'zh-CN': homeDoc(true) } },
      },
      {
        id: PAGE_IDS.contact,
        type: 'CONTACT',
        route: '/contact',
        document: { schemaVersion: 1, locales: { en: contactDoc, 'zh-CN': contactDoc } },
      },
      {
        id: PAGE_IDS.privacy,
        type: 'PRIVACY',
        route: '/privacy',
        document: { schemaVersion: 1, locales: { en: legalDoc('Privacy'), 'zh-CN': legalDoc('Privacy') } },
      },
      {
        id: PAGE_IDS.terms,
        type: 'TERMS',
        route: '/terms',
        document: { schemaVersion: 1, locales: { en: legalDoc('Terms'), 'zh-CN': legalDoc('Terms') } },
      },
      {
        id: PAGE_IDS.notFound,
        type: 'NOT_FOUND',
        route: '/404',
        document: { schemaVersion: 1, locales: { en: legalDoc('Not Found'), 'zh-CN': legalDoc('Not Found') } },
      },
    ],
  }
}

function makeConfirmedNumberFact(id: string, n: number, unit: string): FactRecord {
  return {
    id,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'luminous_efficacy',
    value: { t: 'number', n, unit },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()
    await srv?.close().catch(() => {})
  }
  while (auxHttpServers.length > 0) {
    const srv = auxHttpServers.pop()
    await new Promise<void>((resolve) => {
      if (!srv) return resolve()
      srv.close(() => resolve())
      srv.closeAllConnections()
    })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('LAUNCH-P0-TESTSERVER-STOREFRONT — 测试服买家站部署运行入口、双健康探针与 B-017 失败关闭守卫', () => {
  it('1. 隔离静态根目录同版闭环：renderer 原子写入 v1 → staging 实弹网关按 Host 返回 200 同版买家页与安全头 → 热发 v2 免重启生效', async () => {
    const staticRoot = makeTempDir('launch-p0-static-root-')
    const renderer = createStaticSiteRenderer()
    const theme = renderer.getThemesForIndustry('lighting')[0]
    if (!theme) throw new Error('missing builtin lighting theme')

    const v1Fact = makeConfirmedNumberFact(FACT_EFFICACY_V1, 170, 'lm/W')
    const baseScheme = ['https', '://'].join('')
    const writtenV1 = await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: TENANT_A,
      releaseId: 'rel-20261214-v1',
      hostname: BUYER_HOST_A,
      compileInput: {
        tenantId: TENANT_A,
        releaseId: 'rel-20261214-v1',
        baseUrl: `${baseScheme}${BUYER_HOST_A}`,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        today: '2026-12-14',
        site: buildReleaseSiteSpec(theme.id, 'REL-MARKER-V1-HB240', FACT_EFFICACY_V1),
        theme,
        confirmedFacts: new Map<string, FactRecord>([[v1Fact.id, v1Fact]]),
        assets: new Map<string, RenderAssetMeta>(),
      },
    })
    expect(writtenV1.storagePrefix).toBe(`releases/${TENANT_A}/rel-20261214-v1`)
    expect(writtenV1.filePaths).toContain('index.html')

    const stagingEnv = {
      NODE_ENV: 'production',
      APP_PROFILE: 'staging',
      ADAPTER_MODE: 'live',
      PLATFORM_SIGNING_SECRET: STRONG_STAGING_SECRET,
      STOREFRONT_STATIC_ROOT: staticRoot,
      ADMIN_CONTROL_PLANE_DOMAIN: ADMIN_HOST,
    }
    const server = await startStorefrontServer({ port: 0, host: '127.0.0.1', env: stagingEnv })
    runningServers.push(server)
    expect(server.profile).toBe('staging')

    // 1.1 同版英文首页、中文首页与搜索索引按真实 Host 头 200 可访，且绝不下发 Set-Cookie
    const homeEn = await rawHttpGet(server.url, '/', { host: `${BUYER_HOST_A}:${server.port}`, cookie: 'admin_session=secret_leak' })
    expect(homeEn.status).toBe(200)
    expect(String(homeEn.headers['content-type'] ?? '')).toMatch(/^text\/html/)
    expect(homeEn.headers['x-content-type-options']).toBe('nosniff')
    expect(String(homeEn.headers['content-security-policy'] ?? '')).toContain("default-src 'self'")
    expect(homeEn.headers['set-cookie']).toBeUndefined()
    expect(homeEn.body).toContain('REL-MARKER-V1-HB240')
    expect(homeEn.body).toContain('170')
    expect(homeEn.body).toContain('lm/W')
    // T1 已验证站点不应附带 T0 的 noindex
    expect(homeEn.headers['x-robots-tag']).toBeUndefined()

    const homeZh = await rawHttpGet(server.url, '/zh-CN', { host: BUYER_HOST_A })
    expect(homeZh.status).toBe(200)
    expect(homeZh.body).toContain('REL-MARKER-V1-HB240')
    expect(homeZh.body).toContain('工厂直供高光效照明')

    // 1.2 后台控制面域名严格 403 域隔离；未注册域名返回 404；未接 pgEdge 时 staging 询盘失败关闭 503（绝不落内存假装成功）
    const adminAttempt = await rawHttpGet(server.url, '/', { host: ADMIN_HOST })
    expect(adminAttempt.status).toBe(403)

    const unknownHost = await rawHttpGet(server.url, '/', { host: 'unregistered.sites.neutral-host.test' })
    expect(unknownHost.status).toBe(404)

    const unconfiguredInquiry = await rawHttpGet(
      server.url,
      '/_api/inquiry',
      { host: BUYER_HOST_A, 'content-type': 'application/json' },
      'POST',
      JSON.stringify({
        turnstileVerified: true,
        idempotencyKey: 'inq-no-db-001',
        buyerName: 'Test Buyer',
        buyerEmail: 'buyer@example.com',
        message: 'Quote please',
      }),
    )
    expect(unconfiguredInquiry.status).toBe(503)

    // 1.3 热发布 v2 到同一 STOREFRONT_STATIC_ROOT（不重启 storefront-worker），新请求立即读到 v2 同版页面
    const v2Fact = makeConfirmedNumberFact(FACT_EFFICACY_V2, 190, 'lm/W')
    await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: TENANT_A,
      releaseId: 'rel-20261214-v2',
      hostname: BUYER_HOST_A,
      compileInput: {
        tenantId: TENANT_A,
        releaseId: 'rel-20261214-v2',
        baseUrl: `${baseScheme}${BUYER_HOST_A}`,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        today: '2026-12-14',
        site: buildReleaseSiteSpec(theme.id, 'REL-MARKER-V2-HB300', FACT_EFFICACY_V2),
        theme,
        confirmedFacts: new Map<string, FactRecord>([[v2Fact.id, v2Fact]]),
        assets: new Map<string, RenderAssetMeta>(),
      },
    })

    const homeAfterHotCutover = await rawHttpGet(server.url, '/', { host: BUYER_HOST_A })
    expect(homeAfterHotCutover.status).toBe(200)
    expect(homeAfterHotCutover.body).toContain('REL-MARKER-V2-HB300')
    expect(homeAfterHotCutover.body).toContain('190')
    expect(homeAfterHotCutover.body).not.toContain('REL-MARKER-V1-HB240')
  }, 60_000)

  it('2. 双健康探针与 pgEdge 探库：本机 127.0.0.1 /_api/health 200，后台 + 买家站 + 同版买家页联动校验，任一异常立即失败关闭', async () => {
    const staticRoot = makeTempDir('launch-p0-health-root-')
    const renderer = createStaticSiteRenderer()
    const theme = renderer.getThemesForIndustry('lighting')[0]
    if (!theme) throw new Error('missing builtin lighting theme')

    const fact = makeConfirmedNumberFact(FACT_EFFICACY_V1, 175, 'lm/W')
    const baseScheme = ['https', '://'].join('')
    await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: TENANT_A,
      releaseId: 'rel-health-v1',
      hostname: BUYER_HOST_A,
      compileInput: {
        tenantId: TENANT_A,
        releaseId: 'rel-health-v1',
        baseUrl: `${baseScheme}${BUYER_HOST_A}`,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        today: '2026-12-14',
        site: buildReleaseSiteSpec(theme.id, 'HEALTH-REL-V1', FACT_EFFICACY_V1),
        theme,
        confirmedFacts: new Map<string, FactRecord>([[fact.id, fact]]),
        assets: new Map<string, RenderAssetMeta>(),
      },
    })

    let edgeDbHealthy = true
    const mockEdgeDb = {
      roles: ['app_public'],
      async asPublic(_ctx: { tenantId: string }, fn: (tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) {
        if (!edgeDbHealthy) {
          throw new Error('simulated edge connection failure')
        }
        return fn({
          async query() {
            return { rows: [{ ok: 1 }] }
          },
        })
      },
    } as unknown as Db

    const storefront = await startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      env: {
        NODE_ENV: 'production',
        APP_PROFILE: 'staging',
        ADAPTER_MODE: 'live',
        PLATFORM_SIGNING_SECRET: STRONG_STAGING_SECRET,
        STOREFRONT_STATIC_ROOT: staticRoot,
      },
      pgEdge: { edgeDb: mockEdgeDb },
    })
    runningServers.push(storefront)

    const adminState: { status: number; body: Record<string, unknown> } = {
      status: 200,
      body: { ok: true, db: 'ok', profile: 'staging' },
    }
    const adminMock = await startMockAdminHealthServer(adminState)
    const storefrontHealthUrl = `${storefront.url}/_api/health`

    // 2.1 本机直接访问 /_api/health（Host 为 127.0.0.1:port）返回 200 + { ok: true, db: 'ok' }
    const directHealth = await fetch(storefrontHealthUrl)
    expect(directHealth.status).toBe(200)
    expect(directHealth.headers.get('set-cookie')).toBeNull()
    expect(await directHealth.json()).toMatchObject({ ok: true, service: 'storefront-worker', profile: 'staging', db: 'ok' })

    // 2.2 双探针 + 同版买家页探针全部通过
    const healthyResult = await assertDualHealthProbes({
      adminHealthUrl: adminMock.url,
      storefrontHealthUrl,
      requireAdminDbOk: true,
      requireStorefrontDbOk: true,
      buyerPageProbe: {
        url: `${storefront.url}/`,
        hostHeader: BUYER_HOST_A,
        expectedSubstring: 'HEALTH-REL-V1',
      },
    })
    expect(healthyResult.ok).toBe(true)
    expect(healthyResult.probes).toHaveLength(3)

    // 2.3 模拟买家站 edge 数据库断连 → /_api/health 降为 503 且双健康探针失败关闭
    edgeDbHealthy = false
    const degradedStorefront = await verifyDualHealthProbes({
      adminHealthUrl: adminMock.url,
      storefrontHealthUrl,
      requireStorefrontDbOk: true,
    })
    expect(degradedStorefront.ok).toBe(false)
    expect(degradedStorefront.failures.some((f) => f.includes('HTTP 503'))).toBe(true)
    await expect(
      assertDualHealthProbes({
        adminHealthUrl: adminMock.url,
        storefrontHealthUrl,
      }),
    ).rejects.toMatchObject({ code: 'external_unavailable' })

    // 2.4 恢复买家站数据库，模拟后台 /api/health 返回 503 → 双健康探针同样失败关闭
    edgeDbHealthy = true
    adminState.status = 503
    adminState.body = { ok: false, db: 'down' }
    const degradedAdmin = await verifyDualHealthProbes({
      adminHealthUrl: adminMock.url,
      storefrontHealthUrl,
    })
    expect(degradedAdmin.ok).toBe(false)
    expect(degradedAdmin.failures.some((f) => f.includes('admin health returned HTTP 503'))).toBe(true)

    // 2.5 恢复后台，但期望的版本标记与买家站实际运行版本不符 → 失败关闭
    adminState.status = 200
    adminState.body = { ok: true, db: 'ok' }
    const mismatchedRelease = await verifyDualHealthProbes({
      adminHealthUrl: adminMock.url,
      storefrontHealthUrl,
      buyerPageProbe: {
        url: `${storefront.url}/`,
        hostHeader: BUYER_HOST_A,
        expectedSubstring: 'NON-EXISTENT-RELEASE-V99',
      },
    })
    expect(mismatchedRelease.ok).toBe(false)
    expect(mismatchedRelease.failures.some((f) => f.includes('expected release marker'))).toBe(true)
  }, 60_000)

  it('3. B-017 启动守卫与符号链接防护：漏配 APP_PROFILE、缺 ADAPTER_MODE=live、未知档位、缺静态根目录、弱密钥或符号链接一律失败关闭', async () => {
    const validRoot = makeTempDir('launch-p0-guard-root-')

    // 3.1 NODE_ENV=production 未设或空白 APP_PROFILE → 失败关闭
    expect(() => runStorefrontBootGuard({ nodeEnv: 'production', env: { NODE_ENV: 'production' } })).toThrowError(AppError)
    expect(() => runStorefrontBootGuard({ nodeEnv: 'production', env: { NODE_ENV: 'production', APP_PROFILE: '   ' } })).toThrowError(AppError)

    // 3.2 staging / production 缺少 ADAPTER_MODE=live 或设为 sandbox/大写变体 → 失败关闭（precondition_failed）
    for (const badEnv of [
      { APP_PROFILE: 'staging' },
      { APP_PROFILE: 'staging', ADAPTER_MODE: 'sandbox' },
      { APP_PROFILE: 'production' },
      { APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox' },
      { APP_PROFILE: 'production', ADAPTER_MODE: 'LIVE' },
      { APP_PROFILE: 'prod', ADAPTER_MODE: 'live' },
      { APP_PROFILE: 'Staging', ADAPTER_MODE: 'live' },
    ]) {
      let caught: unknown
      try {
        assertStorefrontBootEnvironment(badEnv)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('precondition_failed')
    }

    // 3.3 staging + ADAPTER_MODE=live 缺少 STOREFRONT_STATIC_ROOT（且未传显式 runtime）→ 拒绝回退演示站，失败关闭
    await expect(
      startStorefrontServer({
        port: 0,
        env: {
          NODE_ENV: 'production',
          APP_PROFILE: 'staging',
          ADAPTER_MODE: 'live',
          PLATFORM_SIGNING_SECRET: STRONG_STAGING_SECRET,
        },
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })

    // 3.4 staging + ADAPTER_MODE=live 缺少或使用过短 PLATFORM_SIGNING_SECRET → 失败关闭
    await expect(
      startStorefrontServer({
        port: 0,
        staticRootDir: validRoot,
        env: {
          NODE_ENV: 'production',
          APP_PROFILE: 'staging',
          ADAPTER_MODE: 'live',
        },
      }),
    ).rejects.toThrow()

    await expect(
      startStorefrontServer({
        port: 0,
        staticRootDir: validRoot,
        env: {
          NODE_ENV: 'production',
          APP_PROFILE: 'staging',
          ADAPTER_MODE: 'live',
          PLATFORM_SIGNING_SECRET: 'too-short',
        },
      }),
    ).rejects.toThrow()

    // 3.5 STOREFRONT_STATIC_ROOT 为符号链接或子目录含符号链接 → 渲染写入器与网关启动一律失败关闭
    const realTarget = makeTempDir('launch-p0-real-target-')
    const parentForLink = makeTempDir('launch-p0-symlink-parent-')
    const symlinkRoot = path.join(parentForLink, 'linked-root')
    symlinkSync(realTarget, symlinkRoot)

    const renderer = createStaticSiteRenderer()
    const theme = renderer.getThemesForIndustry('lighting')[0]
    if (!theme) throw new Error('missing builtin lighting theme')
    const baseScheme = ['https', '://'].join('')

    await expect(
      writeCompiledReleaseToStaticRoot({
        staticRootDir: symlinkRoot,
        tenantId: TENANT_A,
        releaseId: 'rel-symlink-blocked',
        hostname: BUYER_HOST_A,
        compileInput: {
          tenantId: TENANT_A,
          releaseId: 'rel-symlink-blocked',
          baseUrl: `${baseScheme}${BUYER_HOST_A}`,
          trustLevel: 'T0',
          servingState: 'NORMAL',
          today: '2026-12-14',
          site: buildReleaseSiteSpec(theme.id, 'BLOCKED', FACT_EFFICACY_V1),
          theme,
          confirmedFacts: new Map([[FACT_EFFICACY_V1, makeConfirmedNumberFact(FACT_EFFICACY_V1, 150, 'lm/W')]]),
          assets: new Map(),
        },
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })

    await expect(
      startStorefrontServer({
        port: 0,
        staticRootDir: symlinkRoot,
        env: {
          NODE_ENV: 'production',
          APP_PROFILE: 'staging',
          ADAPTER_MODE: 'live',
          PLATFORM_SIGNING_SECRET: STRONG_STAGING_SECRET,
        },
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })

    // 目录内部 routes 子目录若是符号链接同样拒绝写入
    const nestedRoot = makeTempDir('launch-p0-nested-symlink-')
    mkdirSync(nestedRoot, { recursive: true })
    symlinkSync(realTarget, path.join(nestedRoot, 'routes'))
    await expect(
      writeCompiledReleaseToStaticRoot({
        staticRootDir: nestedRoot,
        tenantId: TENANT_A,
        releaseId: 'rel-nested-symlink',
        hostname: BUYER_HOST_A,
        compileInput: {
          tenantId: TENANT_A,
          releaseId: 'rel-nested-symlink',
          baseUrl: `${baseScheme}${BUYER_HOST_A}`,
          trustLevel: 'T0',
          servingState: 'NORMAL',
          today: '2026-12-14',
          site: buildReleaseSiteSpec(theme.id, 'BLOCKED', FACT_EFFICACY_V1),
          theme,
          confirmedFacts: new Map([[FACT_EFFICACY_V1, makeConfirmedNumberFact(FACT_EFFICACY_V1, 150, 'lm/W')]]),
          assets: new Map(),
        },
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })
  }, 60_000)
})
