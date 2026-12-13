// 上线第一优先端到端真实数据库验收套件（LAUNCH-GAP-2026-12-13 路径 ② & ③）：
//   1. 商户开户建档 → 商品与人类确认事实账本 → 站点 LIVE 发布 → @platform/renderer 静态编译与目录/搜索读回 → 跨租户 FORCE RLS 读写硬拒绝；
//   2. 买家询盘重复提交幂等落库（仅 1 条记录 + 自动建联系人）→ 轮派规则分配销售 → 销售/未授权/跨租户收件箱隔离 → 授权回复与首回触发器 + 沙盒发信回执。
// 支持在真实 PostgreSQL 18（TEST_DB=real，经 tools/dev/with-db-env.mjs --real 注入 app_login 非超级用户）与 CI 默认 PGlite 下同契约执行。

import { createHash, randomUUID } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { type FactRecord, factRef } from '@platform/core'
import { createTestDb, loadTestMigrations, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { autoAssignInquiryInDb, createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { getLatestOwnReplyDeliveryInDb } from '@platform/db-repositories/own-reply-delivery'
import { createStaticSiteRenderer, type RenderAssetMeta, type SiteSpec } from '@platform/renderer'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'
const TODAY = '2026-12-13'

const TENANT_A = 'e2e10000-0000-4000-8000-000000000001'
const TENANT_B = 'e2e20000-0000-4000-8000-000000000002'
const OWNER_A = 'e2e10000-0000-4000-8000-000000000010'
const SALES_1 = 'e2e10000-0000-4000-8000-000000000011'
const SALES_2 = 'e2e10000-0000-4000-8000-000000000012'
const VIEWER_1 = 'e2e10000-0000-4000-8000-000000000013'
const OWNER_B = 'e2e20000-0000-4000-8000-000000000020'
const STAFF_ID = 'e2e90000-0000-4000-8000-000000000099'

const PAGE_IDS = {
  home: 'e2e10000-0000-4000-8000-000000000201',
  contact: 'e2e10000-0000-4000-8000-000000000202',
  privacy: 'e2e10000-0000-4000-8000-000000000203',
  terms: 'e2e10000-0000-4000-8000-000000000204',
  notFound: 'e2e10000-0000-4000-8000-000000000205',
} as const

const sha256Hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

function buildStorefrontSpec(input: {
  themeId: string
  phoneFactId: string
  efficacyFactId: string
  warrantyFactId: string
  heroAssetId: string
  productSku: string
  productName: string
}): SiteSpec {
  const settings: SiteSpec['settings'] = {
    schemaVersion: 1,
    theme: { id: input.themeId },
    locales: ['en', 'zh-CN'],
    defaultLocale: 'en',
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Request Quote', 'zh-CN': '获取报价' } },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', 'zh-CN': '公司' },
          links: [{ label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Alpha Photonics Sdn Bhd', 'zh-CN': '甲光电照明有限公司' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@alpha-photonics.example',
      phone: factRef(input.phoneFactId),
    },
    seo: {
      titleTemplate: { en: '%s | Alpha Photonics', 'zh-CN': '%s | 甲光电照明' },
      defaultDescription: {
        en: 'Industrial LED high-bay OEM lighting manufacturer.',
        'zh-CN': '工业 LED 高棚灯 OEM 制造商。',
      },
    },
    analytics: {},
  }

  const homeData = (loc: 'en' | 'zh-CN') => ({
    root: {
      props: {
        title: loc === 'en' ? `${input.productName} (${input.productSku})` : `${input.productName}（${input.productSku}）`,
        description: `Direct OEM LED catalog including ${input.productSku}.`,
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: `hero-${loc}`,
          _v: 1,
          headline: `${input.productName} — ${input.productSku}`,
          subheadline: 'Verified OEM industrial high-bay lighting directly from factory.',
          media: {
            kind: 'image',
            image: { assetId: input.heroAssetId, alt: `${input.productSku} industrial LED fixture` },
          },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: `stats-${loc}`,
          _v: 1,
          title: 'Confirmed Factory Facts',
          items: [
            { label: 'Luminous Efficacy', value: factRef(input.efficacyFactId), icon: 'factory' },
            { label: 'Warranty', value: factRef(input.warrantyFactId), icon: 'shield-check' },
          ],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: `inq-home-${loc}`,
          _v: 1,
          title: 'Send Export Inquiry',
          extraFields: ['company', 'country'],
          submitLabel: 'Submit Inquiry',
          successMessage: 'Thank you. Our sales team has received your inquiry.',
          consentText: 'By submitting you agree to inquiry processing.',
        },
      },
    ],
  })

  const contactData = {
    root: { props: { title: 'Contact Export Sales', description: 'Submit OEM quotation inquiry.' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-contact',
          _v: 1,
          title: 'Contact Export Sales',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          successMessage: 'Inquiry received.',
          consentText: 'Your details are used only to answer your inquiry.',
        },
      },
    ],
  }

  const legalPage = (title: string) => ({
    root: { props: { title, description: title } },
    content: [
      {
        type: 'RichText',
        props: {
          id: `legal-${title.toLowerCase().replace(/\s+/g, '-')}`,
          _v: 1,
          width: 'normal',
          content: {
            blocks: [{ type: 'p', children: [{ text: `${title}: Standard export policy.` }] }],
          },
        },
      },
    ],
  })

  const pages: SiteSpec['pages'] = [
    {
      id: PAGE_IDS.home,
      type: 'HOME',
      route: '/',
      document: { schemaVersion: 1, locales: { en: homeData('en'), 'zh-CN': homeData('zh-CN') } },
    },
    {
      id: PAGE_IDS.contact,
      type: 'CONTACT',
      route: '/contact',
      document: { schemaVersion: 1, locales: { en: contactData, 'zh-CN': contactData } },
    },
    {
      id: PAGE_IDS.privacy,
      type: 'PRIVACY',
      route: '/privacy',
      document: { schemaVersion: 1, locales: { en: legalPage('Privacy Policy'), 'zh-CN': legalPage('Privacy Policy') } },
    },
    {
      id: PAGE_IDS.terms,
      type: 'TERMS',
      route: '/terms',
      document: { schemaVersion: 1, locales: { en: legalPage('Terms of Service'), 'zh-CN': legalPage('Terms of Service') } },
    },
    {
      id: PAGE_IDS.notFound,
      type: 'NOT_FOUND',
      route: '/404',
      document: { schemaVersion: 1, locales: { en: legalPage('Page Not Found'), 'zh-CN': legalPage('Page Not Found') } },
    },
  ]

  return { settings, pages }
}

describe(`LAUNCH-REAL-PG-E2E — 双端到端业务闭环与跨租户 RLS 真实数据库验收（${ENGINE}）`, () => {
  let fixture: TestDb
  let repos: ReturnType<typeof createPgDatabaseRepositories>
  let ext: ReturnType<typeof createExtendedPgRepositories>

  beforeAll(async () => {
    fixture = await createTestDb({ engine: ENGINE, files: loadTestMigrations() })
    repos = createPgDatabaseRepositories(fixture.db)
    ext = createExtendedPgRepositories(fixture.db)

    // 注册平台交付顾问账号，供 provisionTenantInDb 使用
    await fixture.admin.execInTransaction(`
      SET LOCAL ROLE app_platform;
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${STAFF_ID}', 'staff-e2e@platform.example', 'E2E 平台顾问')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO staff_account (user_id, role)
      VALUES ('${STAFF_ID}', 'OPERATIONS')
      ON CONFLICT (user_id) DO NOTHING;
      INSERT INTO legal_document_version (doc_type, version, effective_at, summary)
      VALUES ('TERMS', '2026.12', now(), 'E2E test terms version')
      ON CONFLICT (doc_type, version) DO NOTHING;
    `)
  }, 120_000)

  afterAll(async () => {
    if (fixture) await fixture.close()
  }, 30_000)

  it('路径 ②：商户开户 → 建商品与人类确认事实 → 发布 LIVE 站点 → 买家站目录与搜索回读 → 跨租户 FORCE RLS 读写硬拒绝', async () => {
    // 1. 开通合成租户 A 与对照租户 B
    await repos.provisionTenantInDb({
      tenantId: TENANT_A,
      slug: 'alpha-photonics-e2e',
      legalName: 'Alpha Photonics Sdn Bhd',
      displayNameZh: '甲光电照明',
      country: 'MY',
      industryPack: 'lighting',
      industryPackVersion: '1.0',
      ownerUserId: OWNER_A,
      ownerEmail: 'owner-a@alpha-photonics.example',
      ownerDisplayName: '甲负责人',
      staffId: STAFF_ID,
      reason: 'LAUNCH-REAL-PG-E2E synthetic tenant A',
    })
    await repos.provisionTenantInDb({
      tenantId: TENANT_B,
      slug: 'beta-hardware-e2e',
      legalName: 'Beta Hardware Pte Ltd',
      displayNameZh: '乙五金制造',
      country: 'SG',
      industryPack: 'lighting',
      industryPackVersion: '1.0',
      ownerUserId: OWNER_B,
      ownerEmail: 'owner-b@beta-hardware.example',
      ownerDisplayName: '乙负责人',
      staffId: STAFF_ID,
      reason: 'LAUNCH-REAL-PG-E2E synthetic tenant B',
    })

    // 2. 签署协议、建企业档案、品类、素材与商品
    await ext.recordLegalAcceptanceInDb({ tenantId: TENANT_A, userId: OWNER_A, docType: 'TERMS', docVersion: '2026.12' })
    await ext.upsertCompanyProfileInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      businessModels: ['OEM', 'ODM'],
      targetMarkets: ['DE', 'US'],
      introZh: '工业 LED 高棚灯 OEM 制造商',
    })
    const category = await ext.insertCategoryInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      nameZh: 'LED 工业高棚灯',
      slug: 'led-high-bay',
      sortOrder: 1,
    })
    const asset = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-photonics/alp-hb-200w-hero.webp',
      mimeType: 'image/webp',
      sizeBytes: 42_000,
      sha256: sha256Hex('alp-hb-200w-hero'),
      isFactualDepiction: true,
    })
    const product = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      categoryId: category.id,
      sku: 'ALP-HB-200W',
      modelNo: 'LP-200',
      nameZh: '工业高棚灯 200W',
      slug: 'alp-hb-200w',
      status: 'ACTIVE',
    })
    await ext.bindProductAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      productId: product.id,
      assetId: asset.id,
      role: 'MAIN',
    })

    // 3. 写入事实账本并验证仅人类成员可确认（AI 禁确认）
    const phoneDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'contact_phone',
      value: { t: 'text', text: '+60-3-8000-2026' },
      origin: 'OWNER_INPUT',
    })
    const efficacyDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'luminous_efficacy',
      value: { t: 'number', n: 165, unit: 'lm/W' },
      origin: 'OWNER_INPUT',
    })
    const warrantyDraft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'warranty_years',
      value: { t: 'number', n: 5, unit: 'years' },
      origin: 'OWNER_INPUT',
    })

    await expect(repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'AI', id: null }, factId: efficacyDraft.id })).rejects.toThrow()

    const confirmedPhone = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: phoneDraft.id })).confirmed
    const confirmedEfficacy = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: efficacyDraft.id })).confirmed
    const confirmedWarranty = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: warrantyDraft.id })).confirmed
    expect(confirmedEfficacy.status).toBe('CONFIRMED')

    // 4. 通过真实 FactReader 从数据库读回确认事实，发布 LIVE 站点版本，并编译买家静态站
    const renderer = createStaticSiteRenderer()
    const theme = renderer.getThemesForIndustry('lighting')[0]
    if (!theme) throw new Error('missing lighting theme')

    const siteSpec = buildStorefrontSpec({
      themeId: theme.id,
      phoneFactId: confirmedPhone.id,
      efficacyFactId: confirmedEfficacy.id,
      warrantyFactId: confirmedWarranty.id,
      heroAssetId: asset.id,
      productSku: 'ALP-HB-200W',
      productName: 'Industrial High Bay 200W',
    })

    // 4.1 商户会话（app_user）按 0400_c1_site.sql 列级权限初始化站点与已审批 spec，且无权直接篡改 site.status
    const { siteId, specVersionId } = await fixture.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      const s = await tx.query<{ id: string }>(
        `INSERT INTO site (tenant_id, default_locale, locales)
         VALUES ($1::uuid, 'en', ARRAY['en', 'zh-CN']::text[])
         ON CONFLICT (tenant_id) DO UPDATE SET default_locale = EXCLUDED.default_locale, locales = EXCLUDED.locales
         RETURNING id`,
        [TENANT_A],
      )
      const sid = s.rows[0]?.id
      if (!sid) throw new Error('failed to initialize site')
      const sv = await tx.query<{ id: string }>(
        `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
         VALUES ($1::uuid, $2::uuid, 1, '1.0', $3::jsonb, 'OWNER', $4::uuid, 'APPROVED')
         RETURNING id`,
        [TENANT_A, sid, JSON.stringify(siteSpec), OWNER_A],
      )
      const svid = sv.rows[0]?.id
      if (!svid) throw new Error('failed to insert approved site_spec_version')
      return { siteId: sid, specVersionId: svid }
    })

    // 核验 0400_c1_site.sql 列级权限真实生效：商户会话直接改 site.status 必须被 PostgreSQL 拒绝
    await expect(
      fixture.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, (tx) =>
        tx.query("UPDATE site SET status = 'LIVE' WHERE id = $1::uuid", [siteId]),
      ),
    ).rejects.toThrow(/permission denied/i)

    // 4.2 可信发布工作流（asSystem）按 0440 状态机 BUILDING → qa_report(RUNNING→PASSED) → READY → LIVE 原子切换
    const releaseId = randomUUID()
    const qaReportId = randomUUID()
    const release = await fixture.db.asSystem({ tenantId: TENANT_A, workflowKey: 'site.publish', runId: releaseId }, async (tx) => {
      const storagePrefix = `releases/${TENANT_A}/v1/`
      const factCheckJson = { verifiedFactIds: [confirmedPhone.id, confirmedEfficacy.id, confirmedWarranty.id], blockers: 0 }
      await tx.query(
        `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'BUILDING', $5, $6::uuid)`,
        [releaseId, TENANT_A, siteId, specVersionId, storagePrefix, OWNER_A],
      )
      await tx.query(
        `INSERT INTO qa_report (id, tenant_id, release_id, checker_version)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'launch-e2e-1.0')`,
        [qaReportId, TENANT_A, releaseId],
      )
      await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = clock_timestamp() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        qaReportId,
      ])
      await tx.query(`UPDATE site_release SET status = 'READY', qa_report_id = $3::uuid, fact_check = $4::jsonb WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        releaseId,
        qaReportId,
        JSON.stringify(factCheckJson),
      ])
      const live = await tx.query<{ id: string; status: string }>(
        `UPDATE site_release SET status = 'LIVE', published_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id, status`,
        [TENANT_A, releaseId],
      )
      await tx.query(`UPDATE site SET current_release_id = $2::uuid, status = 'LIVE' WHERE tenant_id = $1::uuid AND id = $3::uuid`, [
        TENANT_A,
        releaseId,
        siteId,
      ])
      return { releaseId: live.rows[0]?.id ?? '', status: live.rows[0]?.status ?? '' }
    })
    expect(release.status).toBe('LIVE')

    const factMap = await repos.factReaderForTenant(TENANT_A, OWNER_A).getMany([confirmedPhone.id, confirmedEfficacy.id, confirmedWarranty.id])
    expect(factMap.size).toBe(3)

    const renderAssets = new Map<string, RenderAssetMeta>([
      [
        asset.id,
        {
          id: asset.id,
          publicPath: '/media/alp-hb-200w-hero.webp',
          width: 1200,
          height: 900,
          altText: 'ALP-HB-200W industrial LED fixture',
          contentSha256: asset.sha256,
        },
      ],
    ])

    const compiled = renderer.compileStaticSiteRelease({
      tenantId: TENANT_A,
      releaseId: release.releaseId,
      baseUrl: 'https://alpha-photonics-e2e.sites.example',
      trustLevel: 'T1',
      servingState: 'NORMAL',
      today: TODAY,
      site: siteSpec,
      theme,
      confirmedFacts: new Map<string, FactRecord>(factMap),
      assets: renderAssets,
    })

    const perfAudit = renderer.auditCompiledReleasePerformance(compiled)
    expect(perfAudit.withinBudget).toBe(true)
    expect(perfAudit.thirdPartyScriptCount).toBe(0)

    const homeHtml = compiled.files['index.html']?.content ?? ''
    expect(homeHtml).toContain('ALP-HB-200W')
    expect(homeHtml).toContain('165')
    expect(homeHtml).toContain('lm/W')
    expect(homeHtml).toContain('5')

    const searchIndexFile = Object.entries(compiled.files).find(([k]) => k.includes('search-index') && k.endsWith('.json'))?.[1]?.content ?? ''
    expect(searchIndexFile).toContain('ALP-HB-200W')
    expect(compiled.searchDocumentsCount).toBeGreaterThan(0)

    // 5. 跨租户 FORCE RLS 读写硬拒绝核验（以租户 B 的非超级用户 app_login 会话尝试读写租户 A 数据）
    const tenantBProducts = await ext.listTenantProductsFromDb(TENANT_B, OWNER_B)
    expect(tenantBProducts).toHaveLength(0)

    const crossReads = await fixture.db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const p = await tx.query('SELECT id FROM product WHERE tenant_id = $1::uuid', [TENANT_A])
      const f = await tx.query('SELECT id FROM fact WHERE tenant_id = $1::uuid', [TENANT_A])
      const s = await tx.query('SELECT id FROM site WHERE tenant_id = $1::uuid', [TENANT_A])
      const r = await tx.query('SELECT id FROM site_release WHERE tenant_id = $1::uuid', [TENANT_A])
      return { products: p.rows.length, facts: f.rows.length, sites: s.rows.length, releases: r.rows.length }
    })
    expect(crossReads).toEqual({ products: 0, facts: 0, sites: 0, releases: 0 })

    const crossUpdateRows = await fixture.db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query("UPDATE product SET name_zh = 'tampered' WHERE id = $1::uuid", [product.id])
      return res.rowCount ?? 0
    })
    expect(crossUpdateRows).toBe(0)

    await expect(
      fixture.db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO product (tenant_id, sku, name_zh, slug, status)
           VALUES ($1::uuid, 'FORGED-SKU', '越权商品', 'forged-sku', 'DRAFT')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow()
  }, 60_000)

  it('路径 ③：买家重复提交询盘幂等落单条 → 轮派规则分配销售 → 成员与跨租户收件箱隔离 → 授权回复、首回触发器与沙盒回执', async () => {
    // 1. 为租户 A 启用“销售仅看本人询盘”、新增 2 名销售 + 1 名只读查看者，并配置 ROUND_ROBIN 轮派规则
    await fixture.admin.execInTransaction(`
      SET LOCAL ROLE app_platform;
      UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = '${TENANT_A}';
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${SALES_1}', 'sales1@alpha-photonics.example', '销售甲'),
        ('${SALES_2}', 'sales2@alpha-photonics.example', '销售乙'),
        ('${VIEWER_1}', 'viewer@alpha-photonics.example', '只读成员')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${SALES_1}', 'SALES', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_2}', 'SALES', 'ACTIVE'),
        ('${TENANT_A}', '${VIEWER_1}', 'VIEWER', 'ACTIVE')
      ON CONFLICT (tenant_id, user_id) DO NOTHING;
    `)

    await fixture.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO inquiry_setting (tenant_id, assignment_mode)
         VALUES ($1::uuid, 'ROUND_ROBIN')
         ON CONFLICT (tenant_id) DO UPDATE SET assignment_mode = 'ROUND_ROBIN'`,
        [TENANT_A],
      )
      const members = await tx.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM membership WHERE tenant_id = $1::uuid AND user_id IN ($2::uuid, $3::uuid)`,
        [TENANT_A, SALES_1, SALES_2],
      )
      const byUser = new Map(members.rows.map((m) => [m.user_id, m.id]))
      const m1 = byUser.get(SALES_1)
      const m2 = byUser.get(SALES_2)
      if (!m1 || !m2) throw new Error('missing sales memberships')
      await tx.query(
        `INSERT INTO inquiry_assignment_rule (tenant_id, position, membership_id, enabled)
         VALUES ($1::uuid, 1, $2::uuid, true), ($1::uuid, 2, $3::uuid, true)`,
        [TENANT_A, m1, m2],
      )
    })

    // 2. 模拟买家从渲染页重复提交同一条合成询盘（验证幂等去重 + 仅 1 条真实记录 + 自动关联联系人）
    const firstSubmit = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      channel: 'WEB_FORM',
      externalRef: 'buyer-e2e-dedup-001',
      buyerName: 'Klaus Weber',
      buyerEmail: 'klaus.e2e@de-buyer.example',
      buyerCountry: 'DE',
      message: 'Need FOB quotation for 500pcs ALP-HB-200W 165 lm/W.',
    })
    const duplicateSubmit = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      channel: 'WEB_FORM',
      externalRef: 'buyer-e2e-dedup-001',
      buyerName: 'Klaus Weber',
      buyerEmail: 'klaus.e2e@de-buyer.example',
      buyerCountry: 'DE',
      message: 'Need FOB quotation for 500pcs ALP-HB-200W 165 lm/W.',
    })

    expect(firstSubmit.deduplicated).toBe(false)
    expect(duplicateSubmit.deduplicated).toBe(true)
    expect(duplicateSubmit.inquiry.id).toBe(firstSubmit.inquiry.id)

    const dbCountAndContact = await fixture.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const cnt = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM inquiry WHERE tenant_id = $1::uuid AND external_ref = 'buyer-e2e-dedup-001'`, [
        TENANT_A,
      ])
      const row = await tx.query<{ contact_id: string | null }>(`SELECT contact_id FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        TENANT_A,
        firstSubmit.inquiry.id,
      ])
      return { count: cnt.rows[0]?.n ?? 0, contactId: row.rows[0]?.contact_id ?? null }
    })
    expect(dbCountAndContact.count).toBe(1)
    expect(dbCountAndContact.contactId).not.toBeNull()

    // 3. 轮派自动分配第 1 条给 SALES_1；再提交第 2 条新询盘，轮派自动分配给 SALES_2
    const assigned1 = await autoAssignInquiryInDb(fixture.db, TENANT_A, firstSubmit.inquiry.id)
    expect(assigned1).toBe(SALES_1)

    const secondInquiry = await repos.insertInquiryInDb({
      tenantId: TENANT_A,
      channel: 'WEB_FORM',
      externalRef: 'buyer-e2e-dedup-002',
      buyerName: 'Elena Rossi',
      buyerEmail: 'elena.e2e@it-buyer.example',
      buyerCountry: 'IT',
      message: 'Requesting IES photometric files for ALP-HB-200W.',
    })
    const assigned2 = await autoAssignInquiryInDb(fixture.db, TENANT_A, secondInquiry.inquiry.id)
    expect(assigned2).toBe(SALES_2)

    // 4. 校验成员级与跨租户收件箱隔离
    const inboxSales1 = await listMemberInquiryInboxInDb(fixture.db, TENANT_A, SALES_1)
    const inboxSales2 = await listMemberInquiryInboxInDb(fixture.db, TENANT_A, SALES_2)
    const inboxOwnerA = await listMemberInquiryInboxInDb(fixture.db, TENANT_A, OWNER_A)

    expect(inboxSales1.map((i) => i.id)).toEqual([firstSubmit.inquiry.id])
    expect(inboxSales2.map((i) => i.id)).toEqual([secondInquiry.inquiry.id])
    expect(new Set(inboxOwnerA.map((i) => i.id))).toEqual(new Set([firstSubmit.inquiry.id, secondInquiry.inquiry.id]))

    // 租户 B 负责人跨租户读取租户 A 收件箱必须被拒
    await expect(listMemberInquiryInboxInDb(fixture.db, TENANT_A, OWNER_B)).rejects.toThrow(/forbidden|access required/i)

    // 5. 授权销售 SALES_1 起草并批准回复，经沙盒邮件适配器发出并记录买家沙盒回执（绝不冒充真实外部送达）
    const mailSandbox = createAdapterSuite({ profile: 'local' }).mail
    await mailSandbox.provisionTenant(TENANT_A, `prov-mail-${TENANT_A}`)
    const replyDraftId = randomUUID()
    const replyMsgId = randomUUID()
    const receiptMsgId = randomUUID()
    const approvedAt = '2026-12-13T13:50:00.000Z'

    await fixture.db.asTenant({ tenantId: TENANT_A, userId: SALES_1, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, subject, body, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', 'en', $4, $5, $6::uuid)`,
        [
          replyDraftId,
          TENANT_A,
          firstSubmit.inquiry.id,
          'Re: ALP-HB-200W 165 lm/W Quotation',
          'Thank you Klaus. ALP-HB-200W delivers 165 lm/W with 5 years warranty. Please confirm destination port.',
          SALES_1,
        ],
      )
      await tx.query(
        `INSERT INTO outbound_message
           (id, tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key, approved_by, approved_at)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'REPLY', 'reply@alpha-photonics.example', 'Alpha Photonics', 'klaus.e2e@de-buyer.example', 'sales1@alpha-photonics.example', $5, $6, $7, $8::uuid, $9::timestamptz)`,
        [
          replyMsgId,
          TENANT_A,
          firstSubmit.inquiry.id,
          replyDraftId,
          'Re: ALP-HB-200W 165 lm/W Quotation',
          'Thank you Klaus. ALP-HB-200W delivers 165 lm/W with 5 years warranty.',
          `reply-e2e-${replyMsgId.slice(0, 12)}`,
          SALES_1,
          approvedAt,
        ],
      )
    })

    // 经沙盒邮件适配器发送回复与买家回执，并在系统事务中落盘 SENT 状态（触发 1003_d2_platform_first_reply 触发器）
    const sandboxReply = await mailSandbox.sendMail({
      tenantId: TENANT_A,
      to: 'klaus.e2e@de-buyer.example',
      subject: 'Re: ALP-HB-200W 165 lm/W Quotation',
      bodyText: 'Thank you Klaus. ALP-HB-200W delivers 165 lm/W with 5 years warranty.',
      idempotencyKey: `sandbox-reply-${replyMsgId}`,
    })
    const sandboxReceipt = await mailSandbox.sendMail({
      tenantId: TENANT_A,
      to: 'klaus.e2e@de-buyer.example',
      subject: 'Inquiry Receipt: ALP-HB-200W',
      bodyText: 'We have received your inquiry (sandbox receipt).',
      idempotencyKey: `sandbox-receipt-${receiptMsgId}`,
    })
    expect(sandboxReply.sandbox).toBe(true)
    expect(sandboxReceipt.sandbox).toBe(true)

    await fixture.db.asSystem({ tenantId: TENANT_A, workflowKey: 'mail.delivery', runId: replyMsgId }, async (tx) => {
      await tx.query(
        `UPDATE outbound_message
            SET status = 'SENT', provider = 'sandbox_builtin', provider_message_id = $3
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [TENANT_A, replyMsgId, sandboxReply.messageId],
      )
      await tx.query(
        `INSERT INTO outbound_message
           (id, tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'RECEIPT', 'noreply@alpha-photonics.example', 'klaus.e2e@de-buyer.example', 'Inquiry Receipt: ALP-HB-200W', 'Sandbox receipt', $4)`,
        [receiptMsgId, TENANT_A, firstSubmit.inquiry.id, `receipt-e2e-${receiptMsgId.slice(0, 12)}`],
      )
      await tx.query(
        `UPDATE outbound_message
            SET status = 'SENT', provider = 'sandbox_builtin', provider_message_id = $3
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [TENANT_A, receiptMsgId, sandboxReceipt.messageId],
      )
    })

    // 6. 验证 SALES_1 读回已发回执、1003 触发器写入了 first_replied_at，且只读成员 VIEWER_1 被硬拒绝
    const delivery = await getLatestOwnReplyDeliveryInDb(fixture.db, TENANT_A, SALES_1, firstSubmit.inquiry.id)
    expect(delivery?.replyDraftId).toBe(replyDraftId)
    expect(delivery?.status).toBe('SENT')
    expect(delivery?.sentAtIso).not.toBeNull()

    const firstReplyCheck = await fixture.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ first_replied_at: string | null }>(
        `SELECT first_replied_at::text FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [TENANT_A, firstSubmit.inquiry.id],
      )
      return res.rows[0]?.first_replied_at ?? null
    })
    expect(firstReplyCheck).not.toBeNull()

    await expect(getLatestOwnReplyDeliveryInDb(fixture.db, TENANT_A, VIEWER_1, firstSubmit.inquiry.id)).rejects.toThrow(/forbidden|access required/i)
  }, 60_000)
})
