// Independent C6-STALE-TRANSLATION-FINDING-PG acceptance test (C6-03/04).
// Uses full migrations in isolated PGlite with two synthetic tenants to verify idempotent WARNING stale_translation
// insertion during BUILDING candidate freeze, exclusion of foreign tenant / MANUAL_LOCKED / missing translation / disabled locale,
// non-blocking warning behavior, preservation of existing blockers and old reports, no raw fix_url leakage, and full rollback on failure.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import {
  listStaleTranslationFindings,
  recordStaleTranslationFindings,
  recordStaleTranslationFindingsInTx,
  STALE_TRANSLATION_FINDING_CODE,
} from '../src/release-stale-translation-findings.ts'

const tenantA = randomUUID()
const tenantB = randomUUID()
const siteA = randomUUID()
const siteB = randomUUID()
const ownerA = randomUUID()
const ownerB = randomUUID()
const staffId = randomUUID()

const homePageA = randomUUID()
const aboutPageA = randomUUID()
const homePageB = randomUUID()

let testDb: TestDb

const buildSettingsSnapshot = (locales: readonly string[]) =>
  JSON.stringify({
    schemaVersion: 1,
    defaultLocale: 'en',
    locales,
    theme: { id: 'industrial-slate' },
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquire' } } },
    footer: { columns: [], legal: { privacyPageId: randomUUID(), termsPageId: randomUUID() }, copyright: { en: 'Fixture' }, social: [], aiNotice: false },
    contact: { email: 'export@fixture.example' },
    seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Fixture site' } },
    analytics: {},
  })

const settingsSnapshotA = buildSettingsSnapshot(['en', 'zh-CN', 'zh-TW'])
const settingsSnapshotB = buildSettingsSnapshot(['en', 'zh-CN'])

function buildPageDoc(locales: readonly string[]): string {
  const map: Record<string, { root: { props: { title: string } }; content: [] }> = {}
  for (const loc of locales) {
    map[loc] = { root: { props: { title: `Page (${loc})` } }, content: [] }
  }
  return JSON.stringify({ schemaVersion: 1, locales: map })
}

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenantA}','c6-stale-a','Stale Tenant A','过期甲','VN','lighting','1.0','ACTIVE'),
      ('${tenantB}','c6-stale-b','Stale Tenant B','过期乙','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${ownerA}','owner-a@c6-stale.example','Owner A'),
      ('${ownerB}','owner-b@c6-stale.example','Owner B');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenantA}','${ownerA}','OWNER'),
      ('${tenantB}','${ownerB}','OWNER');
    INSERT INTO site(id,tenant_id,default_locale,locales,settings) VALUES
      ('${siteA}','${tenantA}','en',ARRAY['en','zh-CN','zh-TW'],'${settingsSnapshotA}'::jsonb),
      ('${siteB}','${tenantB}','en',ARRAY['en','zh-CN'],'${settingsSnapshotB}'::jsonb);
    RESET ROLE;`)
}, 120_000)

afterAll(async () => {
  await testDb?.close()
}, 30_000)

it('C6-03/04：冻结候选页幂等写入 STALE 译文警告，排除异户/锁定/缺译/未启用语种，不改阻断项且不透出 fix_url，修正后新候选无警告且旧报告不变，失败整笔回滚', async () => {
  const db = createDb(testDb.appDriver, { entry: 'all' })
  const homeVerA1 = randomUUID()
  const aboutVerA1 = randomUUID()
  const homeVerB1 = randomUUID()

  // 初始化页面、页面版本与翻译状态（含 STALE / MANUAL_LOCKED / 缺译 / 未启用语种 / 异户）
  await db.asPlatform({ staffId, reason: 'seed c6 stale translation fixture', tenantId: tenantA }, async (tx) => {
    const homeDoc = buildPageDoc(['en', 'zh-CN', 'zh-TW', 'es'])
    const aboutDocMissingZh = buildPageDoc(['en'])

    await tx.query(
      `INSERT INTO page(id,tenant_id,site_id,route,page_type,status,draft_data,draft_version) VALUES
        ($1,$2,$3,'/','HOME','READY',$4::jsonb,1),
        ($5,$2,$3,'/about','ABOUT','READY',$6::jsonb,1)`,
      [homePageA, tenantA, siteA, homeDoc, aboutPageA, aboutDocMissingZh],
    )
    await tx.query(
      `INSERT INTO page_version(id,tenant_id,page_id,version,data,author_type,author_id) VALUES
        ($1,$2,$3,1,$4::jsonb,'USER',$5),
        ($6,$2,$7,1,$8::jsonb,'USER',$5)`,
      [homeVerA1, tenantA, homePageA, homeDoc, ownerA, aboutVerA1, aboutPageA, aboutDocMissingZh],
    )
    // homePageA: zh-CN=STALE(应命中), zh-TW=MANUAL_LOCKED(排除), es=STALE但未启用(排除)
    // aboutPageA: zh-CN=STALE但版本文档缺译文(排除)
    await tx.query(
      `INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status,source_version_id) VALUES
        ($1,$2,'zh-CN','en','STALE',$3),
        ($1,$2,'zh-TW','en','MANUAL_LOCKED',$3),
        ($1,$2,'es','en','STALE',$3),
        ($1,$4,'zh-CN','en','STALE',$5)`,
      [tenantA, homePageA, homeVerA1, aboutPageA, aboutVerA1],
    )
  })

  // 异户 B 也构造一条 STALE 简中记录，确保不会串入租户 A
  await db.asPlatform({ staffId, reason: 'seed foreign tenant b stale', tenantId: tenantB }, async (tx) => {
    const bDoc = buildPageDoc(['en', 'zh-CN'])
    await tx.query(`INSERT INTO page(id,tenant_id,site_id,route,page_type,status,draft_data,draft_version) VALUES ($1,$2,$3,'/','HOME','READY',$4::jsonb,1)`, [
      homePageB,
      tenantB,
      siteB,
      bDoc,
    ])
    await tx.query(`INSERT INTO page_version(id,tenant_id,page_id,version,data,author_type,author_id) VALUES ($1,$2,$3,1,$4::jsonb,'USER',$5)`, [
      homeVerB1,
      tenantB,
      homePageB,
      bDoc,
      ownerB,
    ])
    await tx.query(`INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status,source_version_id) VALUES ($1,$2,'zh-CN','en','STALE',$3)`, [
      tenantB,
      homePageB,
      homeVerB1,
    ])
  })

  // 候选 1：冻结 release_page 并新建 RUNNING 报告，预先写入 1 条既有 BLOCKER（核验不改既有阻断项）
  const release1 = randomUUID()
  const report1 = randomUUID()
  const blockerId = randomUUID()
  await db.asPlatform({ staffId, reason: 'freeze candidate 1 for stale translation qa', tenantId: tenantA }, async (tx) => {
    await tx.query(
      `INSERT INTO site_release(id,tenant_id,site_id,status,published_by,change_summary,settings_snapshot,publish_mode)
       VALUES ($1,$2,$3,'BUILDING',$4,'{"pages":["/","/about"]}'::jsonb,$5::jsonb,'MANUAL')`,
      [release1, tenantA, siteA, ownerA, settingsSnapshotA],
    )
    await tx.query(
      `INSERT INTO release_page(tenant_id,release_id,page_id,page_version_id,route,page_type) VALUES
        ($1,$2,$3,$4,'/','HOME'),
        ($1,$2,$5,$6,'/about','ABOUT')`,
      [tenantA, release1, homePageA, homeVerA1, aboutPageA, aboutVerA1],
    )
    await tx.query(`INSERT INTO qa_report(id,tenant_id,release_id,status,checker_version) VALUES ($1,$2,$3,'RUNNING','c6-test-1')`, [
      report1,
      tenantA,
      release1,
    ])
    await tx.query(
      `INSERT INTO qa_finding(id,tenant_id,report_id,severity,code,page_id,locale,pointer,message)
       VALUES ($1,$2,$3,'BLOCKER','missing_contact_channel',$4,'en','/settings/contact','pre-existing blocker')`,
      [blockerId, tenantA, report1, homePageA],
    )
  })

  // 首次写入：仅命中 homePageA + zh-CN 一条 WARNING stale_translation
  const firstRun = await recordStaleTranslationFindings(
    db,
    { staffId, reason: 'run stale translation qa pass 1', tenantId: tenantA },
    { releaseId: release1, reportId: report1 },
  )
  expect(firstRun.insertedCount).toBe(1)
  expect(firstRun.findings).toHaveLength(1)
  const finding = firstRun.findings[0]
  expect(finding).toMatchObject({
    reportId: report1,
    severity: 'WARNING',
    code: STALE_TRANSLATION_FINDING_CODE,
    pageId: homePageA,
    locale: 'zh-CN',
    pointer: '/locales/zh-CN',
    fixRef: { target: 'page_translation', pageId: homePageA, locale: 'zh-CN' },
  })
  expect(finding?.message.length).toBeGreaterThan(0)
  // 保持既有 GET 白名单，对外对象不含原始 fix_url 字段
  expect('fix_url' in (finding as unknown as Record<string, unknown>)).toBe(false)
  expect('fixUrl' in (finding as unknown as Record<string, unknown>)).toBe(false)

  // 同版 RUNNING 报告重复调用：幂等，不新增第二条
  const secondRun = await recordStaleTranslationFindings(
    db,
    { staffId, reason: 'run stale translation qa idempotent retry', tenantId: tenantA },
    { releaseId: release1, reportId: report1 },
  )
  expect(secondRun.insertedCount).toBe(0)
  expect(secondRun.findings).toHaveLength(1)
  expect(secondRun.findings[0]?.id).toBe(finding?.id)

  // 校验不改既有阻断项、不自动通过报告、不自动发布候选
  await db.asPlatform({ staffId, reason: 'verify blocker and statuses preserved', tenantId: tenantA }, async (tx) => {
    const relStatus = await tx.query<{ status: string }>('SELECT status FROM site_release WHERE id = $1::uuid', [release1])
    expect(relStatus.rows[0]?.status).toBe('BUILDING')
    const repStatus = await tx.query<{ status: string }>('SELECT status FROM qa_report WHERE id = $1::uuid', [report1])
    expect(repStatus.rows[0]?.status).toBe('RUNNING')
    const blockers = await tx.query<{ id: string }>("SELECT id FROM qa_finding WHERE report_id = $1::uuid AND severity = 'BLOCKER'", [report1])
    expect(blockers.rows.map((r) => r.id)).toEqual([blockerId])

    // 结束旧报告为 FAILED（因有既有阻断项），锁定旧报告历史
    await tx.query("UPDATE qa_report SET status = 'FAILED', finished_at = now() WHERE id = $1::uuid", [report1])
  })

  // 警告不阻断：仅含 stale_translation 警告的独立报告允许直接 PASSED
  const reportWarnOnly = randomUUID()
  await db.asPlatform({ staffId, reason: 'verify warning does not block qa pass', tenantId: tenantA }, async (tx) => {
    await tx.query(`INSERT INTO qa_report(id,tenant_id,release_id,status,checker_version) VALUES ($1,$2,$3,'RUNNING','c6-test-1')`, [
      reportWarnOnly,
      tenantA,
      release1,
    ])
    const res = await recordStaleTranslationFindingsInTx(tx, { tenantId: tenantA, releaseId: release1, reportId: reportWarnOnly })
    expect(res.insertedCount).toBe(1)
    await tx.query("UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid", [reportWarnOnly])
    const summary = await tx.query<{ status: string; blocking_count: number; warning_count: number }>(
      'SELECT status, blocking_count, warning_count FROM qa_report WHERE id = $1::uuid',
      [reportWarnOnly],
    )
    expect(summary.rows[0]).toEqual({ status: 'PASSED', blocking_count: 0, warning_count: 1 })
  })

  // 修正简中译文后新候选 2 无警告，且旧报告 1 保持不变
  const release2 = randomUUID()
  const report2 = randomUUID()
  await db.asPlatform({ staffId, reason: 'fix stale translation and freeze candidate 2', tenantId: tenantA }, async (tx) => {
    await tx.query("UPDATE translation_status SET status = 'UP_TO_DATE' WHERE tenant_id = $1::uuid AND page_id = $2::uuid AND locale = 'zh-CN'", [
      tenantA,
      homePageA,
    ])
    await tx.query(
      `INSERT INTO site_release(id,tenant_id,site_id,status,published_by,change_summary,settings_snapshot,publish_mode)
       VALUES ($1,$2,$3,'BUILDING',$4,'{"pages":["/"]}'::jsonb,$5::jsonb,'MANUAL')`,
      [release2, tenantA, siteA, ownerA, settingsSnapshotA],
    )
    await tx.query(`INSERT INTO release_page(tenant_id,release_id,page_id,page_version_id,route,page_type) VALUES ($1,$2,$3,$4,'/','HOME')`, [
      tenantA,
      release2,
      homePageA,
      homeVerA1,
    ])
    await tx.query(`INSERT INTO qa_report(id,tenant_id,release_id,status,checker_version) VALUES ($1,$2,$3,'RUNNING','c6-test-1')`, [
      report2,
      tenantA,
      release2,
    ])
  })

  const afterFix = await recordStaleTranslationFindings(
    db,
    { staffId, reason: 'run stale qa after fix', tenantId: tenantA },
    { releaseId: release2, reportId: report2 },
  )
  expect(afterFix.insertedCount).toBe(0)
  expect(afterFix.findings).toHaveLength(0)

  // 旧报告 1 仍保留原 1 条警告
  const oldFindings = await db.asPlatform({ staffId, reason: 'read old report findings', tenantId: tenantA }, (tx) =>
    listStaleTranslationFindings(tx, { tenantId: tenantA, reportId: report1 }),
  )
  expect(oldFindings).toHaveLength(1)
  expect(oldFindings[0]?.id).toBe(finding?.id)

  // 事务失败整笔回滚：将 homePageA 重新标回 STALE，在事务中写入后主动抛错，库中零新增
  const reportRollback = randomUUID()
  await db.asPlatform({ staffId, reason: 'prepare rollback test report', tenantId: tenantA }, async (tx) => {
    await tx.query("UPDATE translation_status SET status = 'STALE' WHERE tenant_id = $1::uuid AND page_id = $2::uuid AND locale = 'zh-CN'", [
      tenantA,
      homePageA,
    ])
    await tx.query(`INSERT INTO qa_report(id,tenant_id,release_id,status,checker_version) VALUES ($1,$2,$3,'RUNNING','c6-test-1')`, [
      reportRollback,
      tenantA,
      release2,
    ])
  })

  await expect(
    db.asPlatform({ staffId, reason: 'force rollback after stale finding write', tenantId: tenantA }, async (tx) => {
      const written = await recordStaleTranslationFindingsInTx(tx, { tenantId: tenantA, releaseId: release2, reportId: reportRollback })
      expect(written.insertedCount).toBe(1)
      throw new Error('forced_rollback_error')
    }),
  ).rejects.toThrow('forced_rollback_error')

  const afterRollback = await db.asPlatform({ staffId, reason: 'verify rollback zero findings', tenantId: tenantA }, (tx) =>
    listStaleTranslationFindings(tx, { tenantId: tenantA, reportId: reportRollback }),
  )
  expect(afterRollback).toHaveLength(0)

  // 非平台角色（app_user）调用被拒
  await expect(
    db.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      recordStaleTranslationFindingsInTx(tx, { tenantId: tenantA, releaseId: release2, reportId: reportRollback }),
    ),
  ).rejects.toMatchObject({ code: 'forbidden' })
}, 60_000)
