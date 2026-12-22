// Independent B6-PINNED-CONTENT-PILLARS-READ acceptance test (B6-13 / B6-15).
// Verifies tenant-scoped read-only access to pinned industry pack content_pillars in full-migration isolated PGlite:
// exact pinned version returned after newer version published & old version retired, cross-tenant & non-member denial,
// SUSPENDED/CLOSED tenant denial, ONBOARDING unpinned handling, NULL pillars handling, and zero side effects.

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { getMerchantPinnedContentPillars, readMerchantPinnedContentPillarsInTx } from '../src/merchant-pinned-content-pillars.ts'

const PACK_CODE = 'b6_pillar_pack'
const PACK_NULL_CODE = 'b6_pillar_null'

const PILLARS_V1 = [
  { code: 'product_highlights', labels: { 'zh-CN': '产品亮点', en: 'Product Highlights' } },
  { code: 'application_cases', labels: { 'zh-CN': '应用案例', en: 'Application Cases' } },
  { code: 'factory_strength', labels: { 'zh-CN': '工厂实力', en: 'Factory Strength' } },
  { code: 'cert_knowledge', labels: { 'zh-CN': '认证知识', en: 'Certification Knowledge' } },
  { code: 'install_tips', labels: { 'zh-CN': '安装与使用技巧', en: 'Installation & Usage Tips' } },
  { code: 'expo_news', labels: { 'zh-CN': '展会动态', en: 'Trade Show Updates' } },
] as const

const PILLARS_V2 = [
  { code: 'product_highlights_v2', labels: { 'zh-CN': '二代产品亮点', en: 'Product Highlights V2' } },
  { code: 'sustainability_story', labels: { 'zh-CN': '低碳环保实践', en: 'Sustainability Story' } },
] as const

const PILLARS_V3_DRAFT = [{ code: 'draft_only_pillar', labels: { 'zh-CN': '草稿支柱', en: 'Draft Only Pillar' } }] as const

const tenantA = randomUUID() // pinned to v1.0 (will be retired)
const tenantB = randomUUID() // pinned to v2.0 (latest published)
const tenantNull = randomUUID() // pinned to pack with content_pillars = NULL
const tenantOnboarding = randomUUID() // ONBOARDING, unpinned
const tenantSuspended = randomUUID() // SUSPENDED, pinned to v1.0
const tenantClosed = randomUUID() // CLOSED, pinned to v1.0

const ownerA = randomUUID()
const viewerA = randomUUID()
const ownerB = randomUUID()
const ownerNull = randomUUID()
const ownerOnboarding = randomUUID()
const ownerSuspended = randomUUID()
const ownerClosed = randomUUID()
const outsider = randomUUID()
const staffId = randomUUID()

let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })

  await testDb.admin.exec(`
    SET ROLE app_platform;

    INSERT INTO industry_pack (code, names, enabled) VALUES
      ('${PACK_CODE}', '{"zh-CN":"支柱验收包","en":"Pillar Test Pack"}', true),
      ('${PACK_NULL_CODE}', '{"zh-CN":"空支柱包","en":"Null Pillar Pack"}', true);

    INSERT INTO pack_version (pack_id, version, status, changelog, content_pillars, published_at)
    SELECT id, '1.0', 'PUBLISHED', '{"zh-CN":"初始发布","en":"Initial release"}', '${JSON.stringify(PILLARS_V1)}'::jsonb, now() - interval '30 days'
      FROM industry_pack WHERE code = '${PACK_CODE}';

    INSERT INTO pack_version (pack_id, version, status, changelog, content_pillars, published_at)
    SELECT id, '2.0', 'PUBLISHED', '{"zh-CN":"升级内容支柱","en":"Updated content pillars"}', '${JSON.stringify(PILLARS_V2)}'::jsonb, now() - interval '2 days'
      FROM industry_pack WHERE code = '${PACK_CODE}';

    INSERT INTO pack_version (pack_id, version, status, changelog, content_pillars, published_at)
    SELECT id, '3.0', 'DRAFT', '{}'::jsonb, '${JSON.stringify(PILLARS_V3_DRAFT)}'::jsonb, NULL
      FROM industry_pack WHERE code = '${PACK_CODE}';

    INSERT INTO pack_version (pack_id, version, status, changelog, content_pillars, published_at)
    SELECT id, '1.0', 'PUBLISHED', '{"zh-CN":"无预设支柱","en":"No preset pillars"}', NULL, now() - interval '10 days'
      FROM industry_pack WHERE code = '${PACK_NULL_CODE}';

    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${tenantA}', 'b6-pillar-a', 'Pillar A Co', '支柱甲', 'CN', '${PACK_CODE}', '1.0', 'ACTIVE'),
      ('${tenantB}', 'b6-pillar-b', 'Pillar B Co', '支柱乙', 'CN', '${PACK_CODE}', '2.0', 'ACTIVE'),
      ('${tenantNull}', 'b6-pillar-null', 'Pillar Null Co', '空支柱丙', 'CN', '${PACK_NULL_CODE}', '1.0', 'ACTIVE'),
      ('${tenantOnboarding}', 'b6-pillar-onb', 'Pillar Onb Co', '待开通丁', 'CN', NULL, NULL, 'ONBOARDING'),
      ('${tenantSuspended}', 'b6-pillar-susp', 'Pillar Susp Co', '已暂停戊', 'CN', '${PACK_CODE}', '1.0', 'SUSPENDED'),
      ('${tenantClosed}', 'b6-pillar-closed', 'Pillar Closed Co', '已关闭己', 'CN', '${PACK_CODE}', '1.0', 'CLOSED');

    INSERT INTO user_account (id, email, display_name) VALUES
      ('${ownerA}', 'owner-a@b6-pillar.example', 'Owner A'),
      ('${viewerA}', 'viewer-a@b6-pillar.example', 'Viewer A'),
      ('${ownerB}', 'owner-b@b6-pillar.example', 'Owner B'),
      ('${ownerNull}', 'owner-null@b6-pillar.example', 'Owner Null'),
      ('${ownerOnboarding}', 'owner-onb@b6-pillar.example', 'Owner Onboarding'),
      ('${ownerSuspended}', 'owner-susp@b6-pillar.example', 'Owner Suspended'),
      ('${ownerClosed}', 'owner-closed@b6-pillar.example', 'Owner Closed'),
      ('${outsider}', 'outsider@b6-pillar.example', 'Outsider');

    INSERT INTO membership (tenant_id, user_id, role) VALUES
      ('${tenantA}', '${ownerA}', 'OWNER'),
      ('${tenantA}', '${viewerA}', 'VIEWER'),
      ('${tenantB}', '${ownerB}', 'OWNER'),
      ('${tenantNull}', '${ownerNull}', 'OWNER'),
      ('${tenantOnboarding}', '${ownerOnboarding}', 'OWNER'),
      ('${tenantSuspended}', '${ownerSuspended}', 'OWNER'),
      ('${tenantClosed}', '${ownerClosed}', 'OWNER');

    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await testDb?.close()
}, 30_000)

async function snapshotCounts() {
  const platformDb = createDb(testDb.appDriver, { entry: 'all' })
  return platformDb.asPlatform({ staffId, reason: 'snapshot counts for b6 pinned pillars read' }, async (tx) => {
    const { rows } = await tx.query<{
      tenants: string
      packs: string
      versions: string
      audits: string
    }>(`
      SELECT (SELECT count(*)::text FROM tenant) AS tenants,
             (SELECT count(*)::text FROM industry_pack) AS packs,
             (SELECT count(*)::text FROM pack_version) AS versions,
             (SELECT count(*)::text FROM audit_log) AS audits
    `)
    return rows[0]
  })
}

async function expectAppError(promise: Promise<unknown>, code: AppError['code']) {
  try {
    await promise
    throw new Error(`Expected AppError(${code}) but promise resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
  }
}

describe('B6-PINNED-CONTENT-PILLARS-READ', () => {
  it('returns exact pinned v1.0 pillars for Tenant A and v2.0 pillars for Tenant B (ignoring v3.0 draft) with zero side effects', async () => {
    const db = createDb(testDb.appDriver, { entry: 'admin' })
    const before = await snapshotCounts()

    const ownerAResult = await getMerchantPinnedContentPillars(db, { tenantId: tenantA, userId: ownerA })
    expect(ownerAResult).toEqual({
      tenantId: tenantA,
      packCode: PACK_CODE,
      packVersion: '1.0',
      packVersionStatus: 'PUBLISHED',
      contentPillars: PILLARS_V1,
    })

    const viewerAResult = await getMerchantPinnedContentPillars(db, { tenantId: tenantA, userId: viewerA })
    expect(viewerAResult).toEqual(ownerAResult)

    const ownerBResult = await getMerchantPinnedContentPillars(db, { tenantId: tenantB, userId: ownerB })
    expect(ownerBResult).toEqual({
      tenantId: tenantB,
      packCode: PACK_CODE,
      packVersion: '2.0',
      packVersionStatus: 'PUBLISHED',
      contentPillars: PILLARS_V2,
    })

    // Confirm read-only transaction enforcement
    const readOnlyFlag = await db.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const check = await tx.query<{ ro: string }>("SELECT current_setting('transaction_read_only') AS ro")
      await readMerchantPinnedContentPillarsInTx(tx)
      return check.rows[0]?.ro
    })
    expect(readOnlyFlag).toBe('on')

    const after = await snapshotCounts()
    expect(after).toEqual(before)
  })

  it('continues returning pinned v1.0 pillars when platform retires v1.0', async () => {
    const db = createDb(testDb.appDriver, { entry: 'admin' })
    await testDb.admin.exec(`
      SET ROLE app_platform;
      UPDATE pack_version SET status = 'RETIRED'
       WHERE pack_code = '${PACK_CODE}' AND version = '1.0';
      RESET ROLE;
    `)

    const resA = await getMerchantPinnedContentPillars(db, { tenantId: tenantA, userId: ownerA })
    expect(resA).toEqual({
      tenantId: tenantA,
      packCode: PACK_CODE,
      packVersion: '1.0',
      packVersionStatus: 'RETIRED',
      contentPillars: PILLARS_V1,
    })

    // Tenant B remains on PUBLISHED v2.0
    const resB = await getMerchantPinnedContentPillars(db, { tenantId: tenantB, userId: ownerB })
    expect(resB.packVersion).toBe('2.0')
    expect(resB.packVersionStatus).toBe('PUBLISHED')
    expect(resB.contentPillars).toEqual(PILLARS_V2)
  })

  it('returns null contentPillars when pinned published version has content_pillars = NULL', async () => {
    const db = createDb(testDb.appDriver, { entry: 'admin' })
    const res = await getMerchantPinnedContentPillars(db, { tenantId: tenantNull, userId: ownerNull })
    expect(res).toEqual({
      tenantId: tenantNull,
      packCode: PACK_NULL_CODE,
      packVersion: '1.0',
      packVersionStatus: 'PUBLISHED',
      contentPillars: null,
    })
  })

  it('returns not_found for ONBOARDING tenant with no pinned pack version yet', async () => {
    const db = createDb(testDb.appDriver, { entry: 'admin' })
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantOnboarding, userId: ownerOnboarding }), 'not_found')
  })

  it('denies cross-tenant, non-member, SUSPENDED, CLOSED, non-MEMBER tx, and invalid UUID inputs', async () => {
    const db = createDb(testDb.appDriver, { entry: 'admin' })
    const platformDb = createDb(testDb.appDriver, { entry: 'all' })
    const before = await snapshotCounts()

    // Cross-tenant: ownerA cannot read tenantB
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantB, userId: ownerA }), 'forbidden')
    // Non-member outsider cannot read tenantA
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantA, userId: outsider }), 'forbidden')
    // SUSPENDED / CLOSED tenants denied
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantSuspended, userId: ownerSuspended }), 'forbidden')
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantClosed, userId: ownerClosed }), 'forbidden')
    // Non-MEMBER platform tx rejected
    await expectAppError(
      platformDb.asPlatform({ staffId, reason: 'should fail member tx guard' }, (tx) => readMerchantPinnedContentPillarsInTx(tx)),
      'forbidden',
    )
    // Invalid UUIDs rejected
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: 'not-a-uuid', userId: ownerA }), 'invalid_input')
    await expectAppError(getMerchantPinnedContentPillars(db, { tenantId: tenantA, userId: 'bad-id' }), 'invalid_input')

    const after = await snapshotCounts()
    expect(after).toEqual(before)
  })
})
