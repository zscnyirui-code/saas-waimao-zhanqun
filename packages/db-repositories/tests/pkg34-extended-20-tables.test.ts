import { createHash } from 'node:crypto'
import { createTestDb, loadTestMigrations, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createExtendedPgRepositories, type ExtendedPgRepositories } from '../src/index.ts'

const ENGINES: TestEngine[] = testEngine() === 'real' ? ['real'] : ['pglite', 'bridge']

const TENANT_A = '11111111-1111-4111-8111-111111111101'
const TENANT_B = '22222222-2222-4222-8222-222222222202'
const USER_A = '11111111-aaaa-4111-8111-111111111101'
const USER_B = '22222222-bbbb-4222-8222-222222222202'
const STAFF_ID = '99999999-0000-4999-8999-999999999901'

const INQUIRY_A = '77777777-aaaa-4777-8777-777777777701'
const INQUIRY_B = '77777777-bbbb-4777-8777-777777777702'
const RELEASE_SUBJECT_A = '88888888-aaaa-4888-8888-888888888801'

const sha256Hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

describe.each(ENGINES)('PKG-34 — 0001_init 其余 20 张真实 PostgreSQL 数据表与 FORCE RLS 验收套件（%s）', (engine) => {
  let t: TestDb
  let extInstance: ExtendedPgRepositories | null = null

  const getExt = (): ExtendedPgRepositories => {
    extInstance ??= createExtendedPgRepositories(t.db)
    return extInstance
  }

  beforeAll(async () => {
    const baselineFiles = loadTestMigrations().filter((f) => Number(f.name.slice(0, 4)) <= 6)
    t = await createTestDb({ engine, files: baselineFiles, cache: false })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${TENANT_A}', 'alpha-lighting', 'Alpha Lighting Sdn Bhd', '甲照明科技', 'MY', 'lighting', '1.0.0'),
        ('${TENANT_B}', 'beta-appliance', 'Beta Appliance Pte Ltd', '乙小家电', 'SG', 'small_appliance', '1.0.0');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${USER_A}', 'owner-a@alpha.example', '甲负责人'),
        ('${USER_B}', 'owner-b@beta.example', '乙负责人'),
        ('${STAFF_ID}', 'consultant@platform.example', '平台交付顾问');
      INSERT INTO staff_account (user_id, role) VALUES
        ('${STAFF_ID}', 'CONSULTANT');
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_A}', '${USER_A}', 'OWNER'),
        ('${TENANT_B}', '${USER_B}', 'OWNER');
      INSERT INTO inquiry (id, tenant_id, channel, external_ref, buyer_name, buyer_email, buyer_country, message) VALUES
        ('${INQUIRY_A}', '${TENANT_A}', 'WEB_FORM', 'seed-inq-a', 'Klaus Weber', 'klaus@de-buyer.example', 'DE', 'Need 1000pcs IP65 LED linear batten.'),
        ('${INQUIRY_B}', '${TENANT_B}', 'EMAIL', 'seed-inq-b', 'Minh Nguyen', 'minh@vn-buyer.example', 'VN', 'OEM quote for 2000 air fryers.');
      RESET ROLE;
    `)
  }, 60_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('1. A1-09 legal_acceptance：记录协议签署、同一 (tenant_id, doc_type, doc_version) 幂等/唯一约束与跨租户 RLS 不可见', async () => {
    const ext = getExt()

    const termsFirst = await ext.recordLegalAcceptanceInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      docType: 'TERMS',
      docVersion: '2026.11',
    })
    expect(termsFirst.docType).toBe('TERMS')
    expect(termsFirst.docVersion).toBe('2026.11')

    const termsDup = await ext.recordLegalAcceptanceInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      docType: 'TERMS',
      docVersion: '2026.11',
    })
    expect(termsDup.id).toBe(termsFirst.id)

    await ext.recordLegalAcceptanceInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      docType: 'DPA',
      docVersion: '2026.11',
    })
    await ext.recordLegalAcceptanceInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      docType: 'AI_NOTICE',
      docVersion: '2026.11',
    })

    // 验证底层 PostgreSQL UNIQUE (tenant_id, doc_type, doc_version) 唯一约束真实生效
    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
           VALUES ($1::uuid, 'TERMS', '2026.11', $2::uuid)`,
          [TENANT_A, USER_A],
        ),
      ),
    ).rejects.toThrow()

    const listA = await ext.listLegalAcceptancesFromDb(TENANT_A, USER_A)
    const listB = await ext.listLegalAcceptancesFromDb(TENANT_B, USER_B)

    expect(listA).toHaveLength(2)
    expect(listA.map((r) => r.docType).sort()).toEqual(['DPA', 'TERMS'])
    expect(listA.every((r) => r.acceptedBy === USER_A)).toBe(true)

    expect(listB).toHaveLength(1)
    expect(listB[0]?.docType).toBe('AI_NOTICE')
    expect(listB[0]?.acceptedBy).toBe(USER_B)
  }, 30_000)

  it('2. B3 / B5 company_profile + asset + brand：企业档案与品牌配置真实读写、跨租户复合外键与 RLS 隔离', async () => {
    const ext = getExt()

    const profileDraft = await ext.upsertCompanyProfileInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      businessModels: ['OEM', 'ODM'],
      targetMarkets: ['DE', 'US'],
      introZh: '专注工业照明 15 年源头工厂',
    })
    expect(profileDraft.tenantId).toBe(TENANT_A)
    expect(profileDraft.businessModels).toEqual(['OEM', 'ODM'])

    const profileUpdated = await ext.upsertCompanyProfileInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      businessModels: ['OEM', 'ODM', 'OWN_BRAND'],
      targetMarkets: ['DE', 'US', 'MY'],
      introZh: '专注工业与仓储照明 15 年源头工厂',
    })
    expect(profileUpdated.businessModels).toEqual(['OEM', 'ODM', 'OWN_BRAND'])
    expect(profileUpdated.introZh).toBe('专注工业与仓储照明 15 年源头工厂')

    const uploadedLogoA = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: `tenants/${TENANT_A}/assets/logo-alpha.png`,
      mimeType: 'image/png',
      sizeBytes: 24_576,
      sha256: sha256Hex('alpha-uploaded-logo'),
      isFactualDepiction: true,
    })
    expect(uploadedLogoA.isFactualDepiction).toBe(true)
    expect(uploadedLogoA.aiModel).toBeNull()

    const uploadedLogoB = await ext.insertAssetInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: `tenants/${TENANT_B}/assets/logo-beta.png`,
      mimeType: 'image/png',
      sizeBytes: 18_432,
      sha256: sha256Hex('beta-uploaded-logo'),
      isFactualDepiction: false,
    })

    const brandA = await ext.upsertBrandInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      logoAssetId: uploadedLogoA.id,
      designTokens: { primary: '#0F4C81', radius: '6px' },
      tone: 'INDUSTRIAL',
    })
    expect(brandA.tenantId).toBe(TENANT_A)
    expect(brandA.logoAssetId).toBe(uploadedLogoA.id)
    expect(brandA.tone).toBe('INDUSTRIAL')

    // 跨租户引用租户 B 的 logoAssetId 必须被 brand (tenant_id, logo_asset_id) 复合外键拒绝
    await expect(
      ext.upsertBrandInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        logoAssetId: uploadedLogoB.id,
        designTokens: { primary: '#000000' },
        tone: 'TECHNICAL',
      }),
    ).rejects.toThrow()

    // 租户 B 通过 RLS 查询 company_profile 与 brand 看不到租户 A 的任何记录
    const bSeeProfiles = await t.db.asTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, (tx) =>
      tx.query<{ tenant_id: string }>('SELECT tenant_id FROM company_profile'),
    )
    expect(bSeeProfiles.rows).toHaveLength(0)
  }, 30_000)

  it('3. B5 asset 原生 SQL CHECK 门禁：AI_GENERATED / AI_EDITED 严禁充当实拍或证书（isFactualDepiction=true），且未带 aiModel 被强制拒绝', async () => {
    const ext = getExt()

    // 合规 AI 素材（非实拍且显式声明 aiModel）允许入库
    const validAiHero = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      kind: 'IMAGE',
      origin: 'AI_GENERATED',
      storageKey: `tenants/${TENANT_A}/assets/ai-hero-bg.webp`,
      mimeType: 'image/webp',
      sizeBytes: 51_200,
      sha256: sha256Hex('valid-ai-hero-bg'),
      isFactualDepiction: false,
      aiModel: 'qwen-wanx-intl-v2',
    })
    expect(validAiHero.origin).toBe('AI_GENERATED')
    expect(validAiHero.isFactualDepiction).toBe(false)
    expect(validAiHero.aiModel).toBe('qwen-wanx-intl-v2')

    // 铁律 1：origin = 'AI_GENERATED' 且 isFactualDepiction = true 被 PostgreSQL CHECK 强制拒绝
    await expect(
      ext.insertAssetInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        kind: 'IMAGE',
        origin: 'AI_GENERATED',
        storageKey: `tenants/${TENANT_A}/assets/fake-factory.webp`,
        mimeType: 'image/webp',
        sizeBytes: 40_960,
        sha256: sha256Hex('forbid-ai-factual-photo'),
        isFactualDepiction: true,
        aiModel: 'qwen-wanx-intl-v2',
      }),
    ).rejects.toThrow()

    // 铁律 1b：origin = 'AI_EDITED' 且 isFactualDepiction = true 同样被数据库 CHECK 拒绝
    await expect(
      ext.insertAssetInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        kind: 'DOCUMENT',
        origin: 'AI_EDITED',
        storageKey: `tenants/${TENANT_A}/assets/fake-ce-cert.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: 65_536,
        sha256: sha256Hex('forbid-ai-edited-cert'),
        isFactualDepiction: true,
        aiModel: 'qwen-vl-editor',
      }),
    ).rejects.toThrow()

    // 铁律 2：origin = 'AI_GENERATED' 未提供 aiModel 被 PostgreSQL CHECK (origin = 'UPLOADED' OR ai_model IS NOT NULL) 拒绝
    await expect(
      ext.insertAssetInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        kind: 'IMAGE',
        origin: 'AI_GENERATED',
        storageKey: `tenants/${TENANT_A}/assets/missing-ai-model.webp`,
        mimeType: 'image/webp',
        sizeBytes: 32_768,
        sha256: sha256Hex('forbid-ai-without-model'),
        isFactualDepiction: false,
        aiModel: null,
      }),
    ).rejects.toThrow()
  }, 30_000)

  it('4. B4 product_category + product：多级分类自引用复合外键、产品幂等更新与跨租户隔离', async () => {
    const ext = getExt()

    const rootCatA = await ext.insertCategoryInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      parentId: null,
      nameZh: '工业照明',
      slug: 'industrial-lighting',
      sortOrder: 1,
    })
    const childCatA = await ext.insertCategoryInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      parentId: rootCatA.id,
      nameZh: '工矿灯',
      slug: 'ufo-high-bay',
      sortOrder: 2,
    })
    expect(childCatA.parentId).toBe(rootCatA.id)

    const rootCatB = await ext.insertCategoryInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      parentId: null,
      nameZh: '厨房电器',
      slug: 'kitchen-appliances',
      sortOrder: 1,
    })

    // 跨租户将租户 B 分类设为租户 A 子分类的 parentId 被复合外键 (tenant_id, parent_id) 拦截
    await expect(
      ext.insertCategoryInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        parentId: rootCatB.id,
        nameZh: '越权子分类',
        slug: 'cross-tenant-cat',
      }),
    ).rejects.toThrow()

    const prodDraft = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      categoryId: childCatA.id,
      sku: 'HB-150W-PRO',
      modelNo: 'ALP-HB150',
      nameZh: '150W UFO 工矿灯',
      slug: 'ufo-high-bay-150w',
      status: 'DRAFT',
    })
    expect(prodDraft.status).toBe('DRAFT')

    const prodActive = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      categoryId: childCatA.id,
      sku: 'HB-150W-PRO',
      modelNo: 'ALP-HB150-V2',
      nameZh: '150W UFO 高光效工矿灯',
      slug: 'ufo-high-bay-150w',
      status: 'ACTIVE',
    })
    expect(prodActive.id).toBe(prodDraft.id)
    expect(prodActive.status).toBe('ACTIVE')

    await ext.upsertProductInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      categoryId: rootCatB.id,
      sku: 'AF-5L-01',
      nameZh: '5L 可视空气炸锅',
      slug: 'air-fryer-5l',
      status: 'ACTIVE',
    })

    const listA = await ext.listTenantProductsFromDb(TENANT_A, USER_A)
    const listB = await ext.listTenantProductsFromDb(TENANT_B, USER_B)

    expect(listA.some((p) => p.id === prodActive.id && p.status === 'ACTIVE')).toBe(true)
    expect(listA.every((p) => p.tenantId === TENANT_A)).toBe(true)
    expect(listB.every((p) => p.tenantId === TENANT_B)).toBe(true)
    expect(listB.some((p) => p.slug === 'ufo-high-bay-150w')).toBe(false)
  }, 30_000)

  it('5. B4 product_asset 跨租户复合外键硬拦截：在租户 A 的 product_asset 中绑定租户 B 的 assetId 被数据库强制拒绝', async () => {
    const ext = getExt()

    const productA = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      sku: 'LP-60W-01',
      nameZh: '60W 三防灯',
      slug: 'tri-proof-batten-60w',
      status: 'ACTIVE',
    })

    const assetA = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: `tenants/${TENANT_A}/assets/tri-proof-main.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 98_304,
      sha256: sha256Hex('tenant-a-product-main-img'),
      isFactualDepiction: true,
    })

    const assetB = await ext.insertAssetInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: `tenants/${TENANT_B}/assets/fryer-main.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 81_920,
      sha256: sha256Hex('tenant-b-foreign-asset'),
      isFactualDepiction: true,
    })

    // 同租户绑定成功
    await ext.bindProductAssetInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      productId: productA.id,
      assetId: assetA.id,
      role: 'MAIN',
    })

    // 跨租户绑定租户 B 的 assetId：被 PostgreSQL FOREIGN KEY (tenant_id, asset_id) REFERENCES asset (tenant_id, id) 硬拦截
    await expect(
      ext.bindProductAssetInDb({
        tenantId: TENANT_A,
        userId: USER_A,
        productId: productA.id,
        assetId: assetB.id,
        role: 'GALLERY',
      }),
    ).rejects.toThrow()

    const boundRowsA = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ asset_id: string; role: string }>('SELECT asset_id, role FROM product_asset WHERE product_id = $1::uuid', [productA.id]),
    )
    expect(boundRowsA.rows).toEqual([{ asset_id: assetA.id, role: 'MAIN' }])
  }, 30_000)

  it('6. B7 glossary_term：多语术语幂等更新、语种过滤与跨租户 RLS 隔离', async () => {
    const ext = getExt()

    const enV1 = await ext.upsertGlossaryTermInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      sourceZh: '整灯光效',
      locale: 'en',
      target: 'Luminous Efficacy',
      note: '照明行业标准译法',
    })
    const enV2 = await ext.upsertGlossaryTermInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      sourceZh: '整灯光效',
      locale: 'en',
      target: 'System Luminous Efficacy',
      note: 'IES LM-79 报告术语',
    })
    expect(enV2.id).toBe(enV1.id)
    expect(enV2.target).toBe('System Luminous Efficacy')

    await ext.upsertGlossaryTermInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      sourceZh: '整灯光效',
      locale: 'de',
      target: 'Systemlichtausbeute',
    })
    await ext.upsertGlossaryTermInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      sourceZh: '不粘涂层',
      locale: 'en',
      target: 'PFAS-Free Non-Stick Coating',
    })

    const termsAEn = await ext.listGlossaryTermsFromDb(TENANT_A, 'en', USER_A)
    const termsAAll = await ext.listGlossaryTermsFromDb(TENANT_A, undefined, USER_A)
    const termsBAll = await ext.listGlossaryTermsFromDb(TENANT_B, undefined, USER_B)

    expect(termsAEn).toEqual([{ sourceZh: '整灯光效', locale: 'en', target: 'System Luminous Efficacy' }])
    expect(termsAAll).toHaveLength(2)
    expect(termsBAll).toEqual([{ sourceZh: '不粘涂层', locale: 'en', target: 'PFAS-Free Non-Stick Coating' }])
  }, 30_000)

  it('7. C8 site_domain：ensureSiteRowInDb 幂等建站、同一站点最多一个 isPrimary=true（site_domain_one_primary）与 RLS 隔离', async () => {
    const ext = getExt()

    const siteA1 = await ext.ensureSiteRowInDb(TENANT_A, 'en')
    const siteA2 = await ext.ensureSiteRowInDb(TENANT_A, 'en')
    expect(siteA2.siteId).toBe(siteA1.siteId)

    const siteB = await ext.ensureSiteRowInDb(TENANT_B, 'en')
    expect(siteB.siteId).not.toBe(siteA1.siteId)

    const primaryDom = await ext.bindSiteDomainInDb({
      tenantId: TENANT_A,
      siteId: siteA1.siteId,
      hostname: 'www.alpha-lighting.example',
      isPrimary: true,
      status: 'ACTIVE',
    })
    expect(primaryDom.isPrimary).toBe(true)
    expect(primaryDom.hostname).toBe('www.alpha-lighting.example')

    const secondaryDom = await ext.bindSiteDomainInDb({
      tenantId: TENANT_A,
      siteId: siteA1.siteId,
      hostname: 'de.alpha-lighting.example',
      isPrimary: false,
    })
    expect(secondaryDom.isPrimary).toBe(false)

    // 底层 PostgreSQL 部分唯一索引 site_domain_one_primary 严禁同站点并存两条 is_primary = true
    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO site_domain (tenant_id, site_id, hostname, is_primary)
           VALUES ($1::uuid, $2::uuid, 'dup-primary.alpha-lighting.example', true)`,
          [TENANT_A, siteA1.siteId],
        ),
      ),
    ).rejects.toThrow()

    // 通过仓储再绑一个 isPrimary: true（无论实现采用自动降级旧主域还是由唯一索引拦截），库中主域数恒为 1
    try {
      await ext.bindSiteDomainInDb({
        tenantId: TENANT_A,
        siteId: siteA1.siteId,
        hostname: 'global.alpha-lighting.example',
        isPrimary: true,
      })
    } catch {
      // 若仓储直接透传 site_domain_one_primary 唯一索引冲突亦符合契约
    }

    const primaryCountRes = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ n: number }>('SELECT count(*)::int AS n FROM site_domain WHERE site_id = $1::uuid AND is_primary = true', [siteA1.siteId]),
    )
    expect(primaryCountRes.rows[0]?.n).toBe(1)

    const bSeeDomains = await t.db.asTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, (tx) => tx.query<{ hostname: string }>('SELECT hostname FROM site_domain'))
    expect(bSeeDomains.rows).toHaveLength(0)
  }, 30_000)

  it('8. C8 mail_dns_setup：营销发信未填独立子域被 PostgreSQL CHECK (purpose <> MARKETING OR sending_subdomain IS NOT NULL) 拒绝', async () => {
    const ext = getExt()

    const { siteId } = await ext.ensureSiteRowInDb(TENANT_A, 'en')
    const domain = await ext.bindSiteDomainInDb({
      tenantId: TENANT_A,
      siteId,
      hostname: 'mail-root.alpha-lighting.example',
      isPrimary: false,
    })

    // 交易/通知类邮件允许无独立子域
    const transactionalSetup = await ext.upsertMailDnsSetupInDb({
      tenantId: TENANT_A,
      domainId: domain.id,
      provider: 'GOOGLE_WORKSPACE',
      purpose: 'TRANSACTIONAL',
      sendingSubdomain: null,
      expectedRecords: { spf: 'v=spf1 include:_spf.google.com ~all' },
    })
    expect(transactionalSetup.purpose).toBe('TRANSACTIONAL')

    // 营销发信未填 sendingSubdomain：被数据库原生 CHECK 约束硬拒绝
    await expect(
      ext.upsertMailDnsSetupInDb({
        tenantId: TENANT_A,
        domainId: domain.id,
        provider: 'ZOHO',
        purpose: 'MARKETING',
        sendingSubdomain: null,
        expectedRecords: { dmarc: 'v=DMARC1; p=quarantine' },
      }),
    ).rejects.toThrow()

    // 营销发信填写独立子域后成功入库
    const marketingSetup = await ext.upsertMailDnsSetupInDb({
      tenantId: TENANT_A,
      domainId: domain.id,
      provider: 'ZOHO',
      purpose: 'MARKETING',
      sendingSubdomain: 'edm.alpha-lighting.example',
      expectedRecords: { spf: 'v=spf1 include:zoho.com ~all', dmarc: 'v=DMARC1; p=reject' },
    })
    expect(marketingSetup.purpose).toBe('MARKETING')
  }, 30_000)

  it('9. D2 inquiry_event：询盘时间线事件追加与按序查询、跨租户复合外键与 RLS 隔离', async () => {
    const ext = getExt()

    await ext.appendInquiryEventInDb({
      tenantId: TENANT_A,
      inquiryId: INQUIRY_A,
      type: 'NOTE',
      actorType: 'USER',
      actorId: USER_A,
      payload: { note: '德国老客户介绍，优先跟进' },
    })
    await ext.appendInquiryEventInDb({
      tenantId: TENANT_A,
      inquiryId: INQUIRY_A,
      type: 'STATUS_CHANGE',
      actorType: 'AI',
      actorId: null,
      payload: { from: 'NEW', to: 'TRIAGED' },
    })
    await ext.appendInquiryEventInDb({
      tenantId: TENANT_A,
      inquiryId: INQUIRY_A,
      type: 'PAYMENT_CHANGE_ALERT',
      actorType: 'SYSTEM',
      actorId: null,
      payload: { reason: 'bank_iban_mismatch_detected' },
    })

    await ext.appendInquiryEventInDb({
      tenantId: TENANT_B,
      inquiryId: INQUIRY_B,
      type: 'NOTE',
      actorType: 'USER',
      actorId: USER_B,
      payload: { note: '租户 B 内部跟进备注' },
    })

    // 跨租户往租户 B 的 inquiryId 写事件被复合外键 (tenant_id, inquiry_id) 拦截
    await expect(
      ext.appendInquiryEventInDb({
        tenantId: TENANT_A,
        inquiryId: INQUIRY_B,
        type: 'NOTE',
        actorType: 'USER',
        actorId: USER_A,
        payload: { illegal: true },
      }),
    ).rejects.toThrow()

    const timelineA = await ext.listInquiryEventsFromDb(TENANT_A, INQUIRY_A)
    expect(timelineA.map((e) => e.type)).toEqual(['NOTE', 'STATUS_CHANGE', 'PAYMENT_CHANGE_ALERT'])
    expect(timelineA[0]?.payload).toEqual({ note: '德国老客户介绍，优先跟进' })

    const crossReadFromB = await ext.listInquiryEventsFromDb(TENANT_B, INQUIRY_A)
    expect(crossReadFromB).toEqual([])
  }, 30_000)

  it('10. A6 notification_binding + notification：成员通知渠道绑定与 (tenant_id, dedupe_key) 幂等防重复推送', async () => {
    const ext = getExt()

    const bind1 = await ext.upsertNotificationBindingInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WHATSAPP',
      address: '+60123456789',
    })
    expect(bind1.channel).toBe('WHATSAPP')
    expect(bind1.address).toBe('+60123456789')

    const bind2 = await ext.upsertNotificationBindingInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WHATSAPP',
      address: '+60198887777',
    })
    expect(bind2.id).toBe(bind1.id)
    expect(bind2.address).toBe('+60198887777')

    const firstPush = await ext.enqueueNotificationInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WHATSAPP',
      templateKey: 'inquiry.high_intent_alert',
      payload: { inquiryId: INQUIRY_A },
      dedupeKey: 'inq-alert:seed-inq-a:v1',
    })
    expect(firstPush.deduplicated).toBe(false)

    const duplicatePush = await ext.enqueueNotificationInDb({
      tenantId: TENANT_A,
      userId: USER_A,
      channel: 'WHATSAPP',
      templateKey: 'inquiry.high_intent_alert',
      payload: { inquiryId: INQUIRY_A },
      dedupeKey: 'inq-alert:seed-inq-a:v1',
    })
    expect(duplicatePush.deduplicated).toBe(true)
    expect(duplicatePush.notificationId).toBe(firstPush.notificationId)

    // 不同租户使用相同 dedupeKey 互不冲突、各自隔离
    const otherTenantPush = await ext.enqueueNotificationInDb({
      tenantId: TENANT_B,
      userId: USER_B,
      channel: 'EMAIL',
      templateKey: 'inquiry.high_intent_alert',
      payload: { inquiryId: INQUIRY_B },
      dedupeKey: 'inq-alert:seed-inq-a:v1',
    })
    expect(otherTenantPush.deduplicated).toBe(false)
    expect(otherTenantPush.notificationId).not.toBe(firstPush.notificationId)

    const countInA = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ n: number }>("SELECT count(*)::int AS n FROM notification WHERE dedupe_key = 'inq-alert:seed-inq-a:v1'"),
    )
    expect(countInA.rows[0]?.n).toBe(1)
  }, 30_000)

  it('11. A3 onboarding_project + checklist_item + time_entry：平台角色写入向导/清单/工时，租户只读本租户进度且写操作被拒绝', async () => {
    const ext = getExt()

    expect(await ext.getTenantOnboardingFromDb(TENANT_A)).toBeNull()

    const step1 = await ext.upsertOnboardingAndChecklistByPlatform({
      staffId: STAFF_ID,
      reason: '交付顾问录入资料核验进度与工时',
      tenantId: TENANT_A,
      stage: 'EXTRACTING',
      checklistKey: 'business_license_verified',
      checklistStatus: 'DONE',
      minutesWorked: 45,
    })
    expect(step1.stage).toBe('EXTRACTING')
    expect(step1.checklistStatus).toBe('DONE')

    const step2 = await ext.upsertOnboardingAndChecklistByPlatform({
      staffId: STAFF_ID,
      reason: '推进至建站质检阶段并登记第二项清单',
      tenantId: TENANT_A,
      stage: 'QA',
      checklistKey: 'custom_domain_bound',
      checklistStatus: 'TODO',
      minutesWorked: 30,
    })
    expect(step2.projectId).toBe(step1.projectId)
    expect(step2.stage).toBe('QA')

    await ext.upsertOnboardingAndChecklistByPlatform({
      staffId: STAFF_ID,
      reason: '初始化乙租户进件向导',
      tenantId: TENANT_B,
      stage: 'COLLECTING',
      checklistKey: 'product_sheet_uploaded',
      checklistStatus: 'BLOCKED',
    })

    const viewA = await ext.getTenantOnboardingFromDb(TENANT_A)
    expect(viewA).not.toBeNull()
    expect(viewA?.stage).toBe('QA')
    expect(viewA?.checklist).toEqual(
      expect.arrayContaining([
        { key: 'business_license_verified', status: 'DONE' },
        { key: 'custom_domain_bound', status: 'TODO' },
      ]),
    )
    expect(viewA?.checklist.some((c) => c.key === 'product_sheet_uploaded')).toBe(false)

    // 核对 time_entry 表真实落库 45 + 30 = 75 分钟，且 app_user 被 REVOKE 写权限
    const minutesRes = await t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ total: number }>('SELECT coalesce(sum(minutes), 0)::int AS total FROM time_entry'),
    )
    expect(minutesRes.rows[0]?.total).toBe(75)

    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) =>
        tx.query("UPDATE onboarding_project SET stage = 'LAUNCHED' WHERE tenant_id = $1::uuid", [TENANT_A]),
      ),
    ).rejects.toThrow(/permission denied/i)
  }, 30_000)

  it('12. H2 workflow_run + workflow_step + approval_request：按 (tenant_id, idempotency_key) 幂等启动工作流、记录步骤与人工审批单', async () => {
    const ext = getExt()

    const firstRun = await ext.startWorkflowRunInDb({
      tenantId: TENANT_A,
      workflowKey: 'W2_SITE_BUILD',
      workflowVersion: '1.2.0',
      budgetMicros: 800_000,
      idempotencyKey: 'w2-build-alpha-001',
      triggerInfo: { source: 'onboarding_ready' },
    })
    expect(firstRun.deduplicated).toBe(false)
    expect(firstRun.run.workflowKey).toBe('W2_SITE_BUILD')
    expect(firstRun.run.budgetMicros).toBe(800_000)

    const dupRun = await ext.startWorkflowRunInDb({
      tenantId: TENANT_A,
      workflowKey: 'W2_SITE_BUILD',
      workflowVersion: '1.2.0',
      budgetMicros: 800_000,
      idempotencyKey: 'w2-build-alpha-001',
    })
    expect(dupRun.deduplicated).toBe(true)
    expect(dupRun.run.id).toBe(firstRun.run.id)

    const aiStep = await ext.recordWorkflowStepAndApprovalInDb({
      tenantId: TENANT_A,
      runId: firstRun.run.id,
      stepKey: 'draft_site_spec',
      kind: 'AI',
      stepStatus: 'SUCCEEDED',
    })
    expect(aiStep.stepId).toBeTruthy()
    expect(aiStep.approvalId).toBeNull()

    const humanStep = await ext.recordWorkflowStepAndApprovalInDb({
      tenantId: TENANT_A,
      runId: firstRun.run.id,
      stepKey: 'await_owner_publish_approval',
      kind: 'HUMAN',
      stepStatus: 'PENDING',
      approval: {
        subjectType: 'SITE_RELEASE',
        subjectId: RELEASE_SUBJECT_A,
        requestedFromUserId: USER_A,
        channel: 'WECHAT',
        summaryZh: '首版英文独立站已通过事实核验，请确认上线',
        expiresAtIso: '2027-01-15T00:00:00.000Z',
      },
    })
    expect(humanStep.approvalId).toBeTruthy()

    // 租户 B 不可见租户 A 的运行实例、步骤与审批请求
    const bVisibility = await t.db.asTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, async (tx) => {
      const runs = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM workflow_run')
      const steps = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM workflow_step')
      const approvals = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM approval_request')
      return {
        runs: runs.rows[0]?.n ?? -1,
        steps: steps.rows[0]?.n ?? -1,
        approvals: approvals.rows[0]?.n ?? -1,
      }
    })
    expect(bVisibility).toEqual({ runs: 0, steps: 0, approvals: 0 })
  }, 30_000)

  it('13. H1 model_endpoint + model_policy：SQL CHECK 禁 anthropic/openai 与 CN 个人数据端点，且 model_policy_pii_guard 触发器硬拦截违规策略', async () => {
    const ext = getExt()

    // 1) CHECK (lower(provider) NOT IN ('anthropic','openai'))
    await expect(
      ext.registerModelEndpointByPlatform({
        staffId: STAFF_ID,
        reason: '测试禁止注册 OpenAI 生产端点',
        key: 'forbid-openai-gpt',
        provider: 'OpenAI',
        model: 'gpt-4o',
        baseUrl: 'https://api.openai.example/v1',
        hosting: 'VENDOR',
        dataRegion: 'SG',
        allowsPersonalData: false,
      }),
    ).rejects.toThrow()

    await expect(
      ext.registerModelEndpointByPlatform({
        staffId: STAFF_ID,
        reason: '测试禁止注册 Anthropic 生产端点',
        key: 'forbid-anthropic-claude',
        provider: 'anthropic',
        model: 'claude-sonnet',
        baseUrl: 'https://api.anthropic.example/v1',
        hosting: 'VENDOR',
        dataRegion: 'SG',
        allowsPersonalData: false,
      }),
    ).rejects.toThrow()

    // 2) CHECK (NOT allows_personal_data OR data_region <> 'CN')
    await expect(
      ext.registerModelEndpointByPlatform({
        staffId: STAFF_ID,
        reason: '测试禁止中国境内端点开启个人数据准入',
        key: 'forbid-cn-pii-endpoint',
        provider: 'alibaba-cn',
        model: 'qwen-max',
        baseUrl: 'https://dashscope.cn.example/v1',
        hosting: 'VENDOR',
        dataRegion: 'CN',
        allowsPersonalData: true,
      }),
    ).rejects.toThrow()

    // 注册合规的非 PII 端点与新加坡 PII 合规端点
    const publicOnlyEp = await ext.registerModelEndpointByPlatform({
      staffId: STAFF_ID,
      reason: '注册仅处理公开产品资料的自托管端点',
      key: 'deepseek-v3-public-cn',
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: 'https://llm-public.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'CN',
      allowsPersonalData: false,
    })

    const sgPiiSafeEp = await ext.registerModelEndpointByPlatform({
      staffId: STAFF_ID,
      reason: '注册新加坡允许处理买家个人数据的合规端点',
      key: 'qwen-plus-intl-sg',
      provider: 'alibaba-intl',
      model: 'qwen-plus',
      baseUrl: 'https://dashscope-intl.sg.example/v1',
      hosting: 'VENDOR',
      dataRegion: 'SG',
      allowsPersonalData: true,
    })

    // 3) 真实 PostgreSQL 触发器 model_policy_pii_guard：PERSONAL 策略指向 allows_personal_data=false 端点时抛错拦截
    await expect(
      ext.registerModelPolicyByPlatform({
        staffId: STAFF_ID,
        reason: '测试违规将含个人信息任务路由至非 PII 端点',
        taskKey: 'inquiry.pii_triage',
        dataLevel: 'PERSONAL',
        primaryEndpointId: publicOnlyEp.endpointId,
        maxOutputTokens: 1024,
        timeoutMs: 15_000,
      }),
    ).rejects.toThrow(/allows_personal_data/i)

    // PUBLIC 策略绑定 non-PII 端点、PERSONAL 策略绑定 SG PII 端点均通过触发器校验
    const pubPolicy = await ext.registerModelPolicyByPlatform({
      staffId: STAFF_ID,
      reason: '公开网页文案生成路由策略',
      taskKey: 'site.copy_generate',
      dataLevel: 'PUBLIC',
      primaryEndpointId: publicOnlyEp.endpointId,
      maxOutputTokens: 2048,
      timeoutMs: 30_000,
    })
    const piiPolicy = await ext.registerModelPolicyByPlatform({
      staffId: STAFF_ID,
      reason: '询盘摘要合规路由策略',
      taskKey: 'inquiry.pii_triage',
      dataLevel: 'PERSONAL',
      primaryEndpointId: sgPiiSafeEp.endpointId,
      maxOutputTokens: 1024,
      timeoutMs: 15_000,
    })
    expect(pubPolicy.policyId).toBeTruthy()
    expect(piiPolicy.policyId).toBeTruthy()
  }, 30_000)

  it('14. H1 / I4 model_call + usage_record + subscription：调用计量入库、同日同指标累加、订阅周期 CHECK 校验与租户只读隔离', async () => {
    const ext = getExt()

    const meterEp = await ext.registerModelEndpointByPlatform({
      staffId: STAFF_ID,
      reason: '注册计量验收专用新加坡模型端点',
      key: 'qwen-flash-meter-sg',
      provider: 'alibaba-intl',
      model: 'qwen-turbo',
      baseUrl: 'https://meter-llm.sg.example/v1',
      hosting: 'VENDOR',
      dataRegion: 'SG',
      allowsPersonalData: true,
    })

    const callA = await ext.recordModelCallInDb({
      tenantId: TENANT_A,
      endpointId: meterEp.endpointId,
      taskKey: 'intake.extract',
      dataLevel: 'INTERNAL',
      promptVersion: '2026-11-v1',
      inputTokens: 1800,
      outputTokens: 620,
      costMicros: 4200,
      status: 'OK',
    })
    expect(callA.callId).toBeTruthy()

    const bSeeCalls = await t.db.asTenant({ tenantId: TENANT_B, userId: USER_B, actor: 'MEMBER' }, (tx) => tx.query<{ id: string }>('SELECT id FROM model_call'))
    expect(bSeeCalls.rows).toHaveLength(0)

    const usage1 = await ext.incrementUsageAndUpsertSubscriptionByPlatform({
      staffId: STAFF_ID,
      reason: '结算首次模型调用成本并开通年度订阅',
      tenantId: TENANT_A,
      meter: 'AI_COST_MICROS',
      periodDate: '2026-11-28',
      deltaQuantity: 4200,
      subscription: {
        plan: 'GROWTH_ANNUAL',
        status: 'ACTIVE',
        billingEntity: 'MY',
        currency: 'MYR',
        periodStart: '2026-11-01',
        periodEnd: '2027-11-01',
      },
    })
    expect(usage1.currentQuantity).toBe(4200)

    const usage2 = await ext.incrementUsageAndUpsertSubscriptionByPlatform({
      staffId: STAFF_ID,
      reason: '同日二次模型调用成本累加',
      tenantId: TENANT_A,
      meter: 'AI_COST_MICROS',
      periodDate: '2026-11-28',
      deltaQuantity: 1800,
    })
    expect(usage2.currentQuantity).toBe(6000)

    // 订阅周期 CHECK (period_end > period_start) 违反时必须被 PostgreSQL 拒绝
    await expect(
      ext.incrementUsageAndUpsertSubscriptionByPlatform({
        staffId: STAFF_ID,
        reason: '测试非法倒挂订阅周期校验',
        tenantId: TENANT_B,
        meter: 'INQUIRIES',
        periodDate: '2026-11-28',
        deltaQuantity: 1,
        subscription: {
          plan: 'TRIAL_PLAN',
          status: 'TRIAL',
          billingEntity: 'US',
          currency: 'USD',
          periodStart: '2027-06-01',
          periodEnd: '2026-06-01',
        },
      }),
    ).rejects.toThrow()

    const recordsA = await ext.listTenantUsageRecordsFromDb(TENANT_A)
    const recordsB = await ext.listTenantUsageRecordsFromDb(TENANT_B)

    expect(recordsA).toEqual([{ meter: 'AI_COST_MICROS', periodDate: '2026-11-28', quantity: 6000 }])
    expect(recordsB).toEqual([])

    // 租户角色篡改 usage_record 或 subscription 被 PostgreSQL REVOKE 权限拒绝
    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) => tx.query('UPDATE usage_record SET quantity = 0 WHERE tenant_id = $1::uuid', [TENANT_A])),
    ).rejects.toThrow(/permission denied/i)
  }, 30_000)
})
