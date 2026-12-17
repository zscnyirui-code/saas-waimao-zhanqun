// C6-EDITOR-LOCALE-SNAPSHOT（P1 / C5-01/09 / C6-01/07）：
// 编辑器换语发布时保留其他已发布的有效首页语言快照验收锁测（全迁移隔离 PGlite + 真实发布仓储与进程内静态发布闭环，零外部网络）：
//   1) 首版发布 en 首页成为 LIVE，随后换到 zh-CN 发布新版后，唯一 LIVE 站点快照同时保留上一版已批准的 en 首页与新发布的 zh-CN 首页（反向切回 en 更新亦保留已发 zh-CN）；
//   2) 若另一语种存在从未批准发布的草稿，或已发布语种（en）同时存在尚未批准发布的新改草稿，换 zh-CN 发布时仅沿用上一版 LIVE 已批准的 en 快照，绝不夹带任何未批准草稿上线，且不破坏库内待续编草稿；
//   3) 若某旧语种已从站点启用语言列表（site.locales）中移除，重发时不再保留该已停用语种，且拒绝直接发布已停用语种；
//   4) 预检或受控事实质检失败时不切换 LIVE、不改旧版不可变快照，后续修复重发仍沿用当前唯一 LIVE 版本的已批准语言；
//   5) 单语站点同语发布与既有页面草稿版本守卫（版本冲突、未保存画布偏离、无权限拦截）100% 正常；
//   6) 非默认语言先行发布（简 → 英）：默认语言为 en 时先发布 zh-CN 首版不夹带未发 en 草稿，随后切换到 en 发布时完整保留上一版已发 zh-CN。

import { randomUUID } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { publishAction, saveDraftAction } from '../src/app/editor/actions'
import { publishReleaseAction } from '../src/app/editor/publish-action'
import { toPuckData } from '../src/editor/puck-data'
import { acquireEditLock, releaseEditLock } from '../src/server/editor-lifecycle'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const { sessionMock, getDbMock } = vi.hoisted(() => ({
  sessionMock: vi.fn<() => Promise<AdminSession>>(),
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/session', () => ({
  requireSession: sessionMock,
  currentSession: sessionMock,
}))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

interface AuthoredSpecEntry {
  readonly id: string | null
  readonly route: string
  readonly locale: string
  readonly document: PageData
}

interface SpecVersionRow {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly spec: {
    readonly schemaVersion?: string
    readonly locale?: string
    readonly pageId?: string | null
    readonly route?: string
    readonly draftVersion?: number
    readonly pages?: readonly AuthoredSpecEntry[]
  }
  readonly xmin: string
}

interface ReleaseRow {
  readonly id: string
  readonly status: string
  readonly spec_version_id: string | null
  readonly qa_report_id: string | null
  readonly storage_prefix: string | null
}

let fixture: TestDb
let db: Db
const outboundFetch = vi.fn<typeof fetch>()

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({
    engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite',
    files: loadMigrations(),
    cache: false,
  })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDbMock.mockResolvedValue(db)
}, 120_000)

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', 'local')
  configureStorefrontPublishTarget(null)
  sessionMock.mockReset()
  getDbMock.mockReset().mockResolvedValue(db)
  vi.stubGlobal('fetch', outboundFetch.mockReset().mockRejectedValue(new Error('No external network calls allowed')))
})

afterEach(() => {
  configureStorefrontPublishTarget(null)
  vi.unstubAllGlobals()
  expect(outboundFetch).not.toHaveBeenCalled()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await fixture?.close()
})

function buildHomeDocument(params: { title: string; headline: string; inquiryTitle: string; factId?: string }): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core Hero or InquiryForm block definition')
  const content: PageData['content'] = [
    {
      type: 'Hero',
      props: {
        ...structuredClone(hero.defaults),
        id: 'home-hero',
        headline: params.headline,
      },
    },
  ]
  if (params.factId) {
    content.push({
      type: 'FactoryStats',
      props: {
        id: 'home-stats',
        title: 'Verified Capacity',
        items: [{ label: 'Team', value: { $fact: params.factId } }],
      },
    })
  }
  content.push({
    type: 'InquiryForm',
    props: {
      ...structuredClone(form.defaults),
      id: 'home-inquiry',
      title: params.inquiryTitle,
    },
  })
  return {
    root: { props: { title: params.title } },
    content,
  }
}

async function seedSiteFixture(params: { slugPrefix: string; defaultLocale: SiteLocale; locales: readonly SiteLocale[]; hostname?: string }) {
  const tenantId = randomUUID()
  const siteId = randomUUID()
  const owner: AdminSession = { tenantId, userId: randomUUID() }
  const editor: AdminSession = { tenantId, userId: randomUUID() }
  const sales: AdminSession = { tenantId, userId: randomUUID() }
  const slug = `${params.slugPrefix}-${tenantId.slice(0, 8)}`

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, $2, 'Locale Snapshot Industrial Ltd', '多语快照制造厂', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    for (const [member, role] of [
      [owner, 'OWNER'],
      [editor, 'EDITOR'],
      [sales, 'SALES'],
    ] as const) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)`, [member.userId, `${member.userId}@example.test`, role])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')`, [tenantId, member.userId, role])
    }
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, $3, $4::text[])`, [
      siteId,
      tenantId,
      params.defaultLocale,
      [...params.locales],
    ])
    if (params.hostname) {
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [params.hostname, tenantId, siteId],
      )
    }
  })

  const repos = createPgDatabaseRepositories(db)
  const staffDraft = await repos.createDraftFactInDb({
    tenantId,
    userId: owner.userId,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'employee_count',
    origin: 'OWNER_INPUT',
    value: { t: 'number', n: 160 },
  })
  const staffFactId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: owner.userId }, factId: staffDraft.id })).confirmed.id

  return { tenantId, siteId, slug, owner, editor, sales, repos, staffFactId }
}

async function readSiteReleaseTruth(siteId: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const site = (
      await tx.query<{ current_release_id: string | null; locales: string[] }>(`SELECT current_release_id, locales FROM site WHERE id = $1::uuid`, [siteId])
    ).rows[0]
    const releases = (
      await tx.query<ReleaseRow>(
        `SELECT id, status, spec_version_id, qa_report_id, storage_prefix
           FROM site_release
          WHERE site_id = $1::uuid
          ORDER BY created_at ASC, id ASC`,
        [siteId],
      )
    ).rows
    const specs = (
      await tx.query<SpecVersionRow>(
        `SELECT id, version, status, spec, xmin::text AS xmin
           FROM site_spec_version
          WHERE site_id = $1::uuid
          ORDER BY version ASC`,
        [siteId],
      )
    ).rows
    return {
      currentReleaseId: site?.current_release_id ?? null,
      siteLocales: site?.locales ?? [],
      releases,
      specs,
    }
  })
}

function homePagesByLocale(specRow: SpecVersionRow | undefined): Map<string, PageData> {
  const map = new Map<string, PageData>()
  for (const entry of specRow?.spec.pages ?? []) {
    if (entry.route === '/') {
      if (map.has(entry.locale)) {
        throw new Error(`Duplicate home locale entry in spec.pages for ${entry.locale}`)
      }
      map.set(entry.locale, entry.document)
    }
  }
  return map
}

describe('C6-EDITOR-LOCALE-SNAPSHOT — 编辑器换语发布保留上一版已批准且仍启用的有效首页语言', () => {
  it('1. 首版发布 en 成为 LIVE，换到 zh-CN 发布新版后唯一 LIVE 快照同时保留已发 en 与新发 zh-CN（反向切回 en 更新亦保留已发 zh-CN）', async () => {
    const runtime = createPlatformBackendRuntime()
    const host = runtime.siteEngine.allocatePlatformSubdomain(randomUUID(), 'bilingual-keep-lamp')
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-keep',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
    })
    const tenantHost = runtime.siteEngine.allocatePlatformSubdomain(fx.tenantId, fx.slug)
    expect(tenantHost).not.toBe(host)
    const worker = createStorefrontWorker({ runtime })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
    })

    const enV1 = buildHomeDocument({
      title: 'Home EN · V1',
      headline: 'Industrial LED Luminaires EN V1',
      inquiryTitle: 'Request Export Quotation',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'en', enV1)

    // 第 1 版：店主发布 en 首页成为 LIVE
    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(enV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 1,
    })
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected rel1 en publish to succeed')
    expect(rel1.version).toBe(1)
    expect(rel1.status).toBe('LIVE')

    const afterV1 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV1.currentReleaseId).toBe(rel1.releaseId)
    expect(afterV1.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([rel1.releaseId])
    const v1SpecSnap = structuredClone(afterV1.specs[0])
    expect([...homePagesByLocale(v1SpecSnap).keys()]).toEqual(['en'])
    expect(homePagesByLocale(v1SpecSnap).get('en')).toStrictEqual(enV1)

    // 编辑切换到 zh-CN 保存简体首页草稿（draftVersion -> 2）
    sessionMock.mockResolvedValue(fx.editor)
    expect(await acquireEditLock(db, fx.editor, homePageId, 120)).toMatchObject({ acquired: true })
    const zhV1 = buildHomeDocument({
      title: '首页 简中 · V1',
      headline: '外贸工矿照明设备 简中首版',
      inquiryTitle: '获取外贸报价',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'zh-CN', 1, toPuckData(zhV1))).toStrictEqual({ ok: true, draftVersion: 2 })
    expect(await releaseEditLock(db, fx.editor, homePageId)).toStrictEqual({ released: true })

    // 店主在 zh-CN 视角先做预检（不切版），再正式发布第 2 版
    sessionMock.mockResolvedValue(fx.owner)
    expect(await publishAction(toPuckData(zhV1), 'zh-CN')).toStrictEqual({ ok: true })
    expect((await readSiteReleaseTruth(fx.siteId)).currentReleaseId).toBe(rel1.releaseId)

    const rel2 = await publishReleaseAction(toPuckData(zhV1), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected rel2 zh-CN publish to succeed')
    expect(rel2.version).toBe(2)
    expect(rel2.status).toBe('LIVE')

    const afterV2 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV2.currentReleaseId).toBe(rel2.releaseId)
    expect(afterV2.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([rel2.releaseId])
    expect(afterV2.releases.find((r) => r.id === rel1.releaseId)?.status).toBe('SUPERSEDED')
    // 历史 V1 快照完全不可变（spec 与 xmin 均未改写）
    expect(afterV2.specs[0]).toStrictEqual(v1SpecSnap)

    const v2HomeMap = homePagesByLocale(afterV2.specs[1])
    expect(new Set(v2HomeMap.keys())).toEqual(new Set(['en', 'zh-CN']))
    expect(v2HomeMap.get('en')).toStrictEqual(enV1)
    expect(v2HomeMap.get('zh-CN')).toStrictEqual(zhV1)

    // 静态编译产物同时具备上一版已批准 en（/）与新发布 zh-CN（/zh-CN）
    const resEnV2 = await worker.fetch(new Request(`https://${tenantHost}/`))
    expect(resEnV2.status).toBe(200)
    expect(await resEnV2.text()).toContain('Industrial LED Luminaires EN V1')
    const resZhV2 = await worker.fetch(new Request(`https://${tenantHost}/zh-CN`))
    expect(resZhV2.status).toBe(200)
    expect(await resZhV2.text()).toContain('外贸工矿照明设备 简中首版')

    // 反向切回 en 修改并发布第 3 版：更新 en 为 V2，同时继续保留 V2 已批准的 zh-CN
    const enV2 = buildHomeDocument({
      title: 'Home EN · V2',
      headline: 'Industrial LED Luminaires EN V2 Updated',
      inquiryTitle: 'Request Export Quotation',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'en', 2, toPuckData(enV2))).toStrictEqual({ ok: true, draftVersion: 3 })
    const v2SpecSnap = structuredClone(afterV2.specs[1])

    const rel3 = await publishReleaseAction(toPuckData(enV2), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 3,
    })
    expect(rel3.ok).toBe(true)
    if (!rel3.ok) throw new Error('expected rel3 en publish to succeed')
    expect(rel3.version).toBe(3)

    const afterV3 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV3.currentReleaseId).toBe(rel3.releaseId)
    expect(afterV3.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([rel3.releaseId])
    expect(afterV3.specs[0]).toStrictEqual(v1SpecSnap)
    expect(afterV3.specs[1]).toStrictEqual(v2SpecSnap)

    const v3HomeMap = homePagesByLocale(afterV3.specs[2])
    expect(new Set(v3HomeMap.keys())).toEqual(new Set(['en', 'zh-CN']))
    expect(v3HomeMap.get('en')).toStrictEqual(enV2)
    expect(v3HomeMap.get('zh-CN')).toStrictEqual(zhV1)
  })

  it('2. 绝不夹带未批准草稿：已发 en 存在未批准改稿且另一启用语种存在未发草稿时，换 zh-CN 发布仅沿用上一版 LIVE 已批准的 en 快照', async () => {
    const runtime = createPlatformBackendRuntime()
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-nodraft',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN', 'zh-TW'],
    })
    const tenantHost = runtime.siteEngine.allocatePlatformSubdomain(fx.tenantId, fx.slug)
    const worker = createStorefrontWorker({ runtime })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
    })

    const enApprovedV1 = buildHomeDocument({
      title: 'Approved EN Title V1',
      headline: 'APPROVED-EN-HEADLINE-V1',
      inquiryTitle: 'Approved EN Inquiry',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'en', enApprovedV1)

    // 先在 zh-TW 存一份从未批准发布的草稿（draftVersion -> 2）
    sessionMock.mockResolvedValue(fx.editor)
    const zhTwUnapproved = buildHomeDocument({
      title: 'Unapproved ZH-TW Draft',
      headline: 'UNAPPROVED-ZHTW-DRAFT-SECRET',
      inquiryTitle: '繁體未批准表單',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'zh-TW', 1, toPuckData(zhTwUnapproved))).toStrictEqual({ ok: true, draftVersion: 2 })

    // 店主仅发布 en（V1）：不得把未批准的 zh-TW 草稿夹带进 V1
    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(enApprovedV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected rel1 publish to succeed')

    const afterV1 = await readSiteReleaseTruth(fx.siteId)
    const v1HomeMap = homePagesByLocale(afterV1.specs[0])
    expect([...v1HomeMap.keys()]).toEqual(['en'])
    expect(v1HomeMap.get('en')).toStrictEqual(enApprovedV1)
    expect(JSON.stringify(afterV1.specs[0]?.spec)).not.toContain('UNAPPROVED-ZHTW-DRAFT-SECRET')

    // 编辑在 en 上继续修改并保存了一份尚未批准发布的新草稿（draftVersion -> 3）
    sessionMock.mockResolvedValue(fx.editor)
    const enUnapprovedV2 = buildHomeDocument({
      title: 'Unapproved EN Draft V2',
      headline: 'UNAPPROVED-EN-DRAFT-V2-DO-NOT-LEAK',
      inquiryTitle: 'Draft EN Inquiry V2',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'en', 2, toPuckData(enUnapprovedV2))).toStrictEqual({ ok: true, draftVersion: 3 })

    // 编辑随后切到 zh-CN 保存简体草稿（draftVersion -> 4），并由店主发布 zh-CN（V2）
    const zhCnApprovedV1 = buildHomeDocument({
      title: 'Approved ZH-CN Title V1',
      headline: 'APPROVED-ZHCN-HEADLINE-V1',
      inquiryTitle: '简体已批准询盘',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'zh-CN', 3, toPuckData(zhCnApprovedV1))).toStrictEqual({ ok: true, draftVersion: 4 })

    sessionMock.mockResolvedValue(fx.owner)
    const rel2 = await publishReleaseAction(toPuckData(zhCnApprovedV1), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 4,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected rel2 zh-CN publish to succeed')
    expect(rel2.version).toBe(2)

    // 核对 V2 数据库快照：必须且仅含 V1 已批准的 enApprovedV1 与本次批准的 zhCnApprovedV1，绝不含 enUnapprovedV2 或 zhTwUnapproved
    const afterV2 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV2.currentReleaseId).toBe(rel2.releaseId)
    const v2SpecRaw = JSON.stringify(afterV2.specs[1]?.spec)
    expect(v2SpecRaw).not.toContain('UNAPPROVED-EN-DRAFT-V2-DO-NOT-LEAK')
    expect(v2SpecRaw).not.toContain('UNAPPROVED-ZHTW-DRAFT-SECRET')

    const v2HomeMap = homePagesByLocale(afterV2.specs[1])
    expect(new Set(v2HomeMap.keys())).toEqual(new Set(['en', 'zh-CN']))
    expect(v2HomeMap.get('en')).toStrictEqual(enApprovedV1)
    expect(v2HomeMap.get('zh-CN')).toStrictEqual(zhCnApprovedV1)

    // 核对线上编译产物：英文首页仍为 V1 已批准文案，简体首页为本次新批准文案，未批准草稿零泄漏
    const liveEnHtml = await (await worker.fetch(new Request(`https://${tenantHost}/`))).text()
    expect(liveEnHtml).toContain('APPROVED-EN-HEADLINE-V1')
    expect(liveEnHtml).not.toContain('UNAPPROVED-EN-DRAFT-V2-DO-NOT-LEAK')
    expect(liveEnHtml).not.toContain('UNAPPROVED-ZHTW-DRAFT-SECRET')

    const liveZhCnHtml = await (await worker.fetch(new Request(`https://${tenantHost}/zh-CN`))).text()
    expect(liveZhCnHtml).toContain('APPROVED-ZHCN-HEADLINE-V1')
    expect(liveZhCnHtml).not.toContain('UNAPPROVED-EN-DRAFT-V2-DO-NOT-LEAK')

    // 核对编辑器草稿表：未发布的 enUnapprovedV2 草稿仍在 page.draft_data 中完好保留供后续继续编辑
    const stillSavedEnDraft = await loadHomeDraft(db, fx.owner, 'en')
    expect(stillSavedEnDraft.status).toBe('ok')
    if (stillSavedEnDraft.status === 'ok') {
      expect(stillSavedEnDraft.page).toStrictEqual(enUnapprovedV2)
    }
  })

  it('3. 停用语种不再保留：某旧语种从站点启用语言列表中移除后，重发时不再沿用该已停用语种，且旧版历史快照不可变', async () => {
    const runtime = createPlatformBackendRuntime()
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-disable',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
    })
    const tenantHost = runtime.siteEngine.allocatePlatformSubdomain(fx.tenantId, fx.slug)
    const worker = createStorefrontWorker({ runtime })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
    })

    const enV1 = buildHomeDocument({
      title: 'Disable Test EN V1',
      headline: 'DISABLE-TEST-EN-V1',
      inquiryTitle: 'EN Quote V1',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'en', enV1)

    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(enV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 1,
    })
    expect(rel1.ok).toBe(true)

    const zhV1 = buildHomeDocument({
      title: '停用测试 简中 V1',
      headline: 'DISABLE-TEST-ZHCN-V1',
      inquiryTitle: '简中询盘 V1',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'zh-CN', 1, toPuckData(zhV1))).toStrictEqual({ ok: true, draftVersion: 2 })
    const rel2 = await publishReleaseAction(toPuckData(zhV1), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected rel2 publish to succeed')

    const beforeDisable = await readSiteReleaseTruth(fx.siteId)
    const v2SpecBefore = structuredClone(beforeDisable.specs[1])
    expect(new Set(homePagesByLocale(v2SpecBefore).keys())).toEqual(new Set(['en', 'zh-CN']))

    // 商户在站点配置中停用 zh-CN，仅保留启用 ['en']
    await db.asTenant({ ...fx.owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE site SET locales = ARRAY['en']::text[] WHERE id = $1::uuid AND tenant_id = $2::uuid`, [fx.siteId, fx.tenantId])
    })

    // 尝试直接发布已停用语种 zh-CN（无论显式目标或双参调用）均必须拒绝且不产生候选
    const deniedGuarded = await publishReleaseAction(toPuckData(zhV1), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(deniedGuarded).toMatchObject({ ok: false, code: 'validation_failed' })

    const deniedLegacy = await publishReleaseAction(toPuckData(zhV1), 'zh-CN')
    expect(deniedLegacy).toMatchObject({ ok: false, code: 'validation_failed' })

    const afterDenied = await readSiteReleaseTruth(fx.siteId)
    expect(afterDenied.currentReleaseId).toBe(rel2.releaseId)
    expect(afterDenied.releases).toHaveLength(2)

    // 店主保存并重发仍启用的 en（V3）：新 LIVE 快照不再保留已停用的 zh-CN
    const enV2 = buildHomeDocument({
      title: 'Disable Test EN V2',
      headline: 'DISABLE-TEST-EN-V2-ONLY',
      inquiryTitle: 'EN Quote V2',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'en', 2, toPuckData(enV2))).toStrictEqual({ ok: true, draftVersion: 3 })

    const rel3 = await publishReleaseAction(toPuckData(enV2), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 3,
    })
    expect(rel3.ok).toBe(true)
    if (!rel3.ok) throw new Error('expected rel3 en publish to succeed')
    expect(rel3.version).toBe(3)

    const afterV3 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV3.currentReleaseId).toBe(rel3.releaseId)
    expect(afterV3.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([rel3.releaseId])
    // 历史 V2 快照仍然保留当时的双语记录且 xmin 未变
    expect(afterV3.specs[1]).toStrictEqual(v2SpecBefore)

    const v3HomeMap = homePagesByLocale(afterV3.specs[2])
    expect([...v3HomeMap.keys()]).toEqual(['en'])
    expect(v3HomeMap.get('en')).toStrictEqual(enV2)
    expect(JSON.stringify(afterV3.specs[2]?.spec)).not.toContain('DISABLE-TEST-ZHCN-V1')

    // 新版静态站点已无 /zh-CN 首页
    const enRes = await worker.fetch(new Request(`https://${tenantHost}/`))
    expect(enRes.status).toBe(200)
    expect(await enRes.text()).toContain('DISABLE-TEST-EN-V2-ONLY')
    const disabledZhRes = await worker.fetch(new Request(`https://${tenantHost}/zh-CN`))
    expect(disabledZhRes.status).toBe(404)
  })

  it('4. 质检失败不切换 LIVE 且旧版不改：换语发布命中结构或受控事实阻断时保持上一版 LIVE 原样，修复后仍沿用唯一 LIVE 已批准语言', async () => {
    const runtime = createPlatformBackendRuntime()
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-qa-fail',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
    })
    const tenantHost = runtime.siteEngine.allocatePlatformSubdomain(fx.tenantId, fx.slug)
    const worker = createStorefrontWorker({ runtime })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
    })

    // 另建一条专供 zh-CN 绑定的面积事实，便于单独触发 zh-CN 换语发布的数据库受控质检阻断
    const areaDraft1 = await fx.repos.createDraftFactInDb({
      tenantId: fx.tenantId,
      userId: fx.owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 6500, unit: 'sqm' },
    })
    const areaFact1Id = (await fx.repos.confirmFactInDb({ tenantId: fx.tenantId, actor: { type: 'USER', id: fx.owner.userId }, factId: areaDraft1.id }))
      .confirmed.id

    const enV1 = buildHomeDocument({
      title: 'QA Guard EN V1',
      headline: 'QA-GUARD-EN-LIVE-V1',
      inquiryTitle: 'EN Quote Form',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'en', enV1)

    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(enV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 1,
    })
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected baseline v1 publish to succeed')

    const v1Truth = await readSiteReleaseTruth(fx.siteId)
    const v1SpecSnap = structuredClone(v1Truth.specs[0])
    const v1EnHtml = await (await worker.fetch(new Request(`https://${tenantHost}/`))).text()
    expect(v1EnHtml).toContain('QA-GUARD-EN-LIVE-V1')

    // 保存绑定 areaFact1Id 的 zh-CN 草稿（draftVersion -> 2）
    const zhStaleCandidate = buildHomeDocument({
      title: '质检阻断测试 简中',
      headline: 'QA-BLOCKED-ZHCN-CANDIDATE',
      inquiryTitle: '简中报价表单',
      factId: areaFact1Id,
    })
    expect(await saveDraftAction(homePageId, 'zh-CN', 1, toPuckData(zhStaleCandidate))).toStrictEqual({ ok: true, draftVersion: 2 })

    // (a) 结构预检失败（删除必需询盘区块）：零候选落库，LIVE 不变
    const brokenNoInquiry: PageData = {
      root: zhStaleCandidate.root,
      content: zhStaleCandidate.content.filter((b) => b.type !== 'InquiryForm'),
    }
    const structuralBlocked = await publishReleaseAction(toPuckData(brokenNoInquiry), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(structuralBlocked).toMatchObject({ ok: false, code: 'validation_failed' })
    expect((await readSiteReleaseTruth(fx.siteId)).releases).toHaveLength(1)

    // (b) 确认新面积事实使 areaFact1Id 变为 SUPERSEDED，触发 c6_member_publish_release 受控质检阻断
    const areaDraft2 = await fx.repos.createDraftFactInDb({
      tenantId: fx.tenantId,
      userId: fx.owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 9200, unit: 'sqm' },
    })
    const confirmArea2 = await fx.repos.confirmFactInDb({
      tenantId: fx.tenantId,
      actor: { type: 'USER', id: fx.owner.userId },
      factId: areaDraft2.id,
    })
    expect(confirmArea2.supersededFactId).toBe(areaFact1Id)

    const qaBlocked = await publishReleaseAction(toPuckData(zhStaleCandidate), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(qaBlocked.ok).toBe(false)
    if (qaBlocked.ok || qaBlocked.code !== 'validation_failed') throw new Error('expected QA blocker on superseded areaFact1Id')
    expect(qaBlocked.issues.some((m) => m.includes(areaFact1Id))).toBe(true)
    expect(qaBlocked.releaseId).toBeTruthy()
    expect(qaBlocked.qaReportId).toBeTruthy()

    const afterQaBlocked = await readSiteReleaseTruth(fx.siteId)
    expect(afterQaBlocked.currentReleaseId).toBe(rel1.releaseId)
    expect(afterQaBlocked.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([rel1.releaseId])
    expect(afterQaBlocked.releases.find((r) => r.id === qaBlocked.releaseId)?.status).toBe('FAILED')
    // V1 历史规格与线上买家内容丝毫未变
    expect(afterQaBlocked.specs[0]).toStrictEqual(v1SpecSnap)
    expect(await (await worker.fetch(new Request(`https://${tenantHost}/`))).text()).toBe(v1EnHtml)

    // (c) 重绑最新已确认事实 areaDraft2.id 后重发 zh-CN：必须沿用唯一 LIVE（V1）的 enV1，绝不混入 FAILED 候选
    const zhFixed = buildHomeDocument({
      title: '质检修复通过 简中',
      headline: 'QA-PASSED-ZHCN-FIXED',
      inquiryTitle: '简中报价表单',
      factId: confirmArea2.confirmed.id,
    })
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = 3 WHERE id = $2::uuid`, [
        JSON.stringify({ schemaVersion: 1, locales: { en: enV1, 'zh-CN': zhFixed } }),
        homePageId,
      ])
    })

    const relRecovered = await publishReleaseAction(toPuckData(zhFixed), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 3,
    })
    expect(relRecovered.ok).toBe(true)
    if (!relRecovered.ok) throw new Error('expected recovered zh-CN publish to succeed')
    expect(relRecovered.status).toBe('LIVE')

    const afterRecovered = await readSiteReleaseTruth(fx.siteId)
    expect(afterRecovered.currentReleaseId).toBe(relRecovered.releaseId)
    expect(afterRecovered.specs[0]).toStrictEqual(v1SpecSnap)
    const recoveredSpec = afterRecovered.specs.find((s) => s.id === relRecovered.specVersionId)
    const recoveredHomeMap = homePagesByLocale(recoveredSpec)
    expect(new Set(recoveredHomeMap.keys())).toEqual(new Set(['en', 'zh-CN']))
    expect(recoveredHomeMap.get('en')).toStrictEqual(enV1)
    expect(recoveredHomeMap.get('zh-CN')).toStrictEqual(zhFixed)
  })

  it('5. 单语站点同语发布与页版本守卫 100% 正常：保留单语快照结构、乐观版本冲突、未存画布拦截与权限边界', async () => {
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-single',
      defaultLocale: 'en',
      locales: ['en'],
    })

    const singleV1 = buildHomeDocument({
      title: 'Single Locale EN V1',
      headline: 'SINGLE-LOCALE-EN-V1',
      inquiryTitle: 'Single Quote V1',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'en', singleV1)

    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(singleV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 1,
    })
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected single-locale v1 publish to succeed')

    const v1Truth = await readSiteReleaseTruth(fx.siteId)
    const v1SpecSnap = structuredClone(v1Truth.specs[0])
    expect(v1SpecSnap?.spec.pages).toStrictEqual([{ id: homePageId, route: '/', locale: 'en', document: singleV1 }])

    const singleV2 = buildHomeDocument({
      title: 'Single Locale EN V2',
      headline: 'SINGLE-LOCALE-EN-V2',
      inquiryTitle: 'Single Quote V2',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'en', 1, toPuckData(singleV2))).toStrictEqual({ ok: true, draftVersion: 2 })

    // 过期草稿版本号 -> conflict
    expect(
      await publishReleaseAction(toPuckData(singleV1), 'en', {
        siteId: fx.siteId,
        pageId: homePageId,
        expectedDraftVersion: 1,
      }),
    ).toMatchObject({ ok: false, code: 'conflict' })

    // 画布包含未保存修改 -> conflict
    const unsavedCanvas = buildHomeDocument({
      title: 'Unsaved Canvas',
      headline: 'UNSAVED-CANVAS',
      inquiryTitle: 'Single Quote V2',
      factId: fx.staffFactId,
    })
    expect(
      await publishReleaseAction(toPuckData(unsavedCanvas), 'en', {
        siteId: fx.siteId,
        pageId: homePageId,
        expectedDraftVersion: 2,
      }),
    ).toMatchObject({ ok: false, code: 'conflict' })

    // 单语站点尝试发布未启用 zh-CN -> validation_failed
    expect(
      await publishReleaseAction(toPuckData(singleV2), 'zh-CN', {
        siteId: fx.siteId,
        pageId: homePageId,
        expectedDraftVersion: 2,
      }),
    ).toMatchObject({ ok: false, code: 'validation_failed' })

    // SALES 无 site.publish 权限 -> forbidden
    sessionMock.mockResolvedValue(fx.sales)
    expect(
      await publishReleaseAction(toPuckData(singleV2), 'en', {
        siteId: fx.siteId,
        pageId: homePageId,
        expectedDraftVersion: 2,
      }),
    ).toMatchObject({ ok: false, code: 'forbidden' })

    // 以上拦截均未产生任何新发布记录或改写 V1
    const afterGuards = await readSiteReleaseTruth(fx.siteId)
    expect(afterGuards.currentReleaseId).toBe(rel1.releaseId)
    expect(afterGuards.releases).toHaveLength(1)
    expect(afterGuards.specs).toHaveLength(1)

    // 店主正常发布单语 V2 -> 推进 LIVE，旧版 V1 标为 SUPERSEDED 且快照不变
    sessionMock.mockResolvedValue(fx.owner)
    const rel2 = await publishReleaseAction(toPuckData(singleV2), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected single-locale v2 publish to succeed')
    expect(rel2.version).toBe(2)

    const afterV2 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV2.currentReleaseId).toBe(rel2.releaseId)
    expect(afterV2.releases.find((r) => r.id === rel1.releaseId)?.status).toBe('SUPERSEDED')
    expect(afterV2.specs[0]).toStrictEqual(v1SpecSnap)
    expect(afterV2.specs[1]?.spec.pages).toStrictEqual([{ id: homePageId, route: '/', locale: 'en', document: singleV2 }])
  })

  it('6. 非默认语种先行发布（简 → 英）：默认语言为 en 时先发布 zh-CN 不夹带未发 en 草稿，后切换到 en 发布时保留已发 zh-CN', async () => {
    const runtime = createPlatformBackendRuntime()
    const fx = await seedSiteFixture({
      slugPrefix: 'loc-zh-first',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
    })
    const tenantHost = runtime.siteEngine.allocatePlatformSubdomain(fx.tenantId, fx.slug)
    const worker = createStorefrontWorker({ runtime })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
    })

    const zhFirstV1 = buildHomeDocument({
      title: '简中先行首版',
      headline: 'ZH-FIRST-APPROVED-V1',
      inquiryTitle: '简中首发询盘',
      factId: fx.staffFactId,
    })
    const { pageId: homePageId } = await createHomeDraft(db, fx.owner, fx.siteId, 'zh-CN', zhFirstV1)

    // 同时存一份尚未批准发布的 en 草稿（draftVersion -> 2）
    const enUnapprovedDraft = buildHomeDocument({
      title: 'Unapproved EN Draft Before Zh First',
      headline: 'EN-UNAPPROVED-BEFORE-ZHFIRST',
      inquiryTitle: 'Unapproved EN Form',
      factId: fx.staffFactId,
    })
    sessionMock.mockResolvedValue(fx.editor)
    expect(await saveDraftAction(homePageId, 'en', 1, toPuckData(enUnapprovedDraft))).toStrictEqual({ ok: true, draftVersion: 2 })

    // 先行发布非默认语种 zh-CN（V1）：不夹带未批准 en 草稿，且静态编译兜底正常不报错
    sessionMock.mockResolvedValue(fx.owner)
    const rel1 = await publishReleaseAction(toPuckData(zhFirstV1), 'zh-CN', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected zh-CN first publish to succeed')

    const afterV1 = await readSiteReleaseTruth(fx.siteId)
    const v1SpecSnap = structuredClone(afterV1.specs[0])
    const v1HomeMap = homePagesByLocale(v1SpecSnap)
    expect([...v1HomeMap.keys()]).toEqual(['zh-CN'])
    expect(v1HomeMap.get('zh-CN')).toStrictEqual(zhFirstV1)
    expect(JSON.stringify(v1SpecSnap?.spec)).not.toContain('EN-UNAPPROVED-BEFORE-ZHFIRST')

    const v1RootHtml = await (await worker.fetch(new Request(`https://${tenantHost}/`))).text()
    expect(v1RootHtml).not.toContain('EN-UNAPPROVED-BEFORE-ZHFIRST')

    // 随后正式定稿 en 并切换到 en 发布（V2）：同时保留 V1 已批准的 zh-CN 与新批准的 en
    const enApprovedV1 = buildHomeDocument({
      title: 'Approved EN After Zh First',
      headline: 'EN-APPROVED-AFTER-ZHFIRST-V2',
      inquiryTitle: 'Approved EN Form',
      factId: fx.staffFactId,
    })
    expect(await saveDraftAction(homePageId, 'en', 2, toPuckData(enApprovedV1))).toStrictEqual({ ok: true, draftVersion: 3 })

    const rel2 = await publishReleaseAction(toPuckData(enApprovedV1), 'en', {
      siteId: fx.siteId,
      pageId: homePageId,
      expectedDraftVersion: 3,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected en second publish to succeed')
    expect(rel2.version).toBe(2)

    const afterV2 = await readSiteReleaseTruth(fx.siteId)
    expect(afterV2.specs[0]).toStrictEqual(v1SpecSnap)
    const v2HomeMap = homePagesByLocale(afterV2.specs[1])
    expect(new Set(v2HomeMap.keys())).toEqual(new Set(['en', 'zh-CN']))
    expect(v2HomeMap.get('en')).toStrictEqual(enApprovedV1)
    expect(v2HomeMap.get('zh-CN')).toStrictEqual(zhFirstV1)

    expect(await (await worker.fetch(new Request(`https://${tenantHost}/`))).text()).toContain('EN-APPROVED-AFTER-ZHFIRST-V2')
    expect(await (await worker.fetch(new Request(`https://${tenantHost}/zh-CN`))).text()).toContain('ZH-FIRST-APPROVED-V1')
  })
})
