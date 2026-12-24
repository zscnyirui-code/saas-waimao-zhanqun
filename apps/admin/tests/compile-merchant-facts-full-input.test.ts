// COMPILE-MERCHANT-FACTS-FULL-INPUT（C6 / B2 / B4 / B5 P0 验收锁测 · J2-03）：
// 在全量迁移 PGlite 真库上端到端校验商户静态站点编译输入（buildMerchantBuyerPagesInput + assembleMerchantSiteSpecFromDb + compileStaticSiteRelease）：
//   1) 真库三级分类树（product_category）完整映射（含多语言命名、排序、子树上架商品计数与商品 categoryPath，排除 DRAFT/DISCONTINUED）；
//   2) 仅人类已确认（CONFIRMED）且有效未过期（valid_until IS NULL OR valid_until > UTC today）的证书与事实进入编译输入（含合作方 MADE_BY_HOLDER 与变体型号映射）；
//   3) 未确认（DRAFT / PENDING / REJECTED / SUPERSEDED）及已到期（valid_until <= UTC today，含当日到期与过去到期）的证书与事实严禁外发；
//   4) 下载附件（已确认 product_asset / 公开 CLEAN source_file / 安全链接）与 FAQ（页面 Faq 区块及自定义 x_faq_* 已确认事实）真库完整映射，未确认关联、内部非公开文件、危险协议链接及引用失效事实的 FAQ 严禁外发；
//   5) 跨租户严格隔离（另一租户的分类、事实、证书、下载与 FAQ 绝不混入）。
import { createHash, randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { assembleMerchantSiteSpecFromDb, buildMerchantBuyerPagesInput, loadConfirmedFactsForSiteSpec } from '../src/server/merchant-site-compile'

const sha256Hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

const TENANT_A = 'cf10a000-0000-4000-8000-000000000001'
const SITE_A = 'cf10a000-0000-4000-8000-000000000002'
const OWNER_A = 'cf10a000-0000-4000-8000-000000000010'

const TENANT_B = 'cf10b000-0000-4000-8000-000000000001'
const SITE_B = 'cf10b000-0000-4000-8000-000000000002'
const OWNER_B = 'cf10b000-0000-4000-8000-000000000010'

const TENANT_C = 'cf10c000-0000-4000-8000-000000000001'
const SITE_C = 'cf10c000-0000-4000-8000-000000000002'
const OWNER_C = 'cf10c000-0000-4000-8000-000000000010'

describe('COMPILE-MERCHANT-FACTS-FULL-INPUT — 真库分类、已确认未过期证书与事实、下载附件及 FAQ 编译输入完整映射与越界拦截', () => {
  let fixture: TestDb
  let db: Db

  let catL1Id = ''
  let catL2Id = ''
  let catL3Id = ''
  let catEmptyId = ''

  let prodA1Id = ''
  let prodA2Id = ''
  let areaFactAId = ''
  let linesFactAId = ''
  let moqFactA1Id = ''
  let oldMoqFactId = ''
  // 被替代的旧 MOQ 取长特征值：短数字会偶然出现在随机 ID 或哈希里，造成假泄露。
  const SUPERSEDED_MOQ = 777700007777

  async function markEvidencePassed(tenantId: string, factId: string, certificateId: string): Promise<void> {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `UPDATE fact_evidence
            SET check_status = 'PASSED',
                checked_at = now(),
                check_result = '{"cert_no":"match","holder":"match","validity":"match","models":"match"}'::jsonb
          WHERE tenant_id = $1::uuid AND fact_id = $2::uuid AND certificate_id = $3::uuid`,
        [tenantId, factId, certificateId],
      )
    })
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'alpha-optotech', 'Alpha OptoTech Manufacturing Sdn Bhd', '甲光电制造', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'beta-appliances', 'Beta Smart Appliances Co Ltd', '乙智能家电', 'CN', 'small_appliance', '1.0', 'ACTIVE'),
           ($3::uuid, 'gamma-faq-guard', 'Gamma Lighting Co Ltd', '丙照明厂', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B, TENANT_C],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner-a@alpha-optotech.test', 'Alpha Owner'),
           ($2::uuid, 'owner-b@beta-appliances.test', 'Beta Owner'),
           ($3::uuid, 'owner-c@gamma-lighting.test', 'Gamma Owner')`,
        [OWNER_A, OWNER_B, OWNER_C],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
           ($3::uuid, $4::uuid, 'OWNER', 'ACTIVE'),
           ($5::uuid, $6::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B, TENANT_C, OWNER_C],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($3::uuid, $4::uuid, 'en', ARRAY['en']::text[]),
           ($5::uuid, $6::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B, SITE_C, TENANT_C],
      )
    })

    const repos = createPgDatabaseRepositories(db)
    const ext = createExtendedPgRepositories(db)

    // ==================== 1. 租户 A：三级分类树与上架/草稿/下架商品 ====================
    catL1Id = randomUUID()
    catL2Id = randomUUID()
    catL3Id = randomUUID()
    catEmptyId = randomUUID()

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, sort_order, names)
         VALUES
           ($1::uuid, $5::uuid, NULL, '工业照明', 'industrial-lighting', 1, '{"en":"Industrial Lighting","zh-CN":"工业照明"}'::jsonb),
           ($2::uuid, $5::uuid, $1::uuid, '工矿高棚灯', 'high-bay', 1, '{"en":"High Bay Lights","zh-CN":"工矿高棚灯"}'::jsonb),
           ($3::uuid, $5::uuid, $2::uuid, 'UFO 工矿灯', 'ufo-high-bay', 1, '{"en":"UFO High Bay","zh-CN":"UFO 工矿灯"}'::jsonb),
           ($4::uuid, $5::uuid, NULL, '太阳能路灯', 'solar-street', 2, '{"en":"Solar Street Lights","zh-CN":"太阳能路灯"}'::jsonb)`,
        [catL1Id, catL2Id, catL3Id, catEmptyId, TENANT_A],
      )
    })

    const prodA1 = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      categoryId: catL3Id,
      sku: 'ALP-UFO-200W',
      modelNo: 'UFO-200W',
      nameZh: 'UFO 工业高棚灯 200W',
      slug: 'alp-ufo-200w',
      status: 'ACTIVE',
    })
    prodA1Id = prodA1.id

    const prodA2 = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      categoryId: catL2Id,
      sku: 'ALP-LIN-150W',
      modelNo: 'LIN-150W',
      nameZh: '线性高棚灯 150W',
      slug: 'alp-lin-150w',
      status: 'ACTIVE',
    })
    prodA2Id = prodA2.id

    // 变体型号（供验证证书 applicable_models 按变体型号关联到父上架商品）
    const variantA2Id = randomUUID()
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_variant (id, tenant_id, product_id, model_no, sku, sort_order)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'LIN-150W-DALI', 'ALP-LIN-150W-DALI', 1)`,
        [variantA2Id, TENANT_A, prodA2Id],
      )
    })

    const prodADraft = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      categoryId: catEmptyId,
      sku: 'LEAK-DRAFT-PROD-999',
      modelNo: 'PROTO-SOLAR-999',
      nameZh: '未上架太阳能工程样机',
      slug: 'leak-draft-solar-999',
      status: 'DRAFT',
    })

    await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      categoryId: catEmptyId,
      sku: 'LEAK-DISC-PROD-888',
      modelNo: 'DISC-SOLAR-888',
      nameZh: '已下架旧款路灯',
      slug: 'leak-disc-solar-888',
      status: 'DISCONTINUED',
    })

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES
           ($1::uuid, $2::uuid, 'en', 'Alpha UFO High Bay 200W', 'Heavy-duty IP65 LED high bay fixture.', ARRAY['190 lm/W'], ARRAY['Warehouses'], 'USER', $4::uuid),
           ($1::uuid, $3::uuid, 'en', 'Alpha Linear High Bay 150W', 'Aisle optical LED linear high bay.', ARRAY['Aisle optics'], ARRAY['Logistics'], 'USER', $4::uuid)`,
        [TENANT_A, prodA1Id, prodA2Id, OWNER_A],
      )
    })

    // ==================== 2. 租户 A：工厂/公司/商品事实（已确认有效 vs DRAFT/REJECTED/SUPERSEDED/已到期） ====================
    const areaDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 18500, unit: 'sqm' },
    })
    areaFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: areaDraft.id })).confirmed.id

    const futureDate = await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'UTC')::date + 60, 'YYYY-MM-DD') AS d`)
      return res.rows[0]?.d ?? '2027-02-15'
    })

    const factorySubjectId = randomUUID()
    const linesDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'FACTORY',
      subjectId: factorySubjectId,
      attributeKey: 'production_lines',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 8, unit: 'SMT lines' },
      validUntil: futureDate,
    })
    linesFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: linesDraft.id })).confirmed.id

    // 未确认候选事实（DRAFT）——严禁外发
    await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'annual_capacity',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_DRAFT_CAPACITY_999999' },
    })

    // 已被人类拒绝的事实（REJECTED）——严禁外发
    const rejectedDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'patent_count',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_REJECTED_PATENT_777' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE fact SET status = 'REJECTED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [TENANT_A, rejectedDraft.id])
    })

    // 已确认但刚好在 UTC 今天到期（valid_until = UTC today）的公司事实——严禁外发
    const expiringTodayCompanyDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'lead_time_days',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_EXPIRED_TODAY_LEAD_111' },
      validUntil: futureDate,
    })
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: expiringTodayCompanyDraft.id })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        expiringTodayCompanyDraft.id,
      ])
    })

    // 商品级事实：先确认旧 MOQ（随后被新 MOQ 50 替代为 SUPERSEDED），以及功率 200W 与公开阶梯价事实
    const oldMoqDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA1Id,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: SUPERSEDED_MOQ, unit: 'pcs' },
    })
    oldMoqFactId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: oldMoqDraft.id })).confirmed.id

    const newMoqDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA1Id,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 50, unit: 'pcs' },
    })
    moqFactA1Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: newMoqDraft.id })).confirmed.id

    const wattageDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA1Id,
      attributeKey: 'wattage',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 200, unit: 'W' },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: wattageDraft.id })

    const priceFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA1Id,
      attributeKey: 'tier_price_50',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 45, unit: 'USD' },
    })
    const priceFact = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: priceFactDraft.id })).confirmed

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor, fact_id)
         VALUES ($1::uuid, $2::uuid, 'TIER', 'USD', 50, 4500, $3::uuid)`,
        [TENANT_A, prodA1Id, priceFact.id],
      )
    })

    // ==================== 3. 租户 A：证书（已确认未过期 vs 未确认 DRAFT / UTC 当日到期 / 过去已过期） ====================
    const certAssetCe = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-optotech/certs/ce-lvd-2026.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 184_320,
      sha256: sha256Hex('alpha-ce-lvd-2026'),
      isFactualDepiction: true,
    })

    const certCeId = randomUUID()
    const certUlPartnerId = randomUUID()
    const certDraftPseId = randomUUID()
    const certExpiredTodayRohsId = randomUUID()
    const certExpiredPastFccId = randomUUID()

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO certificate (
           id, tenant_id, scheme_code, cert_number, standard, issuer, applicable_models,
           holder_name, holder_is_self, claim_scope, valid_until, display_asset_id, created_by
         ) VALUES
           ($1::uuid, $6::uuid, 'CE', 'CE-LVD-2026-001', 'EN 60598-1:2021', 'TUV Rheinland', ARRAY['UFO-200W', 'LIN-150W-DALI'],
            'Alpha OptoTech Manufacturing Sdn Bhd', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 90, $7::uuid, $8::uuid),
           ($2::uuid, $6::uuid, 'UL', 'UL-E500123', 'UL 1598', 'UL Solutions', ARRAY['UFO-200W'],
            'Partner OEM Electronics Ltd', false, 'MADE_BY_HOLDER', (now() AT TIME ZONE 'UTC')::date + 45, NULL, $8::uuid),
           ($3::uuid, $6::uuid, 'PSE', 'LEAK-PSE-DRAFT-444', 'JIS C 8105', 'JET', ARRAY['UFO-200W'],
            'Alpha OptoTech Manufacturing Sdn Bhd', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 120, NULL, $8::uuid),
           ($4::uuid, $6::uuid, 'ROHS', 'LEAK-ROHS-TODAY-222', 'IEC 62321', 'SGS', ARRAY['UFO-200W'],
            'Alpha OptoTech Manufacturing Sdn Bhd', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 20, NULL, $8::uuid),
           ($5::uuid, $6::uuid, 'FCC', 'LEAK-FCC-PAST-333', 'FCC Part 15B', 'Intertek', ARRAY['UFO-200W'],
            'Alpha OptoTech Manufacturing Sdn Bhd', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 15, NULL, $8::uuid)`,
        [certCeId, certUlPartnerId, certDraftPseId, certExpiredTodayRohsId, certExpiredPastFccId, TENANT_A, certAssetCe.id, OWNER_A],
      )
    })

    // 3a. CE 证书事实：人工确认且有效未过期（applicable_models 同时覆盖主商品型号 UFO-200W 与变体型号 LIN-150W-DALI） -> 必须进入编译输入
    const ceFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'CERTIFICATE',
      subjectId: certCeId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'CE CE-LVD-2026-001' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_A, ceFactDraft.id, certCeId, OWNER_A],
      )
    })
    await markEvidencePassed(TENANT_A, ceFactDraft.id, certCeId)
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: ceFactDraft.id })

    // 3b. UL 合作伙伴持证：通过 PRODUCT 事实 + PASSED CERTIFICATE fact_evidence 人工确认 -> 必须按 MADE_BY_HOLDER 进入编译输入
    const ulProdFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA1Id,
      attributeKey: 'cert_ul_1598',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'UL Listed (Partner Factory)' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_A, ulProdFactDraft.id, certUlPartnerId, OWNER_A],
      )
    })
    await markEvidencePassed(TENANT_A, ulProdFactDraft.id, certUlPartnerId)
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: ulProdFactDraft.id })

    // 3c. PSE 证书：事实保持 DRAFT 未确认 -> 严禁外发
    const pseFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'CERTIFICATE',
      subjectId: certDraftPseId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK-PSE-DRAFT-444' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_A, pseFactDraft.id, certDraftPseId, OWNER_A],
      )
    })

    // 3d. RoHS 证书：人工确认后证书到期日提前至 UTC today（触发 0340 到期日传播） -> 严禁外发
    const rohsFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'CERTIFICATE',
      subjectId: certExpiredTodayRohsId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK-ROHS-TODAY-222' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_A, rohsFactDraft.id, certExpiredTodayRohsId, OWNER_A],
      )
    })
    await markEvidencePassed(TENANT_A, rohsFactDraft.id, certExpiredTodayRohsId)
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: rohsFactDraft.id })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE certificate SET valid_until = (now() AT TIME ZONE 'UTC')::date WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        certExpiredTodayRohsId,
      ])
    })

    // 3e. FCC 证书：人工确认后证书到期日提前至过去（UTC today - 5） -> 严禁外发
    const fccFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'CERTIFICATE',
      subjectId: certExpiredPastFccId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK-FCC-PAST-333' },
    })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_A, fccFactDraft.id, certExpiredPastFccId, OWNER_A],
      )
    })
    await markEvidencePassed(TENANT_A, fccFactDraft.id, certExpiredPastFccId)
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: fccFactDraft.id })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE certificate SET valid_until = (now() AT TIME ZONE 'UTC')::date - 5 WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        certExpiredPastFccId,
      ])
    })

    // ==================== 4. 租户 A：下载附件（已确认 product_asset / 公开 CLEAN source_file vs 未确认/草稿商品/内部文件） ====================
    const iesAsset = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-optotech/downloads/ufo-200w-photometric.ies',
      mimeType: 'application/octet-stream',
      sizeBytes: 40_960,
      sha256: sha256Hex('ufo-200w-ies'),
      isFactualDepiction: true,
    })
    const datasheetAsset = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-optotech/downloads/ufo-200w-datasheet.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 524_288,
      sha256: sha256Hex('ufo-200w-datasheet'),
      isFactualDepiction: true,
    })
    const unconfirmedManualAsset = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-optotech/downloads/LEAK-unconfirmed-manual.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 102_400,
      sha256: sha256Hex('leak-unconfirmed-manual'),
      isFactualDepiction: false,
    })
    const draftProdDatasheetAsset = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-optotech/downloads/LEAK-draft-solar-spec.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 204_800,
      sha256: sha256Hex('leak-draft-solar-spec'),
      isFactualDepiction: false,
    })

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE asset SET alt_text = '{"en":"UFO-200W Photometric IES File"}'::jsonb WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        iesAsset.id,
      ])
      await tx.query(`UPDATE asset SET alt_text = '{"en":"UFO-200W Technical Datasheet"}'::jsonb WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        datasheetAsset.id,
      ])
      await tx.query(
        `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, match_method, confirmed_by, confirmed_at)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'PHOTOMETRIC', 1, 'MANUAL', $7::uuid, now()),
           ($1::uuid, $2::uuid, $4::uuid, 'DATASHEET', 2, 'MANUAL', $7::uuid, now()),
           ($1::uuid, $2::uuid, $5::uuid, 'MANUAL', 3, 'FILENAME', NULL, NULL),
           ($1::uuid, $6::uuid, $8::uuid, 'DATASHEET', 1, 'MANUAL', $7::uuid, now())`,
        [TENANT_A, prodA1Id, iesAsset.id, datasheetAsset.id, unconfirmedManualAsset.id, prodADraft.id, OWNER_A, draftProdDatasheetAsset.id],
      )

      // 公开且病毒扫描通过的总目录 source_file vs 内部价格单 / 扫描未通过文件
      await tx.query(
        `INSERT INTO source_file (
           tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key,
           data_level, data_level_confirmed_by, data_level_confirmed_at, category, scan_status, uploaded_by
         ) VALUES
           ($1::uuid, 'PDF', 'Alpha-2026-Full-Catalog.pdf', 'application/pdf', 1048576, $2, 'tenants/alpha-optotech/files/alpha-2026-catalog.pdf',
            'PUBLIC', $5::uuid, now(), 'CATALOG', 'CLEAN', $5::uuid),
           ($1::uuid, 'PDF', 'LEAK-Internal-Cost-Sheet.pdf', 'application/pdf', 65536, $3, 'tenants/alpha-optotech/files/LEAK-cost-sheet.pdf',
            'INTERNAL', NULL, NULL, 'COST_SHEET', 'CLEAN', $5::uuid),
           ($1::uuid, 'PDF', 'LEAK-Pending-Scan-Brochure.pdf', 'application/pdf', 65536, $4, 'tenants/alpha-optotech/files/LEAK-pending-scan.pdf',
            'PUBLIC', $5::uuid, now(), 'CATALOG', 'PENDING', $5::uuid)`,
        [TENANT_A, sha256Hex('alpha-public-catalog'), sha256Hex('alpha-internal-cost'), sha256Hex('alpha-pending-scan'), OWNER_A],
      )
    })

    // ==================== 5. 租户 A：FAQ（真库页面 Faq 区块 + 自定义 x_faq_* 事实，以及未确认/过期 x_faq_* 拦截） ====================
    const faqPageDocEn: PageData = {
      root: { props: { title: 'Technical FAQ', description: 'Export FAQ and engineering support.' } },
      content: [
        {
          type: 'Faq',
          props: {
            id: 'faq-main-a',
            _v: 1,
            title: 'Ordering & Engineering FAQ',
            items: [
              {
                question: 'What is the minimum order quantity for UFO-200W?',
                answer: {
                  blocks: [
                    {
                      type: 'p',
                      children: [{ text: 'Standard trial order starts at ' }, { $fact: moqFactA1Id }],
                    },
                  ],
                },
              },
              {
                question: 'Do you provide IES photometric files for DIALux simulation?',
                answer: {
                  blocks: [
                    {
                      type: 'p',
                      children: [{ text: 'Yes, verified IES files are available in the technical downloads center.' }],
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    }

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, page_type, route, draft_data)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FAQ', '/faq', $4::jsonb)`,
        [randomUUID(), TENANT_A, SITE_A, JSON.stringify({ schemaVersion: 1, locales: { en: faqPageDocEn } })],
      )

      await tx.query(
        `INSERT INTO custom_attribute_def (tenant_id, key, names, subject_types, value_type, risk_level, created_by)
         VALUES
           ($1::uuid, 'x_faq_lead_time', '{"en":"What is your standard mass production lead time?","zh-CN":"常规大货交期是多久？"}'::jsonb, ARRAY['COMPANY'], 'text', 'LOW', $2::uuid),
           ($1::uuid, 'x_faq_unconfirmed_warranty', '{"en":"LEAK_DRAFT_FAQ_WARRANTY_QUESTION?"}'::jsonb, ARRAY['COMPANY'], 'text', 'LOW', $2::uuid),
           ($1::uuid, 'x_faq_expired_promo', '{"en":"LEAK_EXPIRED_FAQ_PROMO_QUESTION?"}'::jsonb, ARRAY['COMPANY'], 'text', 'LOW', $2::uuid)`,
        [TENANT_A, OWNER_A],
      )
    })

    const faqLeadDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_faq_lead_time',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: '15 to 20 business days after sample approval.' },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: faqLeadDraft.id })

    // 未确认自定义 FAQ 事实（DRAFT）——严禁外发
    await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_faq_unconfirmed_warranty',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_DRAFT_FAQ_WARRANTY_10Y' },
    })

    // 已确认但在 UTC today 到期的自定义 FAQ 事实——严禁外发
    const faqExpiredDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_faq_expired_promo',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_EXPIRED_FAQ_PROMO_FREE_SHIPPING' },
      validUntil: futureDate,
    })
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: faqExpiredDraft.id })
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        faqExpiredDraft.id,
      ])
    })

    // ==================== 6. 租户 B：跨租户隔离对照数据 ====================
    const catBId = randomUUID()
    await db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, sort_order, names)
         VALUES ($1::uuid, $2::uuid, NULL, '商用厨房小家电', 'beta-kitchen-appliances', 1, '{"en":"Beta Kitchen Appliances"}'::jsonb)`,
        [catBId, TENANT_B],
      )
    })

    const prodB = await ext.upsertProductInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      categoryId: catBId,
      sku: 'BETA-KT-900',
      modelNo: 'KT-900',
      nameZh: '乙租户商用电水壶',
      slug: 'beta-kt-900',
      status: 'ACTIVE',
    })

    const factBDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 54321, unit: 'BetaStaff' },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: factBDraft.id })

    const certBId = randomUUID()
    await db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO certificate (
           id, tenant_id, scheme_code, cert_number, standard, issuer, applicable_models,
           holder_name, holder_is_self, claim_scope, valid_until, created_by
         ) VALUES ($1::uuid, $2::uuid, 'CB', 'BETA-CB-9999', 'IEC 60335', 'DEKRA', ARRAY['KT-900'],
                   'Beta Smart Appliances Co Ltd', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 90, $3::uuid)`,
        [certBId, TENANT_B, OWNER_B],
      )
    })
    const certBFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'CERTIFICATE',
      subjectId: certBId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'CB BETA-CB-9999' },
    })
    await db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3::uuid, $4::uuid)`,
        [TENANT_B, certBFactDraft.id, certBId, OWNER_B],
      )
    })
    await markEvidencePassed(TENANT_B, certBFactDraft.id, certBId)
    await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: certBFactDraft.id })

    const assetB = await ext.insertAssetInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      kind: 'DOCUMENT',
      origin: 'UPLOADED',
      storageKey: 'tenants/beta-appliances/downloads/beta-kettle-spec.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 81_920,
      sha256: sha256Hex('beta-kettle-spec'),
      isFactualDepiction: true,
    })
    await db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, match_method, confirmed_by, confirmed_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'DATASHEET', 1, 'MANUAL', $4::uuid, now())`,
        [TENANT_B, prodB.id, assetB.id, OWNER_B],
      )
      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, page_type, route, draft_data)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FAQ', '/faq', $4::jsonb)`,
        [
          randomUUID(),
          TENANT_B,
          SITE_B,
          JSON.stringify({
            schemaVersion: 1,
            locales: {
              en: {
                root: { props: { title: 'Beta FAQ' } },
                content: [
                  {
                    type: 'Faq',
                    props: {
                      id: 'beta-faq-1',
                      _v: 1,
                      items: [
                        {
                          question: 'Do you ship Beta kettles to EU?',
                          answer: { blocks: [{ type: 'p', children: [{ text: 'Beta exclusive EU kettle logistics.' }] }] },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
        ],
      )
    })

    // ==================== 7. 租户 C：页面 Faq 区块内引用未确认或到期 $fact 时的输入剔除校验 ====================
    const gammaDraftFact = await repos.createDraftFactInDb({
      tenantId: TENANT_C,
      userId: OWNER_C,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'LEAK_GAMMA_UNCONFIRMED_MOQ' },
    })
    const gammaConfirmedFactDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_C,
      userId: OWNER_C,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'sample_days',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 5, unit: 'days' },
    })
    const gammaConfirmedFact = (
      await repos.confirmFactInDb({
        tenantId: TENANT_C,
        actor: { type: 'USER', id: OWNER_C },
        factId: gammaConfirmedFactDraft.id,
      })
    ).confirmed

    await db.asTenant({ tenantId: TENANT_C, userId: OWNER_C, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, page_type, route, draft_data)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FAQ', '/faq', $4::jsonb)`,
        [
          randomUUID(),
          TENANT_C,
          SITE_C,
          JSON.stringify({
            schemaVersion: 1,
            locales: {
              en: {
                root: { props: { title: 'Gamma FAQ' } },
                content: [
                  {
                    type: 'Faq',
                    props: {
                      id: 'gamma-faq-1',
                      _v: 1,
                      items: [
                        {
                          question: 'LEAK_GAMMA_DRAFT_FACT_QUESTION?',
                          answer: { blocks: [{ type: 'p', children: [{ text: 'MOQ is ' }, { $fact: gammaDraftFact.id }] }] },
                        },
                        {
                          question: 'How fast are Gamma samples prepared?',
                          answer: { blocks: [{ type: 'p', children: [{ text: 'Samples ship within ' }, { $fact: gammaConfirmedFact.id }] }] },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
        ],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  it('1. 真库三级分类树（categories）与上架商品 categoryPath 完整映射，且草稿/下架商品不计入分类数量', async () => {
    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteId: SITE_A,
      activeLocale: 'en',
    })

    const categories = assembled.buyerPages.catalog?.categories ?? []
    expect(categories).toEqual([
      {
        id: catL1Id,
        name: 'Industrial Lighting',
        count: 2,
        children: [
          {
            id: catL2Id,
            name: 'High Bay Lights',
            count: 2,
            children: [
              {
                id: catL3Id,
                name: 'UFO High Bay',
                count: 1,
              },
            ],
          },
        ],
      },
      {
        id: catEmptyId,
        name: 'Solar Street Lights',
        count: 0,
      },
    ])

    const products = assembled.buyerPages.catalog?.products ?? []
    expect(products).toHaveLength(2)
    const ufo = products.find((p) => p.sku === 'ALP-UFO-200W')
    const linear = products.find((p) => p.sku === 'ALP-LIN-150W')
    expect(ufo?.categoryPath).toEqual(['Industrial Lighting', 'High Bay Lights', 'UFO High Bay'])
    expect(linear?.categoryPath).toEqual(['Industrial Lighting', 'High Bay Lights'])
    expect(products.some((p) => p.sku.includes('LEAK-'))).toBe(false)
  })

  it('2. 已确认（CONFIRMED）且未过期证书与事实完整进入编译输入（工厂指标、证书墙、产品/变体认证、MOQ、功率与阶梯价）', async () => {
    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteId: SITE_A,
      activeLocale: 'en',
    })

    const metrics = assembled.buyerPages.factory?.confirmedMetrics ?? []
    expect(metrics.some((m) => m.factRefId === areaFactAId && m.value.includes('18500') && m.value.includes('sqm'))).toBe(true)
    expect(metrics.some((m) => m.factRefId === linesFactAId && m.value.includes('8') && m.value.includes('SMT lines'))).toBe(true)
    // 自定义 x_faq_* 问答事实不应被误塞进工厂 KPI 卡片
    expect(metrics.some((m) => m.value.includes('15 to 20 business days'))).toBe(false)

    const certs = assembled.buyerPages.factory?.certifications ?? []
    expect(certs).toHaveLength(2)
    const ce = certs.find((c) => c.certificateNo === 'CE-LVD-2026-001')
    const ul = certs.find((c) => c.certificateNo === 'UL-E500123')
    expect(ce).toMatchObject({
      name: 'CE',
      certificateNo: 'CE-LVD-2026-001',
      issuer: 'TUV Rheinland',
      downloadHref: '/tenants/alpha-optotech/certs/ce-lvd-2026.pdf',
    })
    expect(ce?.scopeNote).toContain('EN 60598-1:2021')
    expect(ul).toMatchObject({
      name: 'UL',
      certificateNo: 'UL-E500123',
      issuer: 'UL Solutions',
    })
    // B2-09：第三方持证无授权书时必须诚实标注持证合作方（MADE_BY_HOLDER）
    expect(ul?.scopeNote).toContain('Partner OEM Electronics Ltd')

    const ufo = assembled.buyerPages.catalog?.products.find((p) => p.sku === 'ALP-UFO-200W')
    const linear = assembled.buyerPages.catalog?.products.find((p) => p.sku === 'ALP-LIN-150W')
    expect(ufo?.certifications).toEqual(expect.arrayContaining(['CE', 'UL']))
    expect(ufo?.moqLabel).toContain('50 pcs')
    expect(ufo?.powerLabel).toContain('200 W')
    expect(ufo?.tieredPricingConfirmed).toBe(true)
    // 变体型号 LIN-150W-DALI 在已确认 CE 证书适用型号内，父上架商品亦获得 CE 认证徽标
    expect(linear?.certifications).toEqual(['CE'])
    expect(assembled.buyerPages.catalog?.certificationFilters).toEqual(expect.arrayContaining(['CE', 'UL']))
  })

  it('3. 未确认（DRAFT / PENDING / REJECTED / SUPERSEDED）及已到期（valid_until <= UTC today）证书与事实在编译输入与静态 HTML 产物中零泄露', async () => {
    const repos = createPgDatabaseRepositories(db)
    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteId: SITE_A,
      activeLocale: 'en',
    })
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({
      repos,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteSpec: assembled.siteSpec,
    })

    const renderer = createStaticSiteRenderer()
    const today = await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)
      return res.rows[0]?.d ?? new Date().toISOString().slice(0, 10)
    })

    const artifact = renderer.compileStaticSiteRelease({
      tenantId: TENANT_A,
      releaseId: randomUUID(),
      baseUrl: 'https://alpha-optotech.sites.neutral-host.test',
      trustLevel: assembled.trustLevel,
      servingState: assembled.servingState,
      today,
      site: assembled.siteSpec,
      theme: assembled.theme,
      confirmedFacts,
      assets: assembled.assets,
      buyerPages: assembled.buyerPages,
    })

    // 同时验证无内置 /products 站点页覆盖时，B06 买家目录搜索页也能完整渲染真库三级分类树与已确认认证筛选项
    const demoBase = buildDemoCompileInput()
    const standaloneBuyerArtifact = renderer.compileStaticSiteRelease({
      ...demoBase,
      site: {
        ...demoBase.site,
        pages: demoBase.site.pages.filter((p) => p.route !== '/products'),
      },
      buyerPages: assembled.buyerPages,
    })
    const b06CatalogHtml = standaloneBuyerArtifact.files['products/index.html']?.content ?? ''
    expect(b06CatalogHtml).toContain('Industrial Lighting')
    expect(b06CatalogHtml).toContain('High Bay Lights')
    expect(b06CatalogHtml).toContain('UFO High Bay')
    expect(b06CatalogHtml).toContain('CE')
    expect(b06CatalogHtml).toContain('UL')

    const factoryHtml = artifact.files['factory/index.html']?.content ?? ''
    const downloadsHtml = artifact.files['downloads/index.html']?.content ?? ''
    expect(factoryHtml).toContain('CE-LVD-2026-001')
    expect(factoryHtml).toContain('UL-E500123')
    expect(factoryHtml).toContain('18500')
    expect(downloadsHtml).toContain('"@type":"FAQPage"')

    // 库里确有带该特征值的 SUPERSEDED 旧事实，下面的零泄露断言才不会空过；他租户读不到它
    const readOldMoq = (tenantId: string, userId: string) =>
      db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const res = await tx.query<{ status: string; n: string }>(`SELECT status, value->>'n' AS n FROM fact WHERE id = $1::uuid`, [oldMoqFactId])
        return res.rows
      })
    expect(await readOldMoq(TENANT_A, OWNER_A)).toEqual([{ status: 'SUPERSEDED', n: String(SUPERSEDED_MOQ) }])
    expect(await readOldMoq(TENANT_B, OWNER_B)).toEqual([])

    const forbiddenMarkers = [
      'LEAK_DRAFT_CAPACITY_999999',
      'LEAK_REJECTED_PATENT_777',
      'LEAK_EXPIRED_TODAY_LEAD_111',
      String(SUPERSEDED_MOQ),
      'LEAK-PSE-DRAFT-444',
      'LEAK-ROHS-TODAY-222',
      'LEAK-FCC-PAST-333',
      'LEAK-DRAFT-PROD-999',
      'LEAK-DISC-PROD-888',
      'LEAK-unconfirmed-manual.pdf',
      'LEAK-draft-solar-spec.pdf',
      'LEAK-cost-sheet.pdf',
      'LEAK-pending-scan.pdf',
      'LEAK_DRAFT_FAQ_WARRANTY',
      'LEAK_EXPIRED_FAQ_PROMO',
    ]

    const serializedInput = JSON.stringify(assembled.buyerPages)
    const allCompiledContent = [
      serializedInput,
      ...Object.values(artifact.files).map((f) => f.content),
      ...Object.values(standaloneBuyerArtifact.files).map((f) => f.content),
    ].join('\n')

    for (const marker of forbiddenMarkers) {
      expect(allCompiledContent, `严禁外发未确认或过期数据: ${marker}`).not.toContain(marker)
    }
  })

  it('4. 下载附件（downloads）与 FAQ（faqs）真库完整映射，且页面 Faq 区块内引用未确认 $fact 的问答自动剔除', async () => {
    const assembledA = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteId: SITE_A,
      activeLocale: 'en',
    })

    const downloads = assembledA.buyerPages.downloadsFaq?.downloads ?? []
    expect(downloads.some((d) => d.format === 'IES' && d.href === '/tenants/alpha-optotech/downloads/ufo-200w-photometric.ies')).toBe(true)
    expect(downloads.some((d) => d.format === 'PDF' && d.href === '/tenants/alpha-optotech/downloads/ufo-200w-datasheet.pdf')).toBe(true)
    expect(downloads.some((d) => d.format === 'PDF' && d.href === '/tenants/alpha-optotech/files/alpha-2026-catalog.pdf')).toBe(true)
    expect(downloads.some((d) => d.href.includes('LEAK-'))).toBe(false)

    const faqsA = assembledA.buyerPages.downloadsFaq?.faqs ?? []
    expect(faqsA).toEqual(
      expect.arrayContaining([
        {
          question: 'What is the minimum order quantity for UFO-200W?',
          answer: 'Standard trial order starts at 50 pcs',
        },
        {
          question: 'Do you provide IES photometric files for DIALux simulation?',
          answer: 'Yes, verified IES files are available in the technical downloads center.',
        },
        {
          question: 'What is your standard mass production lead time?',
          answer: '15 to 20 business days after sample approval.',
        },
      ]),
    )
    expect(faqsA.some((f) => f.question.includes('LEAK_') || f.answer.includes('LEAK_') || f.answer.includes('$fact'))).toBe(false)

    // 租户 C：页面 Faq 区块中一条引用了 DRAFT 事实、一条引用了 CONFIRMED 事实 -> 仅保留 CONFIRMED 那条
    const assembledC = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_C, userId: OWNER_C },
      siteId: SITE_C,
      activeLocale: 'en',
    })
    const faqsC = assembledC.buyerPages.downloadsFaq?.faqs ?? []
    expect(faqsC).toEqual([
      {
        question: 'How fast are Gamma samples prepared?',
        answer: 'Samples ship within 5 days',
      },
    ])
  })

  it('5. 跨租户严格隔离且 buildMerchantBuyerPagesInput 直接调用时同样拦截未确认/PENDING/已到期数据与不安全下载协议', async () => {
    const assembledA = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_A, userId: OWNER_A },
      siteId: SITE_A,
      activeLocale: 'en',
    })
    const assembledB = await assembleMerchantSiteSpecFromDb({
      db,
      session: { tenantId: TENANT_B, userId: OWNER_B },
      siteId: SITE_B,
      activeLocale: 'en',
    })

    const jsonA = JSON.stringify(assembledA.buyerPages)
    const jsonB = JSON.stringify(assembledB.buyerPages)

    for (const betaSecret of ['Beta Kitchen Appliances', 'BETA-KT-900', '54321', 'BETA-CB-9999', 'beta-kettle-spec.pdf', 'Beta kettles']) {
      expect(jsonA).not.toContain(betaSecret)
      expect(jsonB).toContain(betaSecret)
    }
    for (const alphaSecret of ['Industrial Lighting', 'ALP-UFO-200W', '18500', 'CE-LVD-2026-001', 'ufo-200w-photometric.ies']) {
      expect(jsonB).not.toContain(alphaSecret)
      expect(jsonA).toContain(alphaSecret)
    }

    // 直接调用 buildMerchantBuyerPagesInput 时，若传入未确认（DRAFT/PENDING/REJECTED）、已到期或危险协议链接，纯函数层同样拦截
    const directSource = {
      brandName: 'Direct Guard Brand',
      legalEntityName: 'Direct Guard Co., Ltd.',
      contactEmail: 'sales@directguard.example',
      industryPack: 'lighting',
      utcToday: '2026-12-17',
      categories: [
        { id: 'cat-root', parentId: null, nameZh: '户外灯具', sortOrder: 1, names: { en: 'Outdoor Luminaires' } },
        { id: 'cat-child', parentId: 'cat-root', nameZh: '投光灯', sortOrder: 1, names: { en: 'Flood Lights' } },
      ],
      products: [
        {
          id: 'p-1',
          sku: 'DG-FL-100',
          modelNo: 'FL-100',
          name: '100W Flood Light',
          categoryId: 'cat-child',
          detailHref: '/products/dg-fl-100',
        },
      ],
      facts: [
        {
          id: 'f-ok',
          subjectType: 'COMPANY',
          subjectId: null,
          attributeKey: 'employee_count',
          value: { t: 'number', n: 320, unit: 'staff' },
          status: 'CONFIRMED',
          confirmedBy: 'user-1',
          validUntil: '2026-12-18',
        },
        {
          id: 'f-exp-today',
          subjectType: 'COMPANY',
          subjectId: null,
          attributeKey: 'factory_area_sqm',
          value: { t: 'number', n: 99999, unit: 'sqm' },
          status: 'CONFIRMED',
          confirmedBy: 'user-1',
          validUntil: '2026-12-17',
        },
        {
          id: 'f-pending',
          subjectType: 'COMPANY',
          subjectId: null,
          attributeKey: 'patent_count',
          value: { t: 'number', n: 88, unit: 'patents' },
          status: 'PENDING',
          confirmedBy: null,
          validUntil: null,
        },
        {
          id: 'f-draft',
          subjectType: 'COMPANY',
          subjectId: null,
          attributeKey: 'annual_capacity',
          value: { t: 'text', text: 'UNCONFIRMED_DIRECT_FACT' },
          status: 'DRAFT',
          confirmedBy: null,
          validUntil: null,
        },
        {
          id: 'f-cert-ok',
          subjectType: 'CERTIFICATE',
          subjectId: 'cert-ok',
          attributeKey: 'certificate',
          value: { t: 'text', text: 'ENEC-8801' },
          status: 'CONFIRMED',
          confirmedBy: 'user-1',
          validUntil: '2027-06-01',
          hasPassedEvidence: true,
        },
        {
          id: 'f-cert-draft',
          subjectType: 'CERTIFICATE',
          subjectId: 'cert-draft',
          attributeKey: 'certificate',
          value: { t: 'text', text: 'DRAFT-CERT-000' },
          status: 'DRAFT',
          confirmedBy: null,
          validUntil: '2027-06-01',
        },
      ],
      certificates: [
        {
          id: 'cert-ok',
          schemeCode: 'ENEC',
          certNumber: 'ENEC-8801',
          issuer: 'DEKRA',
          applicableModels: ['FL-100'],
          holderName: 'Direct Guard Co., Ltd.',
          holderIsSelf: true,
          claimScope: 'AS_HOLDER',
          validUntil: '2027-06-01',
        },
        {
          id: 'cert-draft',
          schemeCode: 'UL',
          certNumber: 'DRAFT-CERT-000',
          issuer: 'UL',
          applicableModels: ['FL-100'],
          holderName: 'Direct Guard Co., Ltd.',
          holderIsSelf: true,
          claimScope: 'AS_HOLDER',
          validUntil: '2027-06-01',
        },
        {
          id: 'cert-expired',
          schemeCode: 'CE',
          certNumber: 'EXPIRED-CERT-1217',
          issuer: 'TUV',
          applicableModels: ['FL-100'],
          holderName: 'Direct Guard Co., Ltd.',
          holderIsSelf: true,
          claimScope: 'AS_HOLDER',
          validUntil: '2026-12-17',
        },
      ],
      downloads: [
        {
          id: 'dl-ok',
          title: 'FL-100 IES',
          format: 'IES' as const,
          sizeLabel: '28 KB',
          category: 'Photometric',
          href: '/files/fl-100.ies',
          confirmed: true,
        },
        {
          id: 'dl-unconfirmed',
          title: 'Unconfirmed CAD',
          format: 'CAD' as const,
          sizeLabel: '120 KB',
          category: 'CAD',
          href: '/files/leak-unconfirmed.dwg',
          confirmed: false,
        },
        {
          id: 'dl-xss-js',
          title: 'Unsafe Script Scheme',
          format: 'PDF' as const,
          sizeLabel: '10 KB',
          category: 'Datasheet',
          href: 'javascript:alert(1)',
          confirmed: true,
        },
        {
          id: 'dl-proto-rel',
          title: 'Protocol Relative Redirect',
          format: 'PDF' as const,
          sizeLabel: '10 KB',
          category: 'Datasheet',
          href: '//evil.example/payload.pdf',
          confirmed: true,
        },
      ],
      faqs: [
        {
          question: 'Confirmed FAQ?',
          answer: 'Confirmed answer.',
          referencedFactIds: ['f-ok'],
          confirmed: true,
        },
        {
          question: 'Draft Ref FAQ?',
          answer: 'Leaked draft answer.',
          referencedFactIds: ['f-draft'],
          confirmed: true,
        },
        {
          question: 'Pending Ref FAQ?',
          answer: 'Leaked pending answer.',
          referencedFactIds: ['f-pending'],
          confirmed: true,
        },
      ],
    }

    const directOut = buildMerchantBuyerPagesInput(directSource)
    expect(directOut.catalog?.categories).toHaveLength(1)
    expect(directOut.catalog?.categories[0]?.name).toBe('Outdoor Luminaires')
    expect(directOut.catalog?.products[0]?.categoryPath).toEqual(['Outdoor Luminaires', 'Flood Lights'])
    expect(directOut.catalog?.products[0]?.certifications).toEqual(['ENEC'])
    expect(directOut.factory?.confirmedMetrics.map((m) => m.factRefId)).toEqual(['f-ok'])
    expect(directOut.factory?.certifications.map((c) => c.certificateNo)).toEqual(['ENEC-8801'])
    expect(directOut.downloadsFaq?.downloads.map((d) => d.id)).toEqual(['dl-ok'])
    expect(directOut.downloadsFaq?.faqs).toEqual([{ question: 'Confirmed FAQ?', answer: 'Confirmed answer.' }])
  })
})
