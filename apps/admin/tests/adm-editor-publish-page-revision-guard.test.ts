// ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD（P0 / C6）：
// 独立的后台发布准备输入边界验收测试（全迁移隔离 PGlite + 受限 admin 入口 + 合成成员会话，零外部调用）：
//   1) 有效当前页（HOME 与非首页 CUSTOM /about）按授权站点、页面、语言与预期已保存草稿版本准备并发布，不把非首页草稿错写到首页；
//   2) 缺失上下文、缺失页面、未启用或未保存语种时明确拒绝，不退回发布首页；
//   3) 异站 / 跨租户站点或同租户多站错配时明确拒绝；
//   4) 并发保存推进草稿版本、传入过期版本号、或画布内容偏离已保存草稿版本时返回 conflict，不发布当前最新版本或未存画布；
//   5) 不受支持的模板路由页（如 PRODUCT /:slug）及无 site.publish 权限成员在候选创建前即被拒绝；
//   6) 以上所有可验证准备失败均不产生任何 site_spec_version / site_release / qa_report / release.publish 审计状态，既有线上指针保持不变。

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { saveDraftAction } from '../src/app/editor/actions'
import { publishReleaseAction } from '../src/app/editor/publish-action'
import { toPuckData } from '../src/editor/puck-data'
import { acquireEditLock, createSitePage, releaseEditLock } from '../src/server/editor-lifecycle'
import { createHomeDraft } from '../src/server/pages'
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

let fixture: TestDb
let db: Db
const network = vi.fn<typeof fetch>()

beforeAll(async () => {
  fixture = await createTestDb({
    engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite',
    files: loadMigrations(),
    cache: false,
  })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDbMock.mockResolvedValue(db)
}, 120_000)

beforeEach(() => {
  sessionMock.mockReset()
  getDbMock.mockReset()
  getDbMock.mockResolvedValue(db)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('No external network calls allowed')))
})

afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

afterAll(async () => {
  await fixture?.close()
})

function buildInquiryPage(title: string, formId: string, formTitle: string): PageData {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: formId,
          title: formTitle,
          extraFields: ['company'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process contact details solely to reply to this inquiry.',
          successMessage: 'Thank you for your inquiry.',
        },
      },
    ],
  }
}

interface ReleaseDbSnapshot {
  readonly currentReleaseId: string | null
  readonly specCount: number
  readonly releaseCount: number
  readonly qaReportCount: number
  readonly publishAuditCount: number
}

async function readReleaseDbSnapshot(siteId: string, tenantId: string): Promise<ReleaseDbSnapshot> {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const site = (await tx.query<{ current_release_id: string | null }>(`SELECT current_release_id FROM site WHERE id = $1::uuid`, [siteId])).rows[0]
    const specCount = Number(
      (await tx.query<{ c: string }>(`SELECT count(*)::text AS c FROM site_spec_version WHERE site_id = $1::uuid`, [siteId])).rows[0]?.c ?? '0',
    )
    const releaseCount = Number(
      (await tx.query<{ c: string }>(`SELECT count(*)::text AS c FROM site_release WHERE site_id = $1::uuid`, [siteId])).rows[0]?.c ?? '0',
    )
    const qaReportCount = Number(
      (await tx.query<{ c: string }>(`SELECT count(*)::text AS c FROM qa_report WHERE tenant_id = $1::uuid`, [tenantId])).rows[0]?.c ?? '0',
    )
    const publishAuditCount = Number(
      (await tx.query<{ c: string }>(`SELECT count(*)::text AS c FROM audit_log WHERE tenant_id = $1::uuid AND action = 'release.publish'`, [tenantId])).rows[0]
        ?.c ?? '0',
    )
    return {
      currentReleaseId: site?.current_release_id ?? null,
      specCount,
      releaseCount,
      qaReportCount,
      publishAuditCount,
    }
  })
}

async function readSpecJson(specVersionId: string): Promise<Record<string, unknown>> {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const row = (await tx.query<{ spec: Record<string, unknown> }>(`SELECT spec FROM site_spec_version WHERE id = $1::uuid`, [specVersionId])).rows[0]
    if (!row) throw new Error(`Missing site_spec_version ${specVersionId}`)
    return row.spec
  })
}

async function seedTenantFixture(slugPrefix: string) {
  const tenantId = randomUUID()
  const siteId = randomUUID()
  const owner: AdminSession = { tenantId, userId: randomUUID() }
  const editor: AdminSession = { tenantId, userId: randomUUID() }
  const sales: AdminSession = { tenantId, userId: randomUUID() }

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Guard Fixture Manufacturing Ltd', '发布边界测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `${slugPrefix}-${tenantId.slice(0, 8)}`],
    )
    for (const [member, role] of [
      [owner, 'OWNER'],
      [editor, 'EDITOR'],
      [sales, 'SALES'],
    ] as const) {
      await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)`, [member.userId, `${member.userId}@example.test`, role])
      await tx.query(`INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, member.userId, role])
    }
    await tx.query(`INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'])`, [siteId, tenantId])
  })

  const homeV1 = buildInquiryPage('Home · Saved v1', 'home-inq-1', 'Home Quote Form')
  const { pageId: homePageId } = await createHomeDraft(db, owner, siteId, 'en', homeV1)

  const aboutV1 = buildInquiryPage('About · Saved v1', 'about-inq-1', 'About Quote Form')
  const { pageId: aboutPageId } = await createSitePage(db, owner, {
    route: '/about',
    pageType: 'CUSTOM',
    locale: 'en',
    title: 'About · Saved v1',
    templatePage: aboutV1,
  })

  return { tenantId, siteId, owner, editor, sales, homePageId, homeV1, aboutPageId, aboutV1 }
}

describe('ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD — 编辑器发布准备输入边界与草稿版本守卫', () => {
  it('1. 有效当前页：首页与非首页 CUSTOM /about 均按匹配站点、页面、语种和已保存草稿版本发布，且发布非首页绝不覆盖已保存首页', async () => {
    const tA = await seedTenantFixture('guard-ok')

    // 先由编辑保存 /about 第 2 版草稿
    sessionMock.mockResolvedValue(tA.editor)
    expect(await acquireEditLock(db, tA.editor, tA.aboutPageId, 120)).toMatchObject({ acquired: true })
    const aboutV2 = buildInquiryPage('About · Saved v2', 'about-inq-1', 'About Quote Form v2')
    expect(await saveDraftAction(tA.aboutPageId, 'en', 1, toPuckData(aboutV2))).toEqual({ ok: true, draftVersion: 2 })
    expect(await releaseEditLock(db, tA.editor, tA.aboutPageId)).toEqual({ released: true })

    // 店主从首页（draftVersion = 1）发起第 1 次正式发布
    sessionMock.mockResolvedValue(tA.owner)
    const rel1 = await (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(
      toPuckData(tA.homeV1),
      'en',
      { siteId: tA.siteId, pageId: tA.homePageId, expectedDraftVersion: 1 },
    )
    expect(rel1.ok).toBe(true)
    if (!rel1.ok) throw new Error('expected home publish to succeed')
    expect(rel1.version).toBe(1)

    // 店主切换到 /about（draftVersion = 2）发起第 2 次正式发布：必须按 /about 当前页准备，保留首页 Home · Saved v1
    const rel2 = await (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(toPuckData(aboutV2), 'en', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 2,
    })
    expect(rel2.ok).toBe(true)
    if (!rel2.ok) throw new Error('expected custom /about publish to succeed')
    expect(rel2.version).toBe(2)

    const spec2 = await readSpecJson(rel2.specVersionId)
    expect(spec2.pageId).toBe(tA.aboutPageId)
    expect(spec2.route).toBe('/about')
    const pages = (spec2.pages as Array<{ id: string | null; route: string; locale: string; document: PageData }>) ?? []
    const homeEntry = pages.find((p) => p.route === '/' && p.locale === 'en')
    const aboutEntry = pages.find((p) => p.id === tA.aboutPageId && p.route === '/about' && p.locale === 'en')
    expect(homeEntry?.document.root.props.title).toBe('Home · Saved v1')
    expect(aboutEntry?.document.root.props.title).toBe('About · Saved v2')
  })

  it('2. 缺失与不可确认上下文：缺目标字段、页面不存在、语种不可确认或该语种尚未保存草稿时一律拒绝，不退回首页且零数据库发布状态写入', async () => {
    const tA = await seedTenantFixture('guard-missing')
    sessionMock.mockResolvedValue(tA.owner)

    // 先建立一个稳定线上基线版本 v1
    const baseline = await (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(
      toPuckData(tA.homeV1),
      'en',
      { siteId: tA.siteId, pageId: tA.homePageId, expectedDraftVersion: 1 },
    )
    expect(baseline.ok).toBe(true)
    const before = await readReleaseDbSnapshot(tA.siteId, tA.tenantId)
    expect(before.currentReleaseId).toBe(baseline.ok ? baseline.releaseId : null)

    const callPublish = (data: unknown, locale: unknown, target: unknown) =>
      (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(data, locale, target)

    // (a) 目标上下文不可确认（null / 空对象 / 缺 siteId / 缺 pageId / 非法 expectedDraftVersion）
    for (const invalidTarget of [
      null,
      {},
      { pageId: tA.aboutPageId, expectedDraftVersion: 1 },
      { siteId: tA.siteId, expectedDraftVersion: 1 },
      { siteId: tA.siteId, pageId: tA.aboutPageId, expectedDraftVersion: 0 },
      { siteId: tA.siteId, pageId: tA.aboutPageId, expectedDraftVersion: null },
      { siteId: 'not-a-uuid', pageId: tA.aboutPageId, expectedDraftVersion: 1 },
    ]) {
      const res = await callPublish(toPuckData(tA.aboutV1), 'en', invalidTarget)
      expect(res.ok).toBe(false)
    }

    // (b) 页面缺失（不存在或已删除的 pageId），严禁退回发布首页
    const missingPageRes = await callPublish(toPuckData(tA.homeV1), 'en', {
      siteId: tA.siteId,
      pageId: randomUUID(),
      expectedDraftVersion: 1,
    })
    expect(missingPageRes.ok).toBe(false)

    // (c) 语言不可确认（如 'fr' 或空串）或目标页在该启用语种（zh-CN）下尚无已保存草稿
    const badLocaleRes = await callPublish(toPuckData(tA.aboutV1), 'fr', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 1,
    })
    expect(badLocaleRes.ok).toBe(false)

    const unsavedLocaleRes = await callPublish(toPuckData(tA.aboutV1), 'zh-CN', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 1,
    })
    expect(unsavedLocaleRes.ok).toBe(false)

    const after = await readReleaseDbSnapshot(tA.siteId, tA.tenantId)
    expect(after).toStrictEqual(before)
  })

  it('3. 异站与跨站：跨租户 siteId/pageId 及同租户多站点作用域错配时明确拒绝，不产生任何候选或指针变更', async () => {
    const tA = await seedTenantFixture('guard-site-a')
    const tB = await seedTenantFixture('guard-site-b')
    sessionMock.mockResolvedValue(tA.owner)

    const baselineA = await (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(
      toPuckData(tA.homeV1),
      'en',
      { siteId: tA.siteId, pageId: tA.homePageId, expectedDraftVersion: 1 },
    )
    expect(baselineA.ok).toBe(true)

    const beforeA = await readReleaseDbSnapshot(tA.siteId, tA.tenantId)
    const beforeB = await readReleaseDbSnapshot(tB.siteId, tB.tenantId)

    const callPublish = (data: unknown, locale: unknown, target: unknown) =>
      (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(data, locale, target)

    // 跨租户异站组合
    for (const crossTarget of [
      { siteId: tB.siteId, pageId: tA.aboutPageId, expectedDraftVersion: 1 },
      { siteId: tA.siteId, pageId: tB.homePageId, expectedDraftVersion: 1 },
      { siteId: tB.siteId, pageId: tB.homePageId, expectedDraftVersion: 1 },
    ]) {
      const res = await callPublish(toPuckData(tA.homeV1), 'en', crossTarget)
      expect(res.ok).toBe(false)
    }

    expect(await readReleaseDbSnapshot(tA.siteId, tA.tenantId)).toStrictEqual(beforeA)
    expect(await readReleaseDbSnapshot(tB.siteId, tB.tenantId)).toStrictEqual(beforeB)

    // 同租户多站点合成连接替身：两个站点均归属当前租户，但 page 归属 site2 而请求声明 site1 -> 必须在准备阶段拒绝且零写事务
    const site1 = randomUUID()
    const site2 = randomUUID()
    const pageOnSite2 = randomUUID()
    let nonReadOnlyTxCount = 0
    const syntheticMultiSiteDb = {
      async asTenant(ctx: { readOnly?: boolean }, fn: (tx: { query: (sql: string, args?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) {
        if (!ctx.readOnly) nonReadOnlyTxCount += 1
        return fn({
          async query(sql: string, args: unknown[] = []) {
            if (sql.includes('FROM tenant') && sql.includes('membership')) {
              return { rows: [{ tenant_status: 'ACTIVE', membership_status: 'ACTIVE' }] }
            }
            if (sql.includes('app_member_can')) {
              return { rows: [{ allowed: true }] }
            }
            if (sql.includes('FROM site') && args.includes(site1)) {
              return { rows: [{ id: site1, default_locale: 'en', locales: ['en', 'zh-CN'] }] }
            }
            if (sql.includes('FROM page') && args.includes(pageOnSite2)) {
              // 若按 site_id 过滤则查无此页，若未过滤则 site_id 为 site2 != site1
              if (sql.includes('site_id') && args.includes(site1)) return { rows: [] }
              return {
                rows: [
                  {
                    id: pageOnSite2,
                    site_id: site2,
                    route: '/about',
                    page_type: 'CUSTOM',
                    status: 'DRAFT',
                    draft_version: 1,
                    draft_data: { schemaVersion: 1, locales: { en: tA.aboutV1 } },
                  },
                ],
              }
            }
            return { rows: [] }
          },
        })
      },
    } as unknown as Db

    getDbMock.mockResolvedValueOnce(syntheticMultiSiteDb)
    const multiSiteMismatch = await callPublish(toPuckData(tA.aboutV1), 'en', {
      siteId: site1,
      pageId: pageOnSite2,
      expectedDraftVersion: 1,
    })
    expect(multiSiteMismatch.ok).toBe(false)
    expect(nonReadOnlyTxCount).toBe(0)
  })

  it('4. 并发保存、过期版本与未保存画布偏离：返回 conflict，不发布最新入库版或未存画布，也不写入任何发布状态', async () => {
    const tA = await seedTenantFixture('guard-revision')
    sessionMock.mockResolvedValue(tA.owner)

    const baseline = await (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(
      toPuckData(tA.homeV1),
      'en',
      { siteId: tA.siteId, pageId: tA.homePageId, expectedDraftVersion: 1 },
    )
    expect(baseline.ok).toBe(true)

    // 另一会话并发将 /about 保存至 v2 与 v3
    sessionMock.mockResolvedValue(tA.editor)
    expect(await acquireEditLock(db, tA.editor, tA.aboutPageId, 120)).toMatchObject({ acquired: true })
    const aboutV2 = buildInquiryPage('About · Saved v2', 'about-inq-1', 'About Quote Form v2')
    expect(await saveDraftAction(tA.aboutPageId, 'en', 1, toPuckData(aboutV2))).toEqual({ ok: true, draftVersion: 2 })
    const aboutV3 = buildInquiryPage('About · Concurrent Saved v3', 'about-inq-1', 'About Quote Form v3')
    expect(await saveDraftAction(tA.aboutPageId, 'en', 2, toPuckData(aboutV3))).toEqual({ ok: true, draftVersion: 3 })
    expect(await releaseEditLock(db, tA.editor, tA.aboutPageId)).toEqual({ released: true })

    sessionMock.mockResolvedValue(tA.owner)
    const before = await readReleaseDbSnapshot(tA.siteId, tA.tenantId)
    const callPublish = (data: unknown, locale: unknown, target: unknown) =>
      (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(data, locale, target)

    // (a) 并发保存后仍持旧版本 expectedDraftVersion = 2 发起发布 -> conflict
    const concurrentStale = await callPublish(toPuckData(aboutV2), 'en', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 2,
    })
    expect(concurrentStale).toMatchObject({ ok: false, code: 'conflict' })

    // (b) 传入更早的过期版本号 expectedDraftVersion = 1（即便画布数据等于最新 v3） -> conflict
    const expiredVersion = await callPublish(toPuckData(aboutV3), 'en', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 1,
    })
    expect(expiredVersion).toMatchObject({ ok: false, code: 'conflict' })

    // (c) 传入尚未落库的未来版本号 expectedDraftVersion = 4 -> conflict
    const futureVersion = await callPublish(toPuckData(aboutV3), 'en', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 4,
    })
    expect(futureVersion).toMatchObject({ ok: false, code: 'conflict' })

    // (d) 版本号匹配 expectedDraftVersion = 3，但画布带有尚未保存的本地修改 -> conflict
    const unsavedCanvas = buildInquiryPage('About · Unsaved Local Draft', 'about-inq-1', 'About Quote Form Unsaved')
    const unsavedDiff = await callPublish(toPuckData(unsavedCanvas), 'en', {
      siteId: tA.siteId,
      pageId: tA.aboutPageId,
      expectedDraftVersion: 3,
    })
    expect(unsavedDiff).toMatchObject({ ok: false, code: 'conflict' })

    expect(await readReleaseDbSnapshot(tA.siteId, tA.tenantId)).toStrictEqual(before)
  })

  it('5. 页面不受支持与无发布权限：模板路由页（/:slug）与无 site.publish 授权成员在候选准备前被拒且零数据库发布状态写入', async () => {
    const tA = await seedTenantFixture('guard-unsupported')
    const templatePageId = randomUUID()
    const templateDoc = { schemaVersion: 1, locales: { en: tA.aboutV1 } }

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO page(id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
         VALUES ($1, $2, $3, '/products/:slug', 'PRODUCT', 'DRAFT', 1, $4::jsonb)`,
        [templatePageId, tA.tenantId, tA.siteId, JSON.stringify(templateDoc)],
      )
    })

    const before = await readReleaseDbSnapshot(tA.siteId, tA.tenantId)
    const callPublish = (data: unknown, locale: unknown, target: unknown) =>
      (publishReleaseAction as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof publishReleaseAction>>>)(data, locale, target)

    // 店主尝试从 PRODUCT /:slug 模板页准备发布 -> 页面不受支持（validation_failed），不退回发布首页
    sessionMock.mockResolvedValue(tA.owner)
    const unsupportedRes = await callPublish(toPuckData(tA.aboutV1), 'en', {
      siteId: tA.siteId,
      pageId: templatePageId,
      expectedDraftVersion: 1,
    })
    expect(unsupportedRes).toMatchObject({ ok: false, code: 'validation_failed' })

    // SALES 与未获常设授权的 EDITOR 发起发布 -> forbidden，且不创建任何候选版本
    for (const unauthorizedMember of [tA.sales, tA.editor]) {
      sessionMock.mockResolvedValue(unauthorizedMember)
      const denied = await callPublish(toPuckData(tA.aboutV1), 'en', {
        siteId: tA.siteId,
        pageId: tA.aboutPageId,
        expectedDraftVersion: 1,
      })
      expect(denied).toMatchObject({ ok: false, code: 'forbidden' })
    }

    expect(await readReleaseDbSnapshot(tA.siteId, tA.tenantId)).toStrictEqual(before)
  })
})
