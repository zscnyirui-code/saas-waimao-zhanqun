import type { Actor, AuditEntry, AuditSink, FactRecord } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import type { BrandAndCatalogStudio, CatalogFactsService, EngineeringAttachmentKind, FactoryGalleryGroup, SelfHostedFontKey } from '../src/index.ts'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const TENANT_A = 'tenant-pkg30-alpha'
const TENANT_B = 'tenant-pkg30-beta'
const USER_OWNER_ID = 'user-pkg30-owner-1'
const HUMAN_OWNER: Actor = { type: 'USER', id: USER_OWNER_ID }

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createStudioHarness(fixedIso = '2026-11-28T09:00:00.000Z'): {
  readonly catalogFacts: CatalogFactsService
  readonly studio: BrandAndCatalogStudio
  readonly audit: AuditSink & { readonly entries: AuditEntry[] }
} {
  const audit = createTestAuditSink()
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({
    catalogFacts,
    audit,
    now: () => new Date(fixedIso),
  })
  return { catalogFacts, studio, audit }
}

function expectSyncDomainAppError(fn: () => unknown, allowedCodes: readonly string[]): AppError {
  try {
    fn()
    throw new Error(`Expected AppError in [${allowedCodes.join(', ')}], but call returned normally`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).not.toBe('not_implemented')
    expect(allowedCodes).toContain(appErr.code)
    return appErr
  }
}

async function expectAsyncDomainAppError(promise: Promise<unknown>, allowedCodes: readonly string[]): Promise<AppError> {
  try {
    await promise
    throw new Error(`Expected AppError in [${allowedCodes.join(', ')}], but promise resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).not.toBe('not_implemented')
    expect(allowedCodes).toContain(appErr.code)
    return appErr
  }
}

describe('@platform/catalog-facts — PKG-30 B3 企业品牌档案 / B4 全功能产品目录 / B5 媒体派生与引用保护', () => {
  it('B3-01/B2-11 upsertCompanyProfile 保存多语名称与五项数值并同步 B2 事实，数值变更时返回引用该事实的 pendingSyncPageIds 且跨租户隔离', async () => {
    const { catalogFacts, studio } = createStudioHarness()

    const first = await studio.upsertCompanyProfile(
      {
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        legalNames: {
          en: 'Apex Photonic Solutions Co., Ltd.',
          'zh-CN': '阿佩克光电科技有限公司',
        },
        shortNames: {
          en: 'Apex Photonics',
          'zh-CN': '阿佩克光电',
        },
        foundedYear: 2014,
        companyType: 'MANUFACTURER',
        registeredAddress: '88 Torch Industrial Ave, Synthetic District',
        factoryAddress: 'Block C2 Binh Duong Synthetic Park',
        employeeCount: 240,
        factoryAreaSqm: 16500,
        productionLineCount: 6,
        annualCapacityUnits: 900000,
        mainMarkets: ['EU', 'NA', 'SEA'],
      },
      { autoConfirmFacts: true },
    )

    expect(first.profile.tenantId).toBe(TENANT_A)
    expect(first.profile.legalNames.en).toBe('Apex Photonic Solutions Co., Ltd.')
    expect(first.profile.shortNames['zh-CN']).toBe('阿佩克光电')
    expect(first.profile.foundedYear).toBe(2014)
    expect(first.profile.employeeCount).toBe(240)
    expect(first.profile.factoryAreaSqm).toBe(16500)
    expect(first.profile.productionLineCount).toBe(6)
    expect(first.profile.annualCapacityUnits).toBe(900000)
    expect(first.pendingSyncPageIds).toEqual([])

    const factIds = Object.values(first.profile.syncedNumericFactIds)
    expect(factIds).toHaveLength(5)
    const storedFactsA = await catalogFacts.readerForTenant(TENANT_A).getMany(factIds)
    expect(storedFactsA.size).toBe(5)
    const storedFactsB = await catalogFacts.readerForTenant(TENANT_B).getMany(factIds)
    expect(storedFactsB.size).toBe(0)
    expect(studio.getCompanyProfile(TENANT_B)).toBeNull()

    await catalogFacts.usageRecorderForTenant(TENANT_A).replaceUsages({ type: 'PAGE_VERSION', id: 'page-about' }, [
      { factId: first.profile.syncedNumericFactIds.employee_count, pointer: '/sections/0/employeeCount' },
      { factId: first.profile.syncedNumericFactIds.annual_capacity, pointer: '/sections/0/annualCapacity' },
    ])
    await catalogFacts
      .usageRecorderForTenant(TENANT_B)
      .replaceUsages({ type: 'PAGE_VERSION', id: 'page-tenant-b' }, [{ factId: first.profile.syncedNumericFactIds.employee_count, pointer: '/hero/staff' }])

    const second = await studio.upsertCompanyProfile(
      {
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        legalNames: first.profile.legalNames,
        shortNames: first.profile.shortNames,
        foundedYear: 2014,
        companyType: 'MANUFACTURER',
        registeredAddress: first.profile.registeredAddress,
        factoryAddress: 'Block C2 Binh Duong Synthetic Park',
        employeeCount: 320,
        factoryAreaSqm: 16500,
        productionLineCount: 8,
        annualCapacityUnits: 1400000,
        mainMarkets: ['EU', 'NA', 'SEA'],
      },
      { autoConfirmFacts: true },
    )

    expect(second.profile.employeeCount).toBe(320)
    expect(second.profile.annualCapacityUnits).toBe(1400000)
    expect(second.pendingSyncPageIds).toContain('page-about')
    expect(second.pendingSyncPageIds).not.toContain('page-tenant-b')
  })

  it('B3-01 商户二次确认未改动的数值草稿：沿用事实编号、返回受影响页面，重复确认不再写事实', async () => {
    const { catalogFacts, studio, audit } = createStudioHarness()
    const input = {
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      legalNames: { en: 'Synthetic Company' },
      shortNames: {},
      foundedYear: 2001,
      companyType: 'MANUFACTURER' as const,
      registeredAddress: 'Synthetic address',
      employeeCount: 80,
      factoryAreaSqm: 3000,
      productionLineCount: 2,
      annualCapacityUnits: 100,
      mainMarkets: [],
    }
    const confirmFact = vi.spyOn(catalogFacts, 'confirmFact')
    const first = await studio.upsertCompanyProfile(input, { autoConfirmFacts: true })
    const oldId = first.profile.syncedNumericFactIds.employee_count
    expect(confirmFact).toHaveBeenCalledWith(
      expect.objectContaining({ factId: oldId, evidence: expect.objectContaining({ evidenceFileId: `company-profile:${TENANT_A}:employee_count` }) }),
    )
    await catalogFacts.usageRecorderForTenant(TENANT_A).replaceUsages({ type: 'PAGE_VERSION', id: 'staff-page' }, [{ factId: oldId, pointer: '/staff' }])

    const update = { ...input, employeeCount: 90 }
    const draft = await studio.upsertCompanyProfile(update)
    const candidateId = draft.profile.syncedNumericFactIds.employee_count
    const reader = catalogFacts.readerForTenant(TENANT_A)
    expect((await reader.getMany([candidateId])).get(candidateId)?.status).toBe('DRAFT')
    await expect(studio.upsertCompanyProfile({ ...update, actor: { type: 'SYSTEM', id: null } }, { autoConfirmFacts: true })).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect((await reader.getMany([candidateId])).get(candidateId)?.status).toBe('DRAFT')

    const confirmed = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
    expect(confirmed.profile.syncedNumericFactIds).toEqual(draft.profile.syncedNumericFactIds)
    expect(confirmed.pendingSyncPageIds).toEqual(['staff-page'])
    // 已保存的候选事实用原证据确认，不用重建的档案证据覆盖它。
    expect(confirmFact.mock.calls.find(([call]) => call.factId === candidateId)?.[0]).not.toHaveProperty('evidence')
    const facts = await reader.getMany([oldId, candidateId])
    expect(facts.get(oldId)?.status).toBe('SUPERSEDED')
    expect(facts.get(candidateId)?.status).toBe('CONFIRMED')

    const retry = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
    expect(retry.profile.syncedNumericFactIds).toEqual(draft.profile.syncedNumericFactIds)
    expect(retry.pendingSyncPageIds).toEqual([])
    expect(audit.entries.filter((entry) => entry.action === 'fact.confirm' && entry.targetId === candidateId)).toHaveLength(1)
  })

  it('B3-02/E1-02 setTradeTermsProfile 与 prefillQuoteFromCatalogAndTradeTerms 自动带出贸易条款，过期价或仅询价产品强制置空单价并要求人工填价', async () => {
    const { catalogFacts, studio } = createStudioHarness()

    const savedTerms = await studio.setTradeTermsProfile(HUMAN_OWNER, {
      tenantId: TENANT_A,
      defaultIncoterm: 'FOB',
      defaultLoadingPort: 'Shenzhen Yantian',
      paymentTermsSummary: '30% T/T deposit, 70% balance against B/L copy',
      standardLeadTimeDays: 21,
      moqPolicy: '100 units per SKU',
      samplePolicy: 'Sample available within 5 days',
      warrantyAndAfterSales: '5 years standard replacement warranty',
    })
    expect(studio.getTradeTermsProfile(TENANT_A)).toEqual(savedTerms)
    expect(studio.getTradeTermsProfile(TENANT_B)).toBeNull()

    const prodValid = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-HB-150W',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-HB-150W-50K', attributes: { wattage: { t: 'number', n: 150, unit: 'W' } } }],
    })
    const prodExpired = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-FL-200W',
      categoryCode: 'floodlight',
      variants: [{ sku: 'APX-FL-200W-50K', attributes: { wattage: { t: 'number', n: 200, unit: 'W' } } }],
    })
    const prodInquiry = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-CUSTOM-600W',
      categoryCode: 'stadium',
      variants: [{ sku: 'APX-CUSTOM-600W-57K', attributes: { wattage: { t: 'number', n: 600, unit: 'W' } } }],
    })

    studio.setProductPricePolicy(TENANT_A, prodValid.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      validUntilDate: '2026-12-31',
      tiers: [
        { minQty: 100, unitPriceMinor: 4800 },
        { minQty: 500, unitPriceMinor: 4300 },
      ],
    })
    studio.setProductPricePolicy(TENANT_A, prodExpired.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      validUntilDate: '2026-11-01',
      tiers: [{ minQty: 50, unitPriceMinor: 5200 }],
    })
    studio.setProductPricePolicy(TENANT_A, prodInquiry.id, {
      mode: 'INQUIRY_ONLY',
      currency: 'USD',
    })

    const prefilled = studio.prefillQuoteFromCatalogAndTradeTerms({
      tenantId: TENANT_A,
      today: '2026-11-28',
      items: [
        { productId: prodValid.id, quantity: 600 },
        { productId: prodExpired.id, quantity: 100 },
        { productId: prodInquiry.id, quantity: 50 },
      ],
    })

    expect(prefilled.incoterm).toBe('FOB')
    expect(prefilled.loadingPort).toBe('Shenzhen Yantian')
    expect(prefilled.paymentTermsSummary).toBe('30% T/T deposit, 70% balance against B/L copy')
    expect(prefilled.lines).toHaveLength(3)

    const validLine = prefilled.lines.find((line) => line.productId === prodValid.id)
    const expiredLine = prefilled.lines.find((line) => line.productId === prodExpired.id)
    const inquiryLine = prefilled.lines.find((line) => line.productId === prodInquiry.id)

    expect(validLine?.modelCode).toBe('APX-HB-150W')
    expect([4300, 4800]).toContain(validLine?.unitPriceMinor)
    expect(validLine?.requiresManualPriceEntry).toBe(false)

    expect(expiredLine?.unitPriceMinor).toBeNull()
    expect(expiredLine?.requiresManualPriceEntry).toBe(true)

    expect(inquiryLine?.unitPriceMinor).toBeNull()
    expect(inquiryLine?.requiresManualPriceEntry).toBe(true)
  })

  it('B3-03 setCompanyContacts 与 getStorefrontPublicContacts 仅暴露 publicOnSite=true 渠道并严密隐藏私密电话与微信', async () => {
    const { studio } = createStudioHarness()

    await studio.setCompanyContacts(TENANT_A, HUMAN_OWNER, {
      email: { value: 'export@synthetic-apex.test', publicOnSite: true },
      whatsapp: { value: '+65-8000-0101', publicOnSite: true },
      address: { value: 'Industrial Zone A, Synthetic City', publicOnSite: true },
      phone: { value: '+86-138-0000-9999', publicOnSite: false },
      wechat: { value: 'private_founder_wx_01', publicOnSite: false },
    })

    const publicContacts = studio.getStorefrontPublicContacts(TENANT_A)
    expect(publicContacts).toEqual({
      email: 'export@synthetic-apex.test',
      whatsapp: '+65-8000-0101',
      address: 'Industrial Zone A, Synthetic City',
    })
    expect('phone' in publicContacts).toBe(false)
    expect('wechat' in publicContacts).toBe(false)
    expect(JSON.stringify(publicContacts)).not.toContain('private_founder_wx_01')
    expect(studio.getStorefrontPublicContacts(TENANT_B)).toEqual({})
  })

  it('B3-04 generateBrandLogoVariants 生成浅色底、深色底及 32x32 Favicon SVG，并对低分辨率标志标记 clarityOk=false', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const hdLogo = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-hd-logo-synthetic-001',
      width: 1200,
      height: 400,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    const lowResLogo = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-low-logo-synthetic-002',
      width: 120,
      height: 120,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })

    const hdVariants = studio.generateBrandLogoVariants({
      tenantId: TENANT_A,
      logoAssetId: hdLogo.id,
      brandMonogram: 'APX',
      primaryHex: '#1e3a8a',
    })
    expect(hdVariants.clarityOk).toBe(true)
    expect(hdVariants.lightBgSvg).toContain('<svg')
    expect(hdVariants.darkBgSvg).toContain('<svg')
    expect(hdVariants.lightBgSvg).not.toBe(hdVariants.darkBgSvg)
    expect(hdVariants.faviconSvg32).toContain('<svg')
    expect(hdVariants.faviconSvg32).toContain('32')

    const lowVariants = studio.generateBrandLogoVariants({
      tenantId: TENANT_A,
      logoAssetId: lowResLogo.id,
      brandMonogram: 'APX',
      primaryHex: '#1e3a8a',
    })
    expect(lowVariants.clarityOk).toBe(false)
  })

  it('B3-05 extractBrandPaletteAndFont 提取主辅色保证主色文字对比度 >= 4.5，并拦截非自托管外部字体', () => {
    const { studio } = createStudioHarness()

    const darkPalette = studio.extractBrandPaletteAndFont({
      sampleRgbHexes: ['#1e3a8a', '#f59e0b', '#0f172a'],
      fontFamily: 'inter',
    })
    expect(darkPalette.fontFamily).toBe('inter')
    expect(darkPalette.primaryHex).toMatch(/^#[0-9a-f]{6}$/i)
    expect(darkPalette.accentHex).toMatch(/^#[0-9a-f]{6}$/i)
    expect(['#ffffff', '#0f172a']).toContain(darkPalette.onPrimaryTextHex)
    expect(darkPalette.contrastRatioOnPrimary).toBeGreaterThanOrEqual(4.5)

    const brightPalette = studio.extractBrandPaletteAndFont({
      sampleRgbHexes: ['#fde047', '#1d4ed8'],
      fontFamily: 'ibm-plex-sans',
    })
    expect(brightPalette.contrastRatioOnPrimary).toBeGreaterThanOrEqual(4.5)

    expectSyncDomainAppError(
      () =>
        studio.extractBrandPaletteAndFont({
          sampleRgbHexes: ['#1e3a8a', '#f59e0b'],
          fontFamily: 'google-cdn-roboto' as unknown as SelfHostedFontKey,
        }),
      ['invalid_input', 'validation_failed', 'forbidden', 'gate_blocked'],
    )
  })

  it('B3-06 setBrandVoice 与 validateCopyAgainstBrandVoice 准确检测缺失必用词与命中禁用词', async () => {
    const { studio } = createStudioHarness()

    await studio.setBrandVoice(HUMAN_OWNER, {
      tenantId: TENANT_A,
      preset: 'TECHNICAL',
      requiredTerms: ['LM-80', 'IP66'],
      forbiddenTerms: ['cheapest', 'guaranteed #1'],
    })

    const badCheck = studio.validateCopyAgainstBrandVoice(TENANT_A, 'We offer the cheapest industrial fixture, guaranteed #1 in the market with IP66 body.')
    expect(badCheck.compliant).toBe(false)
    expect(badCheck.missingRequiredTerms).toEqual(['LM-80'])
    expect(badCheck.hitForbiddenTerms).toEqual(expect.arrayContaining(['cheapest', 'guaranteed #1']))

    const goodCheck = studio.validateCopyAgainstBrandVoice(
      TENANT_A,
      'Precision die-cast luminaire engineered with LM-80 tested LEDs and IP66 marine protection.',
    )
    expect(goodCheck.compliant).toBe(true)
    expect(goodCheck.missingRequiredTerms).toEqual([])
    expect(goodCheck.hitForbiddenTerms).toEqual([])
  })

  it('B3-07 draftCompanyStoryFromConfirmedFacts 仅编入 CONFIRMED 且未过期事实生成短中长三版故事，忽略或拒绝草稿与过期事实', () => {
    const { studio } = createStudioHarness('2026-11-28T09:00:00.000Z')

    const factFounded: FactRecord = {
      id: '11111111-1111-4111-8111-111111111101',
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'founded_year',
      value: { t: 'number', n: 2014 },
      status: 'CONFIRMED',
      riskLevel: 'HIGH',
      validUntil: null,
    }
    const factArea: FactRecord = {
      id: '11111111-1111-4111-8111-111111111102',
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'factory_area_sqm',
      value: { t: 'number', n: 16500, unit: 'sqm' },
      status: 'CONFIRMED',
      riskLevel: 'MEDIUM',
      validUntil: '2028-12-31',
    }
    const confirmedFacts: readonly FactRecord[] = [factFounded, factArea]

    const cleanStory = studio.draftCompanyStoryFromConfirmedFacts({
      tenantId: TENANT_A,
      locale: 'en',
      facts: confirmedFacts,
    })
    expect(cleanStory.shortBio.length).toBeGreaterThan(10)
    expect(cleanStory.mediumStory.length).toBeGreaterThanOrEqual(cleanStory.shortBio.length)
    expect(cleanStory.fullAboutNarrative.length).toBeGreaterThanOrEqual(cleanStory.mediumStory.length)
    expect(cleanStory.usedFactIds).toEqual(expect.arrayContaining([factFounded.id, factArea.id]))

    const draftFact: FactRecord = {
      id: '11111111-1111-4111-8111-111111111103',
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'unverified_claim',
      value: { t: 'text', text: 'UNVERIFIED_DRAFT_SECRET_999' },
      status: 'DRAFT',
      riskLevel: 'LOW',
      validUntil: null,
    }
    const expiredFact: FactRecord = {
      id: '11111111-1111-4111-8111-111111111104',
      subjectType: 'CERTIFICATE',
      subjectId: null,
      attributeKey: 'iso_cert',
      value: { t: 'text', text: 'EXPIRED_CERT_TOKEN_2019' },
      status: 'CONFIRMED',
      riskLevel: 'HIGH',
      validUntil: '2020-01-01',
    }

    try {
      const mixedStory = studio.draftCompanyStoryFromConfirmedFacts({
        tenantId: TENANT_A,
        locale: 'en',
        facts: [...confirmedFacts, draftFact, expiredFact],
      })
      expect(mixedStory.usedFactIds).not.toContain(draftFact.id)
      expect(mixedStory.usedFactIds).not.toContain(expiredFact.id)
      expect(mixedStory.fullAboutNarrative).not.toContain('UNVERIFIED_DRAFT_SECRET_999')
      expect(mixedStory.fullAboutNarrative).not.toContain('EXPIRED_CERT_TOKEN_2019')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      const appErr = err as AppError
      expect(appErr.code).not.toBe('not_implemented')
      expect(['fact_unconfirmed', 'validation_failed', 'precondition_failed', 'invalid_input']).toContain(appErr.code)
    }
  })

  it('B3-08 assignFactoryGalleryAsset 支持七大实景分组管理，并严格拦截 AI 生成图混入工厂实拍相册', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const groups: readonly FactoryGalleryGroup[] = ['EXTERIOR', 'WORKSHOP', 'PRODUCTION_LINE', 'TESTING_LAB', 'WAREHOUSE', 'EXHIBITION', 'TEAM']

    for (const [idx, group] of groups.entries()) {
      const realPhoto = catalogFacts.registerAsset({
        tenantId: TENANT_A,
        sha256: `sha256-factory-real-${idx}`,
        width: 1600,
        height: 1200,
        origin: 'MERCHANT',
        hasThirdPartyWatermark: false,
      })
      const assigned = studio.assignFactoryGalleryAsset({
        tenantId: TENANT_A,
        group,
        assetId: realPhoto.id,
      })
      expect(assigned).toContain(realPhoto.id)
    }

    const gallery = studio.getFactoryGalleryByGroup(TENANT_A)
    for (const group of groups) {
      expect(gallery[group]).toHaveLength(1)
    }

    const aiAsset = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-ai-fake-factory-001',
      width: 1600,
      height: 1200,
      origin: 'AI',
      hasThirdPartyWatermark: false,
    })

    expectSyncDomainAppError(
      () =>
        studio.assignFactoryGalleryAsset({
          tenantId: TENANT_A,
          group: 'WORKSHOP',
          assetId: aiAsset.id,
        }),
      ['validation_failed', 'invalid_input', 'forbidden', 'gate_blocked', 'precondition_failed'],
    )
  })

  it('B4-01 upsertCategoryNode 支持最多三级分类树（第四级抛 AppError）、reorderCategories 拖拽重排及单产品挂载多分类', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const l1 = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'industrial-lighting',
      names: { en: 'Industrial Lighting', 'zh-CN': '工业照明' },
      parentId: null,
      sortOrder: 1,
    })
    const l2a = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'outdoor-area',
      names: { en: 'Outdoor Area', 'zh-CN': '户外场地' },
      parentId: l1.id,
      sortOrder: 1,
    })
    const l2b = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'indoor-warehouse',
      names: { en: 'Indoor Warehouse', 'zh-CN': '室内仓储' },
      parentId: l1.id,
      sortOrder: 2,
    })
    const l3 = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'high-mast-flood',
      names: { en: 'High Mast Floodlights', 'zh-CN': '高杆投光灯' },
      parentId: l2a.id,
      sortOrder: 1,
    })

    expect(l1.depth).toBe(1)
    expect(l2a.depth).toBe(2)
    expect(l3.depth).toBe(3)

    expectSyncDomainAppError(
      () =>
        studio.upsertCategoryNode({
          tenantId: TENANT_A,
          code: 'level-four-illegal',
          names: { en: 'Too Deep' },
          parentId: l3.id,
        }),
      ['validation_failed', 'invalid_input', 'conflict', 'precondition_failed'],
    )

    const reordered = studio.reorderCategories(TENANT_A, [l2b.id, l2a.id])
    const reorderedB = reordered.find((node) => node.id === l2b.id)
    const reorderedA = reordered.find((node) => node.id === l2a.id)
    expect(reorderedB !== undefined && reorderedA !== undefined && reorderedB.sortOrder < reorderedA.sortOrder).toBe(true)

    const product = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-MULTI-CAT-01',
      categoryCode: 'outdoor-area',
      variants: [{ sku: 'APX-MULTI-CAT-01-STD', attributes: {} }],
    })
    const mounted = studio.assignProductCategories(TENANT_A, product.id, [l2b.id, l3.id])
    expect(mounted).toEqual([l2b.id, l3.id])
    expect(studio.listCategoryTree(TENANT_B)).toEqual([])
  })

  it('B4-03/B4-04 setProductParentAttributes 与 buildVariantComparisonMatrix 实现父属性继承、子变体同名覆盖与差异列提取', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const product = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-MODULAR-HB',
      categoryCode: 'high-bay',
      variants: [
        {
          sku: 'APX-MOD-100W',
          attributes: {
            wattage: { t: 'number', n: 100, unit: 'W' },
            beam_angle: { t: 'number', n: 90, unit: 'deg' },
          },
        },
        {
          sku: 'APX-MOD-200W',
          attributes: {
            wattage: { t: 'number', n: 200, unit: 'W' },
            housing_finish: { t: 'text', text: 'Marine Silver' },
          },
        },
      ],
    })

    studio.setProductParentAttributes(TENANT_A, product.id, {
      ip_rating: { t: 'enum', code: 'ip66' },
      beam_angle: { t: 'number', n: 120, unit: 'deg' },
      housing_finish: { t: 'text', text: 'Matte Black' },
    })

    const matrix = studio.buildVariantComparisonMatrix(TENANT_A, product.id)
    expect(matrix.rows).toHaveLength(2)

    const row100 = matrix.rows.find((row) => row.sku === 'APX-MOD-100W')
    const row200 = matrix.rows.find((row) => row.sku === 'APX-MOD-200W')

    expect(row100?.mergedAttributes.ip_rating).toEqual({ t: 'enum', code: 'ip66' })
    expect(row100?.mergedAttributes.beam_angle).toEqual({ t: 'number', n: 90, unit: 'deg' })
    expect(row100?.mergedAttributes.housing_finish).toEqual({ t: 'text', text: 'Matte Black' })

    expect(row200?.mergedAttributes.ip_rating).toEqual({ t: 'enum', code: 'ip66' })
    expect(row200?.mergedAttributes.beam_angle).toEqual({ t: 'number', n: 120, unit: 'deg' })
    expect(row200?.mergedAttributes.housing_finish).toEqual({ t: 'text', text: 'Marine Silver' })

    expect(matrix.differingAttributeKeys).toEqual(expect.arrayContaining(['wattage', 'beam_angle', 'housing_finish']))
    expect(matrix.differingAttributeKeys).not.toContain('ip_rating')
  })

  it('B4-05 setProductPackagingAndLogistics 精确计算外箱 CBM 及 20GP/40GP/40HQ 递增装柜件数', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const product = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-PACK-120W',
      categoryCode: 'floodlight',
      variants: [{ sku: 'APX-PACK-120W-A', attributes: {} }],
    })

    const estimate = studio.setProductPackagingAndLogistics(TENANT_A, product.id, {
      unitLengthCm: 38,
      unitWidthCm: 28,
      unitHeightCm: 11,
      netWeightKg: 3.6,
      grossWeightKg: 4.1,
      pcsPerCarton: 4,
      cartonLengthCm: 50,
      cartonWidthCm: 40,
      cartonHeightCm: 25,
      cartonGrossWeightKg: 17.2,
      hsCode: '94054290',
    })

    expect(estimate.cartonCbm).toBeCloseTo(0.05, 5)
    expect(Number.isInteger(estimate.estimatedUnits20GP)).toBe(true)
    expect(Number.isInteger(estimate.estimatedUnits40GP)).toBe(true)
    expect(Number.isInteger(estimate.estimatedUnits40HQ)).toBe(true)
    expect(estimate.estimatedUnits20GP).toBeGreaterThanOrEqual(1800)
    expect(estimate.estimatedUnits20GP).toBeLessThanOrEqual(2400)
    expect(estimate.estimatedUnits20GP).toBeLessThan(estimate.estimatedUnits40GP)
    expect(estimate.estimatedUnits40GP).toBeLessThan(estimate.estimatedUnits40HQ)
  })

  it('B4-06 setProductPricePolicy 与 resolveProductPriceForStorefront 支持三种价格展示策略且超期自动降级为 INQUIRY_ONLY', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const prodTiered = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-PRICE-TIER',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-PRICE-TIER-1', attributes: {} }],
    })
    const prodRange = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-PRICE-RANGE',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-PRICE-RANGE-1', attributes: {} }],
    })
    const prodInquiry = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-PRICE-INQ',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-PRICE-INQ-1', attributes: {} }],
    })

    studio.setProductPricePolicy(TENANT_A, prodTiered.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      validUntilDate: '2026-11-30',
      tiers: [
        { minQty: 50, unitPriceMinor: 3900 },
        { minQty: 200, unitPriceMinor: 3500 },
      ],
    })
    studio.setProductPricePolicy(TENANT_A, prodRange.id, {
      mode: 'RANGE_REFERENCE',
      currency: 'USD',
      validUntilDate: '2026-12-15',
      rangeMinMinor: 3200,
      rangeMaxMinor: 4100,
    })
    studio.setProductPricePolicy(TENANT_A, prodInquiry.id, {
      mode: 'INQUIRY_ONLY',
      currency: 'USD',
    })

    const activeTiered = studio.resolveProductPriceForStorefront(TENANT_A, prodTiered.id, '2026-11-28')
    expect(activeTiered.effectiveMode).toBe('TIERED_PUBLIC')
    expect(activeTiered.degradedDueToExpiry).toBe(false)
    expect(activeTiered.referenceUnitPriceMinorForQuote).not.toBeNull()
    expect(activeTiered.displaySummaryEn.length).toBeGreaterThan(0)

    const expiredTiered = studio.resolveProductPriceForStorefront(TENANT_A, prodTiered.id, '2026-12-01')
    expect(expiredTiered.effectiveMode).toBe('INQUIRY_ONLY')
    expect(expiredTiered.degradedDueToExpiry).toBe(true)
    expect(expiredTiered.referenceUnitPriceMinorForQuote).toBeNull()

    const activeRange = studio.resolveProductPriceForStorefront(TENANT_A, prodRange.id, '2026-11-28')
    expect(activeRange.effectiveMode).toBe('RANGE_REFERENCE')
    expect(activeRange.degradedDueToExpiry).toBe(false)
    expect(activeRange.referenceUnitPriceMinorForQuote).not.toBeNull()

    const inquiryView = studio.resolveProductPriceForStorefront(TENANT_A, prodInquiry.id, '2026-11-28')
    expect(inquiryView.effectiveMode).toBe('INQUIRY_ONLY')
    expect(inquiryView.degradedDueToExpiry).toBe(false)
    expect(inquiryView.referenceUnitPriceMinorForQuote).toBeNull()
  })

  it('B4-07/B4-08 attachEngineeringFile 存取五类工程附件，upsertProductLocalizedCopy 在主语言更新后自动标记其余语种进 staleLocales', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const product = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-ENG-300W',
      categoryCode: 'stadium',
      variants: [{ sku: 'APX-ENG-300W-STD', attributes: {} }],
    })

    const kinds: readonly EngineeringAttachmentKind[] = ['IES', 'LDT', 'STEP_3D', 'CAD_DWG', 'MANUAL_PDF']
    for (const [idx, kind] of kinds.entries()) {
      studio.attachEngineeringFile(TENANT_A, product.id, {
        fileId: `file-eng-${idx}`,
        kind,
        fileName: `apx-300w-${kind.toLowerCase()}.bin`,
        byteSize: 2048 * (idx + 1),
      })
    }
    const attachments = studio.listEngineeringFiles(TENANT_A, product.id)
    expect(attachments.map((item) => item.kind)).toEqual(kinds)

    const enabledLocales = ['en', 'de', 'es'] as const
    studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales,
      locale: 'en',
      copy: {
        title: '300W Asymmetric Stadium Floodlight',
        bulletPoints: ['160 lm/W high efficacy', 'Anti-glare visor'],
        descriptionBody: 'Engineered for ports and sports arenas.',
      },
    })
    studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales,
      locale: 'de',
      copy: {
        title: '300W Asymmetrischer Stadionfluter',
        bulletPoints: ['160 lm/W Effizienz'],
        descriptionBody: 'Entwickelt für Häfen und Sportarenen.',
      },
    })
    const afterEs = studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales,
      locale: 'es',
      copy: {
        title: 'Proyector de Estadio 300W',
        bulletPoints: ['160 lm/W alta eficacia'],
        descriptionBody: 'Diseñado para puertos y estadios.',
      },
    })
    expect(afterEs.staleLocales).toEqual([])

    const afterPrimaryUpdate = studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales,
      locale: 'en',
      copy: {
        title: '300W Gen-2 Asymmetric Stadium Floodlight',
        bulletPoints: ['170 lm/W upgraded efficacy', '10kV surge protection'],
        descriptionBody: 'Updated generation with marine grade coating.',
      },
    })
    expect(afterPrimaryUpdate.staleLocales).toEqual(expect.arrayContaining(['de', 'es']))
    expect(afterPrimaryUpdate.staleLocales).not.toContain('en')
  })

  it('B4-09 evaluateProductCompleteness 与 activateProductWithGate 拦截缺主图或缺文案的不完整产品上架，补齐达标后置为 ACTIVE', async () => {
    const { catalogFacts, studio } = createStudioHarness()

    const incompleteProduct = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-GATE-01',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-GATE-01-A', attributes: {} }],
      primaryAssetId: null,
    })

    const lowEval = studio.evaluateProductCompleteness(TENANT_A, incompleteProduct.id, 80)
    expect(lowEval.publishReady).toBe(false)
    expect(lowEval.missingItems.length).toBeGreaterThan(0)

    await expectAsyncDomainAppError(studio.activateProductWithGate(TENANT_A, HUMAN_OWNER, incompleteProduct.id, 80), [
      'gate_blocked',
      'precondition_failed',
      'validation_failed',
      'invalid_state',
    ])

    const heroAsset = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-product-hero-gate-01',
      width: 1600,
      height: 1600,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      productId: incompleteProduct.id,
      modelCode: 'APX-GATE-01',
      categoryCode: 'high-bay',
      variants: [{ sku: 'APX-GATE-01-A', attributes: { wattage: { t: 'number', n: 150, unit: 'W' } } }],
      primaryAssetId: heroAsset.id,
    })
    const cat = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'high-bay',
      names: { en: 'High Bay' },
      parentId: null,
    })
    studio.assignProductCategories(TENANT_A, incompleteProduct.id, [cat.id])
    studio.setProductParentAttributes(TENANT_A, incompleteProduct.id, {
      ip_rating: { t: 'enum', code: 'ip66' },
      input_voltage: { t: 'text', text: '100-277V AC' },
    })
    studio.setProductPackagingAndLogistics(TENANT_A, incompleteProduct.id, {
      unitLengthCm: 35,
      unitWidthCm: 35,
      unitHeightCm: 15,
      netWeightKg: 4.0,
      grossWeightKg: 4.8,
      pcsPerCarton: 2,
      cartonLengthCm: 40,
      cartonWidthCm: 40,
      cartonHeightCm: 35,
      cartonGrossWeightKg: 10.2,
      hsCode: '94054290',
    })
    studio.setProductPricePolicy(TENANT_A, incompleteProduct.id, {
      mode: 'INQUIRY_ONLY',
      currency: 'USD',
    })
    studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: incompleteProduct.id,
      primaryLocale: 'en',
      enabledLocales: ['en'],
      locale: 'en',
      copy: {
        title: '150W Industrial UFO High Bay Light',
        bulletPoints: ['IP66 waterproof', '5-year warranty', 'Die-cast aluminum heatsink'],
        descriptionBody: 'Heavy-duty LED high bay luminaire built for logistics warehouses and manufacturing workshops.',
      },
    })

    const readyEval = studio.evaluateProductCompleteness(TENANT_A, incompleteProduct.id, 80)
    expect(readyEval.publishReady).toBe(true)
    expect(readyEval.score).toBeGreaterThanOrEqual(80)

    const activated = await studio.activateProductWithGate(TENANT_A, HUMAN_OWNER, incompleteProduct.id, 80)
    expect(activated.status).toBe('ACTIVE')
  })

  it('B4-10/B4-12/B4-13 batchOperateProducts 批量改状态移分类、exportProductsCatalogCsv 防公式注入转义及 linkRelatedProducts 跨租户拦截', async () => {
    const { catalogFacts, studio } = createStudioHarness()

    const targetCat = studio.upsertCategoryNode({
      tenantId: TENANT_A,
      code: 'batch-target',
      names: { en: 'Batch Target' },
      parentId: null,
    })

    const prod1 = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: "=CMD|' /C calc'!A0",
      categoryCode: 'legacy',
      variants: [{ sku: 'SKU-CSV-FORMULA-1', attributes: {} }],
    })
    const prod2 = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-BATCH-02',
      categoryCode: 'legacy',
      variants: [{ sku: 'SKU-BATCH-2', attributes: {} }],
    })
    const prodOtherTenant = catalogFacts.upsertProduct({
      tenantId: TENANT_B,
      modelCode: 'TENANT-B-SECRET-MODEL',
      categoryCode: 'other',
      variants: [{ sku: 'SKU-TENANT-B', attributes: {} }],
    })

    const moved = await studio.batchOperateProducts({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      productIds: [prod1.id, prod2.id],
      action: { kind: 'MOVE_CATEGORY', categoryId: targetCat.id },
    })
    expect(moved.updatedCount).toBe(2)

    const markedTrans = await studio.batchOperateProducts({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      productIds: [prod1.id, prod2.id],
      action: { kind: 'MARK_TRANSLATION_NEEDED', targetLocales: ['de', 'fr'] },
    })
    expect(markedTrans.updatedCount).toBe(2)

    const archived = await studio.batchOperateProducts({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      productIds: [prod2.id],
      action: { kind: 'SET_STATUS', status: 'ARCHIVED' },
    })
    expect(archived.updatedCount).toBe(1)

    const csv = studio.exportProductsCatalogCsv(TENANT_A)
    expect(csv).toContain('APX-BATCH-02')
    expect(csv).not.toContain('TENANT-B-SECRET-MODEL')
    const rawCells = csv.split(/\r?\n/).flatMap((line) => line.split(','))
    for (const cell of rawCells) {
      const unquoted = cell.startsWith('"') && cell.endsWith('"') ? cell.slice(1, -1) : cell
      expect(unquoted.startsWith('=CMD')).toBe(false)
    }

    studio.linkRelatedProducts({
      tenantId: TENANT_A,
      sourceProductId: prod1.id,
      targetProductId: prod2.id,
      kind: 'ACCESSORY',
    })
    expect(studio.listRelatedProducts(TENANT_A, prod1.id)).toEqual([{ targetProductId: prod2.id, kind: 'ACCESSORY' }])

    expectSyncDomainAppError(
      () =>
        studio.linkRelatedProducts({
          tenantId: TENANT_A,
          sourceProductId: prod1.id,
          targetProductId: prodOtherTenant.id,
          kind: 'SAME_SERIES',
        }),
      ['not_found', 'forbidden', 'validation_failed', 'invalid_input'],
    )
  })

  it('B4-12/B4-13 generateProductDatasheetHtml 仅渲染已确认事实且防 XSS 转义并内嵌二维码 SVG，saveProductVersionSnapshot 与 restoreProductVersion 完整恢复历史快照', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const catV1 = studio.upsertCategoryNode({ tenantId: TENANT_A, code: 'cat-v1', names: { en: 'Cat V1' }, parentId: null })
    const catV2 = studio.upsertCategoryNode({ tenantId: TENANT_A, code: 'cat-v2', names: { en: 'Cat V2' }, parentId: null })

    const product = catalogFacts.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'APX-DS-500W',
      categoryCode: 'cat-v1',
      variants: [{ sku: 'APX-DS-500W-STD', attributes: {} }],
    })
    studio.assignProductCategories(TENANT_A, product.id, [catV1.id])
    studio.setProductParentAttributes(TENANT_A, product.id, { wattage: { t: 'number', n: 500, unit: 'W' } })
    studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales: ['en'],
      locale: 'en',
      copy: {
        title: 'APX-DS-500W V1 Title <script>alert("xss")</script>',
        bulletPoints: ['Marine Grade'],
        descriptionBody: 'Initial v1 body',
      },
    })

    const snap1 = studio.saveProductVersionSnapshot(TENANT_A, USER_OWNER_ID, product.id)
    expect(snap1.version).toBe(1)

    studio.assignProductCategories(TENANT_A, product.id, [catV2.id])
    studio.setProductParentAttributes(TENANT_A, product.id, { wattage: { t: 'number', n: 600, unit: 'W' } })
    studio.upsertProductLocalizedCopy({
      tenantId: TENANT_A,
      productId: product.id,
      primaryLocale: 'en',
      enabledLocales: ['en'],
      locale: 'en',
      copy: {
        title: 'APX-DS-500W V2 Mutated Title',
        bulletPoints: ['Mutated'],
        descriptionBody: 'Mutated v2 body',
      },
    })
    const snap2 = studio.saveProductVersionSnapshot(TENANT_A, USER_OWNER_ID, product.id)
    expect(snap2.version).toBe(2)
    expect(studio.listProductVersions(TENANT_A, product.id)).toHaveLength(2)

    const restored = studio.restoreProductVersion(TENANT_A, USER_OWNER_ID, product.id, 1)
    expect(restored.categoryIds).toEqual([catV1.id])
    expect(restored.parentAttributes.wattage).toEqual({ t: 'number', n: 500, unit: 'W' })
    expect(restored.localizedCopy.en?.title).toContain('APX-DS-500W V1 Title')

    const factsForDatasheet: readonly FactRecord[] = [
      {
        id: '22222222-2222-4222-8222-222222222201',
        subjectType: 'PRODUCT',
        subjectId: product.id,
        attributeKey: 'luminous_flux',
        value: { t: 'number', n: 82500, unit: 'lm' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: null,
      },
      {
        id: '22222222-2222-4222-8222-222222222202',
        subjectType: 'PRODUCT',
        subjectId: product.id,
        attributeKey: 'draft_secret_param',
        value: { t: 'text', text: 'UNCONFIRMED_DATASHEET_LEAK_777' },
        status: 'DRAFT',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ]

    const datasheet = studio.generateProductDatasheetHtml({
      tenantId: TENANT_A,
      productId: product.id,
      locale: 'en',
      today: '2026-11-28',
      confirmedFacts: factsForDatasheet,
      verificationUrl: 'https://verify.synthetic-apex.test/p/apx-ds-500w',
    })

    expect(datasheet.qrSvg).toContain('<svg')
    expect(datasheet.html).toContain('<svg')
    expect(datasheet.html).toMatch(/82,?500/)
    expect(datasheet.html).not.toContain('UNCONFIRMED_DATASHEET_LEAK_777')
    expect(datasheet.html).not.toContain('<script>alert("xss")</script>')
  })

  it('B5-02/B5-03/B5-04 buildResponsiveImageDerivatives 输出 6 档裁剪规格、多语 Alt 草稿确认及 createWhiteBgCutoutSpec 白底抠图与 AI 源图拦截', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const sourceImg = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-responsive-source-2400x1600',
      width: 2400,
      height: 1600,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })

    const derivatives = studio.buildResponsiveImageDerivatives({
      tenantId: TENANT_A,
      assetId: sourceImg.id,
      focalPoint: { fx: 0.7, fy: 0.35 },
    })
    expect(derivatives).toHaveLength(6)
    const combos = new Set(derivatives.map((d) => `${d.targetWidth}:${d.format}`))
    expect(combos).toEqual(new Set(['400:webp', '800:webp', '1600:webp', '400:avif', '800:avif', '1600:avif']))
    for (const d of derivatives) {
      expect(d.cropBox.x).toBeGreaterThanOrEqual(0)
      expect(d.cropBox.y).toBeGreaterThanOrEqual(0)
      expect(d.cropBox.width).toBeGreaterThan(0)
      expect(d.cropBox.height).toBeGreaterThan(0)
      expect(d.cropBox.x + d.cropBox.width).toBeLessThanOrEqual(2400)
      expect(d.cropBox.y + d.cropBox.height).toBeLessThanOrEqual(1600)
      expect(d.publicPath).toContain(d.format)
    }

    const altDrafts = studio.generateMultilingualAltDrafts({
      tenantId: TENANT_A,
      assetId: sourceImg.id,
      locales: ['en', 'de'],
      confirmedFacts: [
        {
          id: '33333333-3333-4333-8333-333333333301',
          subjectType: 'PRODUCT',
          subjectId: 'prod-1',
          attributeKey: 'product_name',
          value: { t: 'text', text: 'IP66 Marine LED Floodlight' },
          status: 'CONFIRMED',
          riskLevel: 'LOW',
          validUntil: null,
        },
      ],
    })
    expect(altDrafts.en?.altText.length).toBeGreaterThan(0)
    expect(altDrafts.en?.confirmed).toBe(false)
    expect(altDrafts.de?.altText.length).toBeGreaterThan(0)
    expect(altDrafts.de?.confirmed).toBe(false)
    studio.confirmAssetAltText(TENANT_A, sourceImg.id, 'en', 'IP66 Marine LED Floodlight front housing view')

    const cutout = studio.createWhiteBgCutoutSpec({
      tenantId: TENANT_A,
      sourceAssetId: sourceImg.id,
      brightnessDeltaPct: 4,
    })
    expect(cutout.backgroundHex).toBe('#ffffff')
    expect(cutout.brightnessDeltaPct).toBe(4)
    expect(cutout.cutoutAsset.tenantId).toBe(TENANT_A)
    expect(cutout.cutoutAsset.origin).toBe('MERCHANT')

    const aiSource = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-ai-cutout-illegal-001',
      width: 1200,
      height: 1200,
      origin: 'AI',
      hasThirdPartyWatermark: false,
    })
    expectSyncDomainAppError(
      () =>
        studio.createWhiteBgCutoutSpec({
          tenantId: TENANT_A,
          sourceAssetId: aiSource.id,
        }),
      ['validation_failed', 'invalid_input', 'forbidden', 'gate_blocked', 'precondition_failed'],
    )
  })

  it('B5-05 composeAiProductScene 强校验前景主体掩码哈希不变性（篡改必抛 AppError），通过时标记 AI 来源与 C2PA/EU AI Act 披露元数据', () => {
    const { catalogFacts, studio } = createStudioHarness()

    const cutoutAsset = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-real-cutout-subject-01',
      width: 1600,
      height: 1600,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })

    expectSyncDomainAppError(
      () =>
        studio.composeAiProductScene({
          tenantId: TENANT_A,
          sourceCutoutAssetId: cutoutAsset.id,
          foregroundCutoutMaskSha256: 'mask-sha256-original-aaaa1111',
          compositedForegroundMaskSha256: 'mask-sha256-tampered-bbbb2222',
          backgroundPrompt: 'Modern European container terminal at dusk',
        }),
      ['validation_failed', 'gate_blocked', 'precondition_failed', 'invalid_input'],
    )

    const validScene = studio.composeAiProductScene({
      tenantId: TENANT_A,
      sourceCutoutAssetId: cutoutAsset.id,
      foregroundCutoutMaskSha256: 'mask-sha256-original-aaaa1111',
      compositedForegroundMaskSha256: 'mask-sha256-original-aaaa1111',
      backgroundPrompt: 'Modern European container terminal at dusk',
    })
    expect(validScene.compositeAsset.origin).toBe('AI')
    expect(validScene.c2paSyntheticTag).toBe(true)
    expect(validScene.euAiActDisclosureRequired).toBe(true)
    expect(validScene.subjectPixelsUnchanged).toBe(true)
  })

  it('B5-08/B5-09 buildVideoTranscodeAndSubtitles 生成 HLS/MP4/Poster 与标准 WEBVTT 多语字幕，deleteAssetSafely 拦截被 PUBLISHED 页面引用的素材删除', async () => {
    const { catalogFacts, studio } = createStudioHarness()

    const videoAsset = catalogFacts.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-factory-tour-video-001',
      width: 1920,
      height: 1080,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })

    const manifest = studio.buildVideoTranscodeAndSubtitles({
      tenantId: TENANT_A,
      assetId: videoAsset.id,
      durationSec: 45,
      transcriptSegments: [
        {
          startSec: 0,
          endSec: 4.5,
          texts: {
            en: 'Automated SMT placement line in cleanroom.',
            'zh-CN': '无尘车间全自动高速贴片产线。',
          },
        },
        {
          startSec: 4.5,
          endSec: 9,
          texts: {
            en: '100% waterproof aging test before packing.',
            'zh-CN': '出厂前 100% 淋雨老化测试。',
          },
        },
      ],
    })

    expect(manifest.assetId).toBe(videoAsset.id)
    expect(manifest.hlsPlaylistPath.endsWith('.m3u8')).toBe(true)
    expect(manifest.mp4Fallback720pPath.endsWith('.mp4')).toBe(true)
    expect(manifest.posterWebpPath.endsWith('.webp')).toBe(true)
    expect(manifest.subtitleTracksVtt.en?.startsWith('WEBVTT')).toBe(true)
    expect(manifest.subtitleTracksVtt.en).toContain('-->')
    expect(manifest.subtitleTracksVtt.en).toContain('Automated SMT placement line in cleanroom.')
    expect(manifest.subtitleTracksVtt['zh-CN']?.startsWith('WEBVTT')).toBe(true)
    expect(manifest.subtitleTracksVtt['zh-CN']).toContain('无尘车间全自动高速贴片产线。')

    studio.bindAssetToPage({
      tenantId: TENANT_A,
      assetId: videoAsset.id,
      pageId: 'page-home-published',
      pageStatus: 'PUBLISHED',
    })
    studio.bindAssetToPage({
      tenantId: TENANT_A,
      assetId: videoAsset.id,
      pageId: 'page-campaign-draft',
      pageStatus: 'DRAFT',
    })

    await expectAsyncDomainAppError(studio.deleteAssetSafely(TENANT_A, HUMAN_OWNER, videoAsset.id), [
      'conflict',
      'precondition_failed',
      'gate_blocked',
      'invalid_state',
      'validation_failed',
    ])

    studio.unbindAssetFromPage({
      tenantId: TENANT_A,
      assetId: videoAsset.id,
      pageId: 'page-home-published',
    })

    const deleted = await studio.deleteAssetSafely(TENANT_A, HUMAN_OWNER, videoAsset.id)
    expect(deleted).toEqual({ deleted: true })
  })
})
