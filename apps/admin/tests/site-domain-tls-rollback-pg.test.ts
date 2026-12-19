// SITE-DOMAIN-TLS-ROLLBACK-PG（J2-03 Admin /api/site/** HTTP 路由端到端鉴权、入参校验、诚实回执与买家站读回锁测）：
// ④ 覆盖 /api/site/domains、/api/site/domains/[domainId]/verify、/api/site/domains/[domainId]、
//   /api/site/releases、/api/site/releases/[releaseId]/rollback 在真 PGlite 迁移库（DB_ENTRY=admin）+ STOREFRONT_STATIC_ROOT
//   + StorefrontWorker 边缘托管下的完整端到端闭环。

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { DELETE as deleteSiteDomainRoute } from '../src/app/api/site/domains/[domainId]/route'
import { POST as verifySiteDomainRoute } from '../src/app/api/site/domains/[domainId]/verify/route'
import { POST as bindSiteDomainRoute, GET as listSiteDomainsRoute } from '../src/app/api/site/domains/route'
import { POST as rollbackSiteReleaseRoute } from '../src/app/api/site/releases/[releaseId]/rollback/route'
import { GET as listSiteReleasesRoute } from '../src/app/api/site/releases/route'
import { configureSiteApiRuntimeDeps } from '../src/app/api/site/runtime-config'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle, runPublishRelease } from '../src/server/editor-publish'
import { createHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'
const ORIGIN = 'https://admin.neutral-host.test'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const TENANT_A = 'a8c60000-0000-4000-8000-000000000001'
const SITE_A = 'a8c60000-0000-4000-8000-000000000002'
const OWNER_A = 'a8c60000-0000-4000-8000-000000000011'
const VIEWER_A = 'a8c60000-0000-4000-8000-000000000012'

const TENANT_B = 'b8c60000-0000-4000-8000-000000000001'
const SITE_B = 'b8c60000-0000-4000-8000-000000000002'
const OWNER_B = 'b8c60000-0000-4000-8000-000000000011'

const PLATFORM_HOST_A = 'alpha-api-site.sites.neutral-host.test'
const CUSTOM_HOST_A = 'trade.alpha-export.example'

function getReq(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

function mutationReq(pathname: string, method: 'POST' | 'DELETE', body: unknown, opts?: { origin?: string | null; contentType?: string }): Request {
  const headers = new Headers()
  if (opts?.origin !== null) {
    headers.set('Origin', opts?.origin ?? ORIGIN)
  }
  headers.set('Content-Type', opts?.contentType ?? 'application/json')
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function buildHomePage(headline: string, staffFactId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} verified industrial storefront.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-site-api-1',
          _v: 1,
          headline,
          subheadline: 'Direct B2B export manufacturing.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-site-api-1',
          _v: 1,
          title: 'Factory Capacity',
          items: [{ label: 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-site-api-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process business contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

async function fetchColdDiskStorefront(hostname: string, pathname = '/'): Promise<{ readonly status: number; readonly bodyText: string }> {
  resetDefaultStorefrontPublishBundle()
  const diskBundle = getDefaultStorefrontPublishBundle()
  if (!diskBundle) {
    throw new Error('Expected STOREFRONT_STATIC_ROOT default bundle')
  }
  const runtime = createPlatformBackendRuntime()
  const pointer = await diskBundle.edgeKv.resolveHost(hostname)
  if (!pointer) {
    return { status: 404, bodyText: 'Not Found' }
  }
  const indexObj = await diskBundle.storage.getObject({
    tenantId: pointer.tenantId,
    path: `${pointer.storagePrefix.replace(/\/+$/, '')}/index.html`,
  })
  if (!indexObj) {
    return { status: 404, bodyText: 'Missing Release Object' }
  }
  await runtime.siteEngine.publishStaticRelease({
    tenantId: pointer.tenantId,
    releaseId: pointer.releaseId,
    trustLevel: 'T1',
    servingState: 'NORMAL',
    files: {
      'index.html': {
        content: Buffer.from(indexObj.body).toString('utf8'),
        contentType: indexObj.meta.contentType,
      },
    },
  })
  await runtime.adapters.edgeKv.putRoute(pointer)
  const worker = createStorefrontWorker({ runtime })
  const res = await worker.fetch(new Request(`https://${hostname}${pathname}`))
  return { status: res.status, bodyText: await res.text() }
}

describe(`SITE-DOMAIN-TLS-ROLLBACK-PG — /api/site/** HTTP 端到端鉴权、校验、诚实回执与原子回滚（${ENGINE}）`, () => {
  let fixture: TestDb
  let adminDb: Db
  let workerDb: Db
  let tempStaticRoot = ''
  let homePageAId = ''
  let staffFactAId = ''

  function actAs(tenantId: string, userId: string): AdminSession {
    const s = { tenantId, userId }
    sessionRef.current = s
    return s
  }

  beforeAll(async () => {
    tempStaticRoot = await mkdtemp(path.join(os.tmpdir(), 'admin-api-site-rb-'))
    fixture = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
    adminDb = createEntryDb(fixture.appDriver, 'admin')
    workerDb = createEntryDb(fixture.appDriver, 'worker')
    getDbMock.mockResolvedValue(adminDb)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'alpha-api-site', 'Alpha Export Lighting Co., Ltd.', '阿尔法出口照明', 'CN', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'beta-api-site', 'Beta Industrial Co., Ltd.', '贝塔工业', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
         VALUES
           ($1::uuid, 'APPROVED', 'CN', '9144030088880001', 'Alpha Export Lighting Co., Ltd.', 'Rep A', 'Shenzhen', now(), now(), now()),
           ($2::uuid, 'APPROVED', 'CN', '9144030088880002', 'Beta Industrial Co., Ltd.', 'Rep B', 'Ningbo', now(), now(), now())`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id IN ($1::uuid, $2::uuid)`, [
        TENANT_A,
        TENANT_B,
      ])
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner@alpha-api-site.example', 'Alpha Owner'),
           ($2::uuid, 'viewer@alpha-api-site.example', 'Alpha Viewer'),
           ($3::uuid, 'owner@beta-api-site.example', 'Beta Owner')`,
        [OWNER_A, VIEWER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
           ($1::uuid, $3::uuid, 'VIEWER', 'ACTIVE'),
           ($4::uuid, $5::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, VIEWER_A, TENANT_B, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($3::uuid, $4::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B],
      )
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'NORMAL')`,
        [PLATFORM_HOST_A, TENANT_A, SITE_A],
      )
    })

    const repos = createPgDatabaseRepositories(adminDb)
    const draftFact = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 320 },
    })
    staffFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: draftFact.id })).confirmed.id
    const createdHome = await createHomeDraft(
      adminDb,
      { tenantId: TENANT_A, userId: OWNER_A },
      SITE_A,
      'en',
      buildHomePage('Alpha Storefront V1', staffFactAId),
    )
    homePageAId = createdHome.pageId
  }, 180_000)

  afterEach(() => {
    sessionRef.current = null
    configureSiteApiRuntimeDeps(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fixture?.close()
    if (tempStaticRoot) {
      await rm(tempStaticRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('④-a HTTP 鉴权、同源 Origin、Content-Type、入参白名单与 RBAC 角色门禁严格拦截', async () => {
    // 未登录 -> 401
    const unauthGet = await listSiteDomainsRoute(getReq('/api/site/domains'))
    expect(unauthGet.status).toBe(401)
    expect(unauthGet.headers.get('cache-control')).toBe('private, no-store')

    const unauthPost = await bindSiteDomainRoute(mutationReq('/api/site/domains', 'POST', { hostname: CUSTOM_HOST_A }))
    expect(unauthPost.status).toBe(401)

    // 跨源 Origin -> 403
    actAs(TENANT_A, OWNER_A)
    const crossOrigin = await bindSiteDomainRoute(
      mutationReq('/api/site/domains', 'POST', { hostname: CUSTOM_HOST_A }, { origin: 'https://evil.attacker.example' }),
    )
    expect(crossOrigin.status).toBe(403)

    // 非 application/json -> 415
    const wrongMedia = await bindSiteDomainRoute(
      mutationReq('/api/site/domains', 'POST', '{"hostname":"trade.alpha-export.example"}', { contentType: 'text/plain' }),
    )
    expect(wrongMedia.status).toBe(415)

    // 客户端试图注入伪造 tenantId 或未知字段 -> 400 invalid_input
    const spoofTenant = await bindSiteDomainRoute(mutationReq('/api/site/domains', 'POST', { hostname: CUSTOM_HOST_A, tenantId: TENANT_B }))
    expect(spoofTenant.status).toBe(400)

    // 非法/保留域名 -> 400 invalid_input
    const reservedHost = await bindSiteDomainRoute(mutationReq('/api/site/domains', 'POST', { hostname: 'sub.sites.neutral-host.test' }))
    expect(reservedHost.status).toBe(400)

    // VIEWER 无 domain.manage / site.publish 写权限 -> 403 forbidden
    actAs(TENANT_A, VIEWER_A)
    const viewerBind = await bindSiteDomainRoute(mutationReq('/api/site/domains', 'POST', { hostname: CUSTOM_HOST_A }))
    expect(viewerBind.status).toBe(403)

    const viewerRollback = await rollbackSiteReleaseRoute(mutationReq(`/api/site/releases/${SITE_A}/rollback`, 'POST', {}), {
      params: Promise.resolve({ releaseId: SITE_A }),
    })
    expect(viewerRollback.status).toBe(403)

    // 非法 UUID 路由参数 -> 404 not_found
    actAs(TENANT_A, OWNER_A)
    const badVerifyUuid = await verifySiteDomainRoute(mutationReq('/api/site/domains/not-a-uuid/verify', 'POST', {}), {
      params: Promise.resolve({ domainId: 'not-a-uuid' }),
    })
    expect(badVerifyUuid.status).toBe(404)

    const badRollbackUuid = await rollbackSiteReleaseRoute(mutationReq('/api/site/releases/not-a-uuid/rollback', 'POST', {}), {
      params: Promise.resolve({ releaseId: 'not-a-uuid' }),
    })
    expect(badRollbackUuid.status).toBe(404)
  })

  it('④-b 端到端闭环：真实发布 V1/V2 + 自定义域名绑定/诚实待探测回执/失败落库/通过激活 + HTTP 一键原子回滚及买家站磁盘冷读核验', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', tempStaticRoot)
    resetDefaultStorefrontPublishBundle()

    // Step 1: 正式编译发布 V1 与 V2 到 STOREFRONT_STATIC_ROOT
    actAs(TENANT_A, OWNER_A)
    const pageV1 = buildHomePage('Alpha Storefront V1', staffFactAId)
    const pubV1 = await runPublishRelease(pageV1, 'en', {
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 1 },
    })
    expect(pubV1.ok).toBe(true)
    if (!pubV1.ok) throw new Error('Expected V1 publish to succeed')

    const pageV2 = buildHomePage('Alpha Storefront V2', staffFactAId)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE page SET draft_data = $1::jsonb, draft_version = 2 WHERE id = $2::uuid', [
        JSON.stringify({ schemaVersion: 1, locales: { en: pageV2 } }),
        homePageAId,
      ])
    })
    const pubV2 = await runPublishRelease(pageV2, 'en', {
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 2 },
    })
    expect(pubV2.ok).toBe(true)
    if (!pubV2.ok) throw new Error('Expected V2 publish to succeed')

    // Step 2: POST /api/site/domains 绑定自定义域名
    configureSiteApiRuntimeDeps({
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      dnsResolver: null,
    })

    const bindRes = await bindSiteDomainRoute(mutationReq('/api/site/domains', 'POST', { hostname: CUSTOM_HOST_A, isPrimary: false }))
    expect(bindRes.status).toBe(201)
    const bindJson = (await bindRes.json()) as {
      ok: boolean
      created: boolean
      domain: {
        id: string
        hostname: string
        status: string
        verification: { txtRecordName: string; txtRecordValue: string; cnameTarget: string }
      }
    }
    expect(bindJson.ok).toBe(true)
    expect(bindJson.created).toBe(true)
    expect(bindJson.domain.status).toBe('PENDING_DNS')
    const domainId = bindJson.domain.id

    // Step 3: 未配置实时 DNS 探测器时调用 /verify -> 诚实返回 probeExecuted: false 与 PENDING_PROBE，绝不谎报 HTTPS 已激活
    const honestPendingRes = await verifySiteDomainRoute(mutationReq(`/api/site/domains/${domainId}/verify`, 'POST', {}), {
      params: Promise.resolve({ domainId }),
    })
    expect(honestPendingRes.status).toBe(200)
    const honestPendingJson = (await honestPendingRes.json()) as {
      ok: boolean
      probeExecuted: boolean
      verificationState: string
      domain: { status: string; activatedAt: string | null }
    }
    expect(honestPendingJson.probeExecuted).toBe(false)
    expect(honestPendingJson.verificationState).toBe('PENDING_PROBE')
    expect(honestPendingJson.domain.status).toBe('PENDING_DNS')
    expect(honestPendingJson.domain.activatedAt).toBeNull()

    // 客户端试图在 /verify body 中塞入伪造 DNS 记录 -> 400 invalid_input 严格拒绝
    const spoofedDnsBodyRes = await verifySiteDomainRoute(
      mutationReq(`/api/site/domains/${domainId}/verify`, 'POST', {
        txtRecords: [bindJson.domain.verification.txtRecordValue],
      }),
      { params: Promise.resolve({ domainId }) },
    )
    expect(spoofedDnsBodyRes.status).toBe(400)

    // Step 4: 服务端 DNS 探测器返回不匹配记录 -> 持久化 FAILED 与 DNS_RECORD_MISMATCH
    configureSiteApiRuntimeDeps({
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      dnsResolver: async () => ({
        probeAvailable: true,
        txtRecords: ['platform-domain-verify=mismatch0000000000000000'],
        cnameRecords: ['wrong.target.example'],
      }),
    })
    const failVerifyRes = await verifySiteDomainRoute(mutationReq(`/api/site/domains/${domainId}/verify`, 'POST', {}), {
      params: Promise.resolve({ domainId }),
    })
    expect(failVerifyRes.status).toBe(200)
    const failVerifyJson = (await failVerifyRes.json()) as {
      verificationState: string
      domain: { status: string; failureReason: string | null }
    }
    expect(failVerifyJson.verificationState).toBe('FAILED')
    expect(failVerifyJson.domain).toMatchObject({ status: 'FAILED', failureReason: 'DNS_RECORD_MISMATCH' })

    // Step 5: 服务端 DNS 探测器返回匹配 TXT + CNAME -> 激活域名并同步写入 STOREFRONT_STATIC_ROOT/routes/<customHost>.json（指向当前在线 V2）
    configureSiteApiRuntimeDeps({
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      dnsResolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [expected.txtRecordValue],
        cnameRecords: [expected.cnameTarget],
        certificateStatus: 'ACTIVE',
      }),
    })
    const passVerifyRes = await verifySiteDomainRoute(mutationReq(`/api/site/domains/${domainId}/verify`, 'POST', {}), {
      params: Promise.resolve({ domainId }),
    })
    expect(passVerifyRes.status).toBe(200)
    const passVerifyJson = (await passVerifyRes.json()) as {
      verificationState: string
      staticRouteSynced: boolean
      domain: { status: string; sslStatus: string; failureReason: string | null }
    }
    expect(passVerifyJson.verificationState).toBe('ACTIVE')
    expect(passVerifyJson.staticRouteSynced).toBe(true)
    expect(passVerifyJson.domain).toMatchObject({ status: 'ACTIVE', sslStatus: 'ACTIVE', failureReason: null })

    // 从同一 STOREFRONT_STATIC_ROOT 磁盘冷读核验平台子域与已激活自定义域名，当前均为 V2
    const v2Sub = await fetchColdDiskStorefront(PLATFORM_HOST_A)
    const v2Custom = await fetchColdDiskStorefront(CUSTOM_HOST_A)
    expect(v2Sub.status).toBe(200)
    expect(v2Custom.status).toBe(200)
    expect(v2Sub.bodyText).toContain('Alpha Storefront V2')
    expect(v2Custom.bodyText).toContain('Alpha Storefront V2')

    // Step 6: 注入静态路由切换中途故障，调用 POST /api/site/releases/[v1.releaseId]/rollback -> 503，DB 与买家站一致保留 V2
    configureSiteApiRuntimeDeps({
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
      onBeforeRouteSwitch: async ({ index }) => {
        if (index === 1) {
          throw new Error('Simulated mid-cutover I/O fault')
        }
      },
    })
    const abortedRbRes = await rollbackSiteReleaseRoute(
      mutationReq(`/api/site/releases/${pubV1.releaseId}/rollback`, 'POST', { reason: 'Fault injection drill' }),
      { params: Promise.resolve({ releaseId: pubV1.releaseId }) },
    )
    expect(abortedRbRes.status).toBe(503)

    const relListAfterAbort = (await (await listSiteReleasesRoute(getReq('/api/site/releases'))).json()) as {
      site: { currentReleaseId: string }
    }
    expect(relListAfterAbort.site.currentReleaseId).toBe(pubV2.releaseId)
    expect((await fetchColdDiskStorefront(PLATFORM_HOST_A)).bodyText).toContain('Alpha Storefront V2')
    expect((await fetchColdDiskStorefront(CUSTOM_HOST_A)).bodyText).toContain('Alpha Storefront V2')

    // Step 7: 移除故障，正常执行 POST /api/site/releases/[v1.releaseId]/rollback -> 200，DB 指针与买家站双域名立即切回 V1
    configureSiteApiRuntimeDeps({
      systemDb: workerDb,
      staticRootDir: tempStaticRoot,
    })
    const rbRes = await rollbackSiteReleaseRoute(
      mutationReq(`/api/site/releases/${pubV1.releaseId}/rollback`, 'POST', { reason: 'Emergency rollback to V1' }),
      {
        params: Promise.resolve({ releaseId: pubV1.releaseId }),
      },
    )
    expect(rbRes.status).toBe(200)
    const rbJson = (await rbRes.json()) as {
      ok: boolean
      rolledBackToReleaseId: string
      newReleaseId: string
      switchedHostnames: string[]
    }
    expect(rbJson.ok).toBe(true)
    expect(rbJson.rolledBackToReleaseId).toBe(pubV1.releaseId)
    expect(rbJson.switchedHostnames).toEqual([CUSTOM_HOST_A, PLATFORM_HOST_A].sort())

    const relListAfterRb = (await (await listSiteReleasesRoute(getReq('/api/site/releases'))).json()) as {
      site: { currentReleaseId: string }
      releases: Array<{ id: string; status: string; rollbackOfId: string | null }>
    }
    expect(relListAfterRb.site.currentReleaseId).toBe(rbJson.newReleaseId)
    expect(relListAfterRb.releases.find((r) => r.id === rbJson.newReleaseId)).toMatchObject({
      status: 'LIVE',
      rollbackOfId: pubV1.releaseId,
    })

    const rbSub = await fetchColdDiskStorefront(PLATFORM_HOST_A)
    const rbCustom = await fetchColdDiskStorefront(CUSTOM_HOST_A)
    expect(rbSub.bodyText).toContain('Alpha Storefront V1')
    expect(rbSub.bodyText).not.toContain('Alpha Storefront V2')
    expect(rbCustom.bodyText).toContain('Alpha Storefront V1')
    expect(rbCustom.bodyText).not.toContain('Alpha Storefront V2')

    // Step 8: DELETE /api/site/domains/[domainId] 二次确认主机名不匹配 -> 400；匹配后 -> 200 解绑并清理自定义域名静态路由文件
    const badUnbindRes = await deleteSiteDomainRoute(mutationReq(`/api/site/domains/${domainId}`, 'DELETE', { confirmHostname: 'wrong.hostname.example' }), {
      params: Promise.resolve({ domainId }),
    })
    expect(badUnbindRes.status).toBe(400)

    const okUnbindRes = await deleteSiteDomainRoute(mutationReq(`/api/site/domains/${domainId}`, 'DELETE', { confirmHostname: CUSTOM_HOST_A }), {
      params: Promise.resolve({ domainId }),
    })
    expect(okUnbindRes.status).toBe(200)
    const unbindJson = (await okUnbindRes.json()) as {
      ok: boolean
      staticRouteRemoved: boolean
      domain: { status: string; removedAt: string | null }
    }
    expect(unbindJson.ok).toBe(true)
    expect(unbindJson.staticRouteRemoved).toBe(true)
    expect(unbindJson.domain.status).toBe('REMOVED')
    expect(unbindJson.domain.removedAt).not.toBeNull()

    // 解绑后自定义域名静态路由已移除（404），而平台子域名继续正常提供 V1 服务
    expect((await fetchColdDiskStorefront(CUSTOM_HOST_A)).status).toBe(404)
    expect((await fetchColdDiskStorefront(PLATFORM_HOST_A)).bodyText).toContain('Alpha Storefront V1')
  }, 120_000)
})
