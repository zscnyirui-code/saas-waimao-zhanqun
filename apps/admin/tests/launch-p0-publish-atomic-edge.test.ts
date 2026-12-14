// LAUNCH-P0-PUBLISH-ATOMIC-EDGE（C6 / C7 上线 P0 原子发布闭环锁测）：
// 1) 冷启动默认具备明确发布目标配置（local 默认内置目标 + STOREFRONT_STATIC_ROOT 静态目录镜像）；
//    staging/production 未配目标或显式禁用发布目标时失败关闭（不写库、绝不谎报成功）；
// 2) 发布回执 storagePrefix（releases/<tenantId>/<releaseId>/）与数据库 site_release、边缘 KV 指针及实际编译上传目录严格一致；
// 3) 已有 V1 在线时，V2 静态产物上传中途失败将整体回滚数据库发布事务，数据库指针、边缘 KV 与买家页面正文一致保留 V1；
// 4) 存储恢复后重试 V2 发布成功，按回执 storagePrefix 逐字节读回 V2 全部核心产物且与 Worker 响应逐字节一致，跨租户全程隔离。
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import {
  configureStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  resetDefaultStorefrontPublishBundle,
  runPublishRelease,
} from '../src/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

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

const NOW_ISO = '2026-12-14T16:30:00.000Z'
const fixedNow = () => new Date(NOW_ISO)

const TENANT_A = 'c6p0a000-0000-4000-8000-000000000001'
const SITE_A = 'c6p0a000-0000-4000-8000-000000000002'
const OWNER_A = 'c6p0a000-0000-4000-8000-000000000010'

const TENANT_B = 'c6p0b000-0000-4000-8000-000000000001'
const SITE_B = 'c6p0b000-0000-4000-8000-000000000002'
const OWNER_B = 'c6p0b000-0000-4000-8000-000000000010'

function buildHomePage(headline: string, staffFactId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} export manufacturing storefront.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-atomic-1',
          _v: 1,
          headline,
          subheadline: 'Verified factory-direct industrial luminaires.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-atomic-1',
          _v: 1,
          title: 'Factory Scale',
          items: [{ label: 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-atomic-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

describe(`LAUNCH-P0-PUBLISH-ATOMIC-EDGE — 默认发布目标、回执目录对齐、V2 中断保留 V1 与重试逐字节读回（${ENGINE}）`, () => {
  let fixture: TestDb
  let db: Db
  let tempStaticRoot = ''
  let productAId = ''
  let homePageAId = ''
  let staffFactAId = ''
  let efficacyFactAV1Id = ''

  function actAs(tenantId: string, userId: string): AdminSession {
    const s = { tenantId, userId }
    sessionRef.current = s
    return s
  }

  async function queryReleaseTruth(siteId: string, hostname: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const site = (await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [siteId])).rows[0]
      const route = (await tx.query<{ release_id: string | null }>('SELECT release_id FROM edge_route WHERE hostname = $1', [hostname])).rows[0]
      const releases = (
        await tx.query<{ id: string; status: string; storage_prefix: string | null; spec_version_id: string }>(
          'SELECT id, status, storage_prefix, spec_version_id FROM site_release WHERE site_id = $1::uuid ORDER BY created_at ASC, id ASC',
          [siteId],
        )
      ).rows
      const specs = (
        await tx.query<{ id: string; version: number }>('SELECT id, version FROM site_spec_version WHERE site_id = $1::uuid ORDER BY version ASC', [siteId])
      ).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        edgeRouteReleaseId: route?.release_id ?? null,
        releases,
        specs,
      }
    })
  }

  beforeAll(async () => {
    tempStaticRoot = await mkdtemp(path.join(os.tmpdir(), 'p0-publish-static-root-'))
    fixture = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'atomic-alpha-lamp', 'Atomic Alpha Lamp Sdn Bhd', '原子甲照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'atomic-beta-appliance', 'Atomic Beta Appliance Co Ltd', '原子乙电器', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner-a@atomic-alpha.test', 'Alpha Owner'),
           ($2::uuid, 'owner-b@atomic-beta.test', 'Beta Owner')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
           ($3::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B],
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
         VALUES
           ('atomic-alpha-lamp.sites.neutral-host.test', $1::uuid, $2::uuid, NULL, 'SUBDOMAIN_ONLY'),
           ('atomic-beta-appliance.sites.neutral-host.test', $3::uuid, $4::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [TENANT_A, SITE_A, TENANT_B, SITE_B],
      )
    })

    const repos = createPgDatabaseRepositories(db)
    const ext = createExtendedPgRepositories(db)

    // 对照租户 B 初始数据
    const staffDraftB = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 75 },
    })
    const staffFactB = (await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: staffDraftB.id })).confirmed
    await createHomeDraft(db, { tenantId: TENANT_B, userId: OWNER_B }, SITE_B, 'en', buildHomePage('Beta Baseline Storefront', staffFactB.id))

    // 目标租户 A 初始数据（含 ACTIVE 商品与已确认参数）
    const staffDraftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 220 },
    })
    staffFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: staffDraftA.id })).confirmed.id

    const prodA = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      sku: 'ATM-HB-300',
      modelNo: 'HB-300W',
      nameZh: '工业高棚灯 300W',
      slug: 'hb-300w',
      status: 'ACTIVE',
    })
    productAId = prodA.id

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', 'Atomic High Bay HB-300W', 'Heavy-duty LED high bay luminaire.', ARRAY['IP66'], ARRAY['Warehouses'], 'USER', $3::uuid)`,
        [TENANT_A, prodA.id, OWNER_A],
      )
    })

    const effDraftA1 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA.id,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 180, unit: 'lm/W' },
    })
    efficacyFactAV1Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftA1.id })).confirmed.id

    const createdHomeA = await createHomeDraft(db, { tenantId: TENANT_A, userId: OWNER_A }, SITE_A, 'en', buildHomePage('Alpha Atomic Home V1', staffFactAId))
    homePageAId = createdHomeA.pageId
  }, 120_000)

  afterEach(() => {
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    sessionRef.current = null
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fixture?.close()
    if (tempStaticRoot) {
      await rm(tempStaticRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('1. 缺目标失败关闭（不写库、不谎报成功）；冷启动默认发布目标自动生效且回执 storagePrefix 对齐真实编译目录', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Outbound network requests must not be called')
      }),
    )

    const sessionB = actAs(TENANT_B, OWNER_B)
    const homeB = await loadHomeDraft(db, sessionB, 'en')
    if (homeB.status !== 'ok' || !homeB.page) throw new Error('expected saved home draft for tenant B')
    const hostB = 'atomic-beta-appliance.sites.neutral-host.test'

    // (a) production 档位未配真目标/静态目录，或显式传入 storefrontTarget: null -> 必须失败关闭且零数据库发布写入
    vi.stubEnv('APP_PROFILE', 'production')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', '')
    resetDefaultStorefrontPublishBundle()
    const deniedProd = await runPublishRelease(homeB.page, 'en')
    expect(deniedProd).toMatchObject({ ok: false, code: 'failed' })

    vi.stubEnv('APP_PROFILE', 'local')
    const deniedNullTarget = await runPublishRelease(homeB.page, 'en', { storefrontTarget: null })
    expect(deniedNullTarget).toMatchObject({ ok: false, code: 'failed' })

    const truthBeforeB = await queryReleaseTruth(SITE_B, hostB)
    expect(truthBeforeB.currentReleaseId).toBeNull()
    expect(truthBeforeB.releases).toHaveLength(0)
    expect(truthBeforeB.specs).toHaveLength(0)

    // (b) 冷启动（不手工调用 configureStorefrontPublishTarget），配置本机/测试服 STOREFRONT_STATIC_ROOT 后直接发布上线
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', tempStaticRoot)
    resetDefaultStorefrontPublishBundle()

    const pubB = await runPublishRelease(homeB.page, 'en')
    expect(pubB.ok).toBe(true)
    if (!pubB.ok) throw new Error('expected cold-start default target publish to succeed')

    const expectedPrefixB = `releases/${TENANT_B}/${pubB.releaseId}/`
    expect(pubB.storagePrefix).toBe(expectedPrefixB)

    const bundle = getDefaultStorefrontPublishBundle()
    expect(bundle).not.toBeNull()
    if (!bundle) throw new Error('expected default storefront bundle')

    const routePointerB = await bundle.edgeKv.resolveHost(hostB)
    expect(routePointerB).toEqual({
      hostname: hostB,
      tenantId: TENANT_B,
      releaseId: pubB.releaseId,
      storagePrefix: `releases/${TENANT_B}/${pubB.releaseId}`,
    })

    const storedIndexB = await bundle.storage.getObject({
      tenantId: TENANT_B,
      path: `${pubB.storagePrefix}index.html`,
    })
    expect(storedIndexB).not.toBeNull()
    expect(Buffer.from(storedIndexB?.body ?? []).toString('utf8')).toContain('Beta Baseline Storefront')

    // 模拟另一个进程冷启动读取同一 STOREFRONT_STATIC_ROOT：清空内存缓存后仍可按回执目录与路由读回
    resetDefaultStorefrontPublishBundle()
    const coldReopenedBundle = getDefaultStorefrontPublishBundle()
    expect(await coldReopenedBundle?.edgeKv.resolveHost(hostB)).toEqual(routePointerB)
    const diskReadbackB = await coldReopenedBundle?.storage.getObject({
      tenantId: TENANT_B,
      path: `${pubB.storagePrefix}index.html`,
    })
    expect(Buffer.compare(Buffer.from(diskReadbackB?.body ?? []), Buffer.from(storedIndexB?.body ?? []))).toBe(0)
  }, 120_000)

  it('2. 已有 V1 时 V2 上传中途失败回滚 DB 并一致保留 V1；恢复后重试 V2 成功且按回执目录逐字节读回一致', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', '')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Outbound network requests must not be called')
      }),
    )

    let failOnPutAttempt: number | null = null
    let currentPutCount = 0

    // 在底层 storage.putObject 注入可控的中途上传故障，验证 siteEngine + edgeKv + PostgreSQL 三方原子一致性
    const baseRuntime = createPlatformBackendRuntime({ now: fixedNow })
    const origPutObject = baseRuntime.adapters.storage.putObject.bind(baseRuntime.adapters.storage)
    baseRuntime.adapters.storage.putObject = async (input) => {
      currentPutCount += 1
      if (failOnPutAttempt !== null && currentPutCount >= failOnPutAttempt) {
        throw new Error('Simulated object storage network interruption mid-upload')
      }
      return origPutObject(input)
    }

    const worker = createStorefrontWorker({ runtime: baseRuntime, nowMs: () => fixedNow().getTime() })
    const hostA = baseRuntime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'atomic-alpha-lamp')
    configureStorefrontPublishTarget({
      siteEngine: baseRuntime.siteEngine,
      edgeKv: baseRuntime.adapters.edgeKv,
      now: fixedNow,
    })

    const fetchBytes = async (pathname: string, expectedStatus = 200): Promise<Buffer> => {
      const res = await worker.fetch(new Request(`https://${hostA}${pathname}`))
      expect(res.status, pathname).toBe(expectedStatus)
      return Buffer.from(await res.arrayBuffer())
    }

    // Step 1: 正式发布 V1 上线
    const sessionA = actAs(TENANT_A, OWNER_A)
    const draftV1 = await loadHomeDraft(db, sessionA, 'en')
    if (draftV1.status !== 'ok' || !draftV1.page) throw new Error('expected V1 draft')

    const v1 = await runPublishRelease(draftV1.page, 'en', {
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 1 },
    })
    expect(v1.ok).toBe(true)
    if (!v1.ok) throw new Error('expected V1 publish to succeed')
    expect(v1.storagePrefix).toBe(`releases/${TENANT_A}/${v1.releaseId}/`)

    const v1HomeBytes = await fetchBytes('/')
    const v1CatalogBytes = await fetchBytes('/products')
    const v1DetailBytes = await fetchBytes('/products/hb-300w')
    const v1SearchBytes = await fetchBytes('/search-index.en.json')
    expect(v1HomeBytes.toString('utf8')).toContain('Alpha Atomic Home V1')
    expect(v1DetailBytes.toString('utf8')).toContain('180 lm/W')

    // Step 2: 更新已确认光效事实（180 -> 210 lm/W）与首页草稿 V2，并在第 2 个静态文件上传时注入中断错误
    const repos = createPgDatabaseRepositories(db)
    const effDraftA2 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productAId,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 210, unit: 'lm/W' },
    })
    const confirmEff2 = await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftA2.id })
    expect(confirmEff2.supersededFactId).toBe(efficacyFactAV1Id)

    const homePageV2 = buildHomePage('Alpha Atomic Home V2', staffFactAId)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE page SET draft_data = $1::jsonb, draft_version = 2 WHERE id = $2::uuid', [
        JSON.stringify({ schemaVersion: 1, locales: { en: homePageV2 } }),
        homePageAId,
      ])
    })

    currentPutCount = 0
    failOnPutAttempt = 2
    const interruptedV2 = await runPublishRelease(homePageV2, 'en', {
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 2 },
    })
    expect(interruptedV2.ok).toBe(false)
    if (interruptedV2.ok) throw new Error('expected interrupted V2 upload to fail')
    expect(interruptedV2.code).toBe('failed')
    expect(currentPutCount).toBe(2)

    // 核对中断后三方一致性：PostgreSQL 指针、site_release 状态、site_spec_version、edgeKv 与买家正文全部保留 V1！
    const truthAfterAbort = await queryReleaseTruth(SITE_A, hostA)
    expect(truthAfterAbort.currentReleaseId).toBe(v1.releaseId)
    expect(truthAfterAbort.edgeRouteReleaseId).toBe(v1.releaseId)
    expect(truthAfterAbort.releases).toEqual([
      {
        id: v1.releaseId,
        status: 'LIVE',
        storage_prefix: `releases/${TENANT_A}/${v1.releaseId}/`,
        spec_version_id: v1.specVersionId,
      },
    ])
    expect(truthAfterAbort.specs).toEqual([{ id: v1.specVersionId, version: 1 }])

    expect(await baseRuntime.adapters.edgeKv.resolveHost(hostA)).toEqual({
      hostname: hostA,
      tenantId: TENANT_A,
      releaseId: v1.releaseId,
      storagePrefix: `releases/${TENANT_A}/${v1.releaseId}`,
    })

    expect(Buffer.compare(await fetchBytes('/'), v1HomeBytes)).toBe(0)
    expect(Buffer.compare(await fetchBytes('/products'), v1CatalogBytes)).toBe(0)
    expect(Buffer.compare(await fetchBytes('/products/hb-300w'), v1DetailBytes)).toBe(0)
    expect(Buffer.compare(await fetchBytes('/search-index.en.json'), v1SearchBytes)).toBe(0)

    // Step 3: 存储恢复，重试 V2 发布 -> 成功切流至 V2，并按回执 storagePrefix 逐字节读回核对
    failOnPutAttempt = null
    currentPutCount = 0

    const v2 = await runPublishRelease(homePageV2, 'en', {
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 2 },
    })
    expect(v2.ok).toBe(true)
    if (!v2.ok) throw new Error('expected retried V2 publish to succeed')
    expect(v2.version).toBe(2)
    expect(v2.status).toBe('LIVE')
    expect(v2.releaseId).not.toBe(v1.releaseId)
    expect(v2.storagePrefix).toBe(`releases/${TENANT_A}/${v2.releaseId}/`)

    const truthAfterV2 = await queryReleaseTruth(SITE_A, hostA)
    expect(truthAfterV2.currentReleaseId).toBe(v2.releaseId)
    expect(truthAfterV2.edgeRouteReleaseId).toBe(v2.releaseId)
    expect(truthAfterV2.releases.find((r) => r.id === v1.releaseId)?.status).toBe('SUPERSEDED')
    expect(truthAfterV2.releases.find((r) => r.id === v2.releaseId)).toEqual({
      id: v2.releaseId,
      status: 'LIVE',
      storage_prefix: v2.storagePrefix,
      spec_version_id: v2.specVersionId,
    })

    expect(await baseRuntime.adapters.edgeKv.resolveHost(hostA)).toEqual({
      hostname: hostA,
      tenantId: TENANT_A,
      releaseId: v2.releaseId,
      storagePrefix: `releases/${TENANT_A}/${v2.releaseId}`,
    })

    const verifyPairs: ReadonlyArray<readonly [string, string]> = [
      ['/', 'index.html'],
      ['/products', 'products/index.html'],
      ['/products/hb-300w', 'products/hb-300w/index.html'],
      ['/search-index.en.json', 'search-index.en.json'],
    ]

    for (const [httpPath, relStorageFile] of verifyPairs) {
      const workerBytes = await fetchBytes(httpPath)
      const storedObj = await baseRuntime.adapters.storage.getObject({
        tenantId: TENANT_A,
        path: `${v2.storagePrefix}${relStorageFile}`,
      })
      expect(storedObj, `missing ${v2.storagePrefix}${relStorageFile}`).not.toBeNull()
      const storedBytes = Buffer.from(storedObj?.body ?? [])
      expect(Buffer.compare(storedBytes, workerBytes), `byte mismatch on ${relStorageFile}`).toBe(0)
    }

    const v2HomeHtml = (await fetchBytes('/')).toString('utf8')
    const v2DetailHtml = (await fetchBytes('/products/hb-300w')).toString('utf8')
    const v2SearchJson = (await fetchBytes('/search-index.en.json')).toString('utf8')
    expect(v2HomeHtml).toContain('Alpha Atomic Home V2')
    expect(v2DetailHtml).toContain('210 lm/W')
    expect(v2DetailHtml).not.toContain('180 lm/W')
    expect(v2SearchJson).toContain('210 lm/W')
    expect(v2SearchJson).not.toContain('180 lm/W')
  }, 120_000)
})
