// Wave 4 Track-5 P1 C6-FACT-QA-LOCATION-PG 独立 PostgreSQL / PGlite 验收测试（J2-03）：
// 覆盖 1018_c6_fact_qa_location.sql（c6_member_publish_release 递归提取 $fact 的 page_id / locale / RFC 6901 pointer）
// 与 apps/admin/src/server/release-qa-report.ts（readReleaseQaReport 返回非空 pageId、保留无 pageId 旧行精确键白名单、隐藏 fix_url）：
//   1) 支持 AuthoredSpecPageEntry（{ id, route, locale, document }）与 SitePageInput（{ id, route, document: { locales } }）双结构，
//      RFC 6901 转义（~ -> ~0，/ -> ~1）与 @platform/core scanFactRefs 完全一致；
//   2) 同页不同区块重复引用同一未确认事实时，按各自 pointer 生成独立 BLOCKER qa_finding；
//   3) 逐条确认事实后重新发起发布，阻断项精确按 2 -> 1 -> 0 收敛并在清零后推进 LIVE，且历史 FAILED 版本报告保持冻结不变；
//   4) 非本站点 page_id 或无 page_id 的质检条目安全回退为 page_id = NULL，readReleaseQaReport 对 page_id IS NULL 行不附加 pageId 属性，
//      且跨租户读取严格返回 not_found。

import { AppError, scanFactRefs } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { readReleaseQaReport } from '../src/server/release-qa-report'
import type { AdminSession } from '../src/server/session'

const uid = (n: number) => `1018c600-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const OWNER_B = uid(12)
const SITE_A = uid(21)
const SITE_B = uid(22)
const PAGE_HOME_A = uid(31)
const PAGE_ABOUT_A = uid(32)
const PAGE_FOREIGN_B = uid(33)

async function expectValidationBlocked(promise: Promise<unknown>): Promise<{ releaseId: string; qaReportId: string; blockingCount: number }> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError & { details?: Record<string, unknown> }
    expect(appErr.code).toBe('validation_failed')
    const details = (appErr.details ?? {}) as { releaseId: string; qaReportId: string; blockingCount: number }
    expect(details.releaseId).toMatch(/^[0-9a-f-]{36}$/i)
    return details
  }
  throw new Error('Expected publishSiteReleaseInDb to be blocked by QA findings')
}

describe('C6-FACT-QA-LOCATION-PG · 发布质检未确认/过期事实精确落库定位（page_id / locale / RFC 6901 pointer）真库验收', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    expect(files.some((f) => f.name.includes('c6_fact_qa_location'))).toBe(true)
    fx = await createTestDb({ files })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'c6-loc-alpha', 'C6 Location Alpha Sdn. Bhd.', '质检定位甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'c6-loc-bravo', 'C6 Location Bravo Ltd.', '质检定位乙', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner.a@c6-loc.example', 'Owner A'),
           ($2::uuid, 'owner.b@c6-loc.example', 'Owner B')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $3::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($2::uuid, $4::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, SITE_B, TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, route, page_type)
         VALUES
           ($1::uuid, $4::uuid, $6::uuid, '/', 'HOME'),
           ($2::uuid, $4::uuid, $6::uuid, '/about', 'ABOUT'),
           ($3::uuid, $5::uuid, $7::uuid, '/', 'HOME')`,
        [PAGE_HOME_A, PAGE_ABOUT_A, PAGE_FOREIGN_B, TENANT_A, TENANT_B, SITE_A, SITE_B],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 跨页面双结构（AuthoredSpecPageEntry + SitePageInput）与 RFC 6901 转义指针精确定位，逐条确认按 2 -> 1 -> 0 收敛上线且旧报告冻结', async () => {
    const repos = createPgDatabaseRepositories(adminDb)
    const sessionA: AdminSession = { tenantId: TENANT_A, userId: OWNER_A }
    const sessionB: AdminSession = { tenantId: TENANT_B, userId: OWNER_B }

    const draftCap = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_annual_capacity',
      value: { t: 'text', text: '500,000 units/year' },
      origin: 'OWNER_INPUT',
    })
    const draftYears = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_export_years',
      value: { t: 'number', n: 15, unit: 'years' },
      origin: 'OWNER_INPUT',
    })

    const homeEnDoc = {
      root: { props: { title: 'Home' } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'hero-1',
            headline: { $fact: draftCap.id },
          },
        },
      ],
    }
    const aboutZhDoc = {
      root: { props: { title: '关于我们' } },
      content: [
        {
          type: 'FactoryStory',
          props: {
            id: 'story-1',
            meta: {
              'a/b~c': { $fact: draftYears.id },
            },
          },
        },
      ],
    }

    // 与 @platform/core scanFactRefs 的 RFC 6901 指针逐字对齐
    expect(scanFactRefs(homeEnDoc).refs[0]?.pointer).toBe('/content/0/props/headline')
    expect(scanFactRefs(aboutZhDoc).refs[0]?.pointer).toBe('/content/0/props/meta/a~1b~0c')

    const specJson = {
      schemaVersion: '1.0',
      pages: [
        {
          id: PAGE_HOME_A,
          route: '/',
          locale: 'en',
          document: homeEnDoc,
        },
        {
          id: PAGE_ABOUT_A,
          route: '/about',
          document: {
            locales: {
              'zh-CN': aboutZhDoc,
            },
          },
        },
      ],
    }

    // 第 1 次发布：2 条未确认事实 -> 2 条带 pageId/locale/pointer 的 BLOCKER
    const rel1Id = uid(101)
    const blocked1 = await expectValidationBlocked(
      repos.publishSiteReleaseInDb({
        releaseId: rel1Id,
        tenantId: TENANT_A,
        userId: OWNER_A,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson,
        factCheckJson: { ok: true },
        storagePrefix: `releases/${TENANT_A}/${rel1Id}/`,
      }),
    )
    expect(blocked1.blockingCount).toBe(2)

    const report1 = await readReleaseQaReport(adminDb, sessionA, rel1Id)
    expect(report1.report?.status).toBe('FAILED')
    expect(report1.report?.blockingCount).toBe(2)
    const findings1 = (report1.report?.findings ?? []) as Array<Record<string, unknown>>
    expect(findings1).toHaveLength(2)
    expect(findings1).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'BLOCKER',
          code: 'unconfirmed_fact',
          pageId: PAGE_HOME_A,
          locale: 'en',
          pointer: '/content/0/props/headline',
        }),
        expect.objectContaining({
          severity: 'BLOCKER',
          code: 'unconfirmed_fact',
          pageId: PAGE_ABOUT_A,
          locale: 'zh-CN',
          pointer: '/content/0/props/meta/a~1b~0c',
        }),
      ]),
    )
    for (const f of findings1) {
      expect('fix_url' in f).toBe(false)
      expect('fixUrl' in f).toBe(false)
    }

    // 跨租户不可读取 TENANT_A 的质检报告
    await expect(readReleaseQaReport(adminDb, sessionB, rel1Id)).rejects.toMatchObject({ code: 'not_found' })

    // 确认第 1 条事实后第 2 次发布：阻断项收敛为 1 条（仅剩 /about zh-CN）
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: draftCap.id })
    const rel2Id = uid(102)
    const blocked2 = await expectValidationBlocked(
      repos.publishSiteReleaseInDb({
        releaseId: rel2Id,
        tenantId: TENANT_A,
        userId: OWNER_A,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson,
        factCheckJson: { ok: true },
        storagePrefix: `releases/${TENANT_A}/${rel2Id}/`,
      }),
    )
    expect(blocked2.blockingCount).toBe(1)

    const report2 = await readReleaseQaReport(adminDb, sessionA, rel2Id)
    const findings2 = (report2.report?.findings ?? []) as Array<Record<string, unknown>>
    expect(findings2).toHaveLength(1)
    expect(findings2[0]).toMatchObject({
      pageId: PAGE_ABOUT_A,
      locale: 'zh-CN',
      pointer: '/content/0/props/meta/a~1b~0c',
    })

    // 确认第 2 条事实后第 3 次发布：阻断项清零并推进为 LIVE
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: draftYears.id })
    const rel3Id = uid(103)
    const live3 = await repos.publishSiteReleaseInDb({
      releaseId: rel3Id,
      tenantId: TENANT_A,
      userId: OWNER_A,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      specJson,
      factCheckJson: { ok: true },
      storagePrefix: `releases/${TENANT_A}/${rel3Id}/`,
    })
    expect(live3.status).toBe('LIVE')
    const report3 = await readReleaseQaReport(adminDb, sessionA, rel3Id)
    expect(report3.report?.status).toBe('PASSED')
    expect(report3.report?.blockingCount).toBe(0)
    expect(report3.report?.findings).toEqual([])

    // 回读历史 FAILED 版本 rel1Id：仍保留当时的 2 条冻结阻断记录
    const report1Frozen = await readReleaseQaReport(adminDb, sessionA, rel1Id)
    expect(report1Frozen.report?.blockingCount).toBe(2)
    expect(report1Frozen.report?.findings).toHaveLength(2)
  })

  it('2. 同页两处不同 pointer 重复引用同一未确认事实时生成 2 条独立定位，且未知/跨租户 page.id 回退 page_id=NULL（省略 pageId 键）', async () => {
    const repos = createPgDatabaseRepositories(adminDb)
    const sessionA: AdminSession = { tenantId: TENANT_A, userId: OWNER_A }

    const draftRepeat = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_repeat_metric',
      value: { t: 'text', text: 'ISO 9001 Pending' },
      origin: 'OWNER_INPUT',
    })

    const relRepeatId = uid(201)
    const blocked = await expectValidationBlocked(
      repos.publishSiteReleaseInDb({
        releaseId: relRepeatId,
        tenantId: TENANT_A,
        userId: OWNER_A,
        defaultLocale: 'en',
        locales: ['en'],
        specJson: {
          schemaVersion: '1.0',
          pages: [
            {
              id: PAGE_HOME_A,
              route: '/',
              locale: 'en',
              document: {
                content: [
                  { type: 'Hero', props: { primary: { $fact: draftRepeat.id } } },
                  { type: 'Stats', props: { secondary: { $fact: draftRepeat.id } } },
                ],
              },
            },
            {
              // 伪造指向他租户 PAGE_FOREIGN_B 且 route 不匹配本站点任何页面 -> page_id 应安全回退为 NULL，locale 非法也安全回退为 NULL
              id: PAGE_FOREIGN_B,
              route: '/nonexistent-foreign-route',
              locale: 'xx-INVALID',
              document: {
                content: [{ type: 'FooterNote', props: { claim: { $fact: draftRepeat.id } } }],
              },
            },
          ],
        },
        factCheckJson: { ok: true },
        storagePrefix: `releases/${TENANT_A}/${relRepeatId}/`,
      }),
    )
    expect(blocked.blockingCount).toBe(3)

    const rep = await readReleaseQaReport(adminDb, sessionA, relRepeatId)
    const findings = (rep.report?.findings ?? []) as Array<Record<string, unknown>>
    expect(findings).toHaveLength(3)

    const homeFindings = findings.filter((f) => f.pageId === PAGE_HOME_A)
    expect(homeFindings.map((f) => f.pointer).sort()).toEqual(['/content/0/props/primary', '/content/1/props/secondary'])

    const unmappedFinding = findings.find((f) => f.pointer === '/content/0/props/claim')
    expect(unmappedFinding).toBeDefined()
    expect('pageId' in (unmappedFinding ?? {})).toBe(false)
    expect(unmappedFinding?.locale).toBeNull()
  })
})
