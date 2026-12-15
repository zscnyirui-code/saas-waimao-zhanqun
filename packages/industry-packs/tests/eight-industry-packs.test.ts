// 独立验收测试：B6-EIGHT-INDUSTRY-PACKS
// 验证 packages/industry-packs 补齐 8 个缺失行业包后，与既有灯饰/小家电共 10 个行业包全部可检索、
// 结构完整、符合纯数据驱动引擎校验、覆盖核心外贸认证与声明规则，且不影响既有两包行为。

import { FACT_RISK_LEVELS } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  APPLIANCE_PACK,
  ATTRIBUTE_LAYERS,
  ATTRIBUTE_VALUE_TYPES,
  AUTO_PARTS_PACK,
  BEAUTY_PERSONAL_CARE_PACK,
  BUILDING_MATERIALS_PACK,
  createDefaultIndustryRegistry,
  diffPackVersions,
  ELECTRONICS_PACK,
  evaluateIndustryClaims,
  FURNITURE_PACK,
  GLOBAL_ATTRIBUTES,
  generateOnboardingConfig,
  HIGH_RISK_PRODUCT_FLAGS,
  LIGHTING_PACK,
  MACHINERY_PACK,
  PACKAGING_PACK,
  resolveAttributesForCategory,
  TEXTILES_PACK,
} from '../src/index.ts'
import type { AttributeDef, IndustryPack } from '../src/types.ts'

const EIGHT_NEW_PACKS: readonly IndustryPack[] = [
  MACHINERY_PACK,
  FURNITURE_PACK,
  TEXTILES_PACK,
  AUTO_PARTS_PACK,
  PACKAGING_PACK,
  ELECTRONICS_PACK,
  BUILDING_MATERIALS_PACK,
  BEAUTY_PERSONAL_CARE_PACK,
]

const EXPECTED_EIGHT_CODES = [
  'machinery',
  'furniture',
  'textiles',
  'auto_parts',
  'packaging',
  'electronics',
  'building_materials',
  'beauty_personal_care',
] as const

const EXPECTED_ALL_TEN_CODES = ['lighting', 'appliance', ...EXPECTED_EIGHT_CODES] as const

const GLOBAL_KEY_SET = new Set(GLOBAL_ATTRIBUTES.map((a) => a.key))

function assertValidPackAttributes(pack: IndustryPack): void {
  const keys = new Set<string>()
  const subCodes = new Set(pack.subcategories.map((s) => s.code))

  for (const attr of pack.attributes) {
    expect(attr.key.trim().length, `${pack.code}: attribute key must be non-empty`).toBeGreaterThan(0)
    expect(keys.has(attr.key), `${pack.code}: duplicate attribute key ${attr.key}`).toBe(false)
    expect(GLOBAL_KEY_SET.has(attr.key), `${pack.code}: attribute ${attr.key} must not shadow GLOBAL_ATTRIBUTES`).toBe(false)
    keys.add(attr.key)

    expect(['FAMILY', 'SUBCATEGORY']).toContain(attr.layer)
    expect(ATTRIBUTE_LAYERS).toContain(attr.layer)
    expect(ATTRIBUTE_VALUE_TYPES).toContain(attr.valueType)
    expect(typeof attr.required).toBe('boolean')
    expect(FACT_RISK_LEVELS).toContain(attr.riskLevel)
    expect(attr.labels['zh-CN'].trim().length).toBeGreaterThan(0)
    expect(attr.labels.en.trim().length).toBeGreaterThan(0)
    expect(attr.familyCode).toBe(pack.code)

    if (attr.layer === 'SUBCATEGORY') {
      expect(attr.subcategoryCode, `${pack.code}/${attr.key}: SUBCATEGORY attr needs subcategoryCode`).toBeDefined()
      expect(subCodes.has(attr.subcategoryCode ?? ''), `${pack.code}/${attr.key}: unknown subcategoryCode ${attr.subcategoryCode}`).toBe(true)
    }

    if (attr.valueType === 'enum') {
      expect(attr.enumOptions && attr.enumOptions.length > 0, `${pack.code}/${attr.key}: enum must define options`).toBe(true)
      for (const opt of attr.enumOptions ?? []) {
        expect(opt.code.trim().length).toBeGreaterThan(0)
        expect(opt.labels['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(opt.labels.en.trim().length).toBeGreaterThan(0)
      }
    }
  }
}

describe('B6-EIGHT-INDUSTRY-PACKS: 10 个行业包注册与导出完整性', () => {
  it('默认注册表包含全部 10 个行业包且均可按 code 精确检索', () => {
    const registry = createDefaultIndustryRegistry()
    const listed = registry.list()
    const codes = listed.map((p) => p.code)

    expect(listed).toHaveLength(10)
    expect(new Set(codes).size).toBe(10)

    for (const code of EXPECTED_ALL_TEN_CODES) {
      expect(codes).toContain(code)
      const fetched = registry.get(code)
      expect(fetched, `registry.get(${code}) must return pack`).not.toBeNull()
      expect(fetched?.code).toBe(code)
      expect(fetched?.version).toBe('1.0.0')
    }
  })

  it('8 个新增行业包导出常量与期望 code 一一对应且具备双语名称', () => {
    expect(EIGHT_NEW_PACKS.map((p) => p.code)).toEqual([...EXPECTED_EIGHT_CODES])
    for (const pack of EIGHT_NEW_PACKS) {
      expect(pack.version).toBe('1.0.0')
      expect(pack.labels['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(pack.labels.en.trim().length).toBeGreaterThan(0)
    }
  })

  it('既有 LIGHTING_PACK 与 APPLIANCE_PACK 行为、版本、细分品类与评估集不受影响', () => {
    const registry = createDefaultIndustryRegistry()
    expect(registry.get('lighting')).toBe(LIGHTING_PACK)
    expect(registry.get('appliance')).toBe(APPLIANCE_PACK)
    expect(LIGHTING_PACK.subcategories).toHaveLength(6)
    expect(APPLIANCE_PACK.subcategories).toHaveLength(4)
    expect(LIGHTING_PACK.evalAllocations).toHaveLength(12)
    expect(APPLIANCE_PACK.evalAllocations).toHaveLength(8)

    for (const pack of [LIGHTING_PACK, APPLIANCE_PACK]) {
      for (const sub of pack.subcategories) {
        const cfg = generateOnboardingConfig(registry, pack.code, sub.code)
        expect(cfg.socialDefaultRequiresConfirmation).toBe(false)
      }
    }
  })
})

describe('B6-EIGHT-INDUSTRY-PACKS: 三层属性字典、细分品类与全局风险底线', () => {
  it.each(EIGHT_NEW_PACKS.map((p) => [p.code, p] as const))('%s 行业包具备完整细分品类与三层属性且可经 resolveAttributesForCategory 解析', (_code, pack) => {
    const registry = createDefaultIndustryRegistry()
    expect(pack.subcategories.length).toBeGreaterThanOrEqual(3)
    assertValidPackAttributes(pack)

    const subCodeSet = new Set<string>()
    for (const sub of pack.subcategories) {
      expect(sub.code.trim().length).toBeGreaterThan(0)
      expect(subCodeSet.has(sub.code)).toBe(false)
      subCodeSet.add(sub.code)
      expect(sub.labels['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(sub.labels.en.trim().length).toBeGreaterThan(0)
      for (const flag of sub.highRiskFlags) {
        expect(HIGH_RISK_PRODUCT_FLAGS).toContain(flag)
      }

      const resolved: readonly AttributeDef[] = resolveAttributesForCategory(registry, pack.code, sub.code)
      expect(resolved.some((a) => a.layer === 'GLOBAL')).toBe(true)
      expect(resolved.some((a) => a.layer === 'FAMILY')).toBe(true)
      expect(resolved.some((a) => a.layer === 'SUBCATEGORY' && a.subcategoryCode === sub.code)).toBe(true)
      expect(resolved.some((a) => a.layer === 'SUBCATEGORY' && a.subcategoryCode !== sub.code)).toBe(false)

      // 全局贸易条款与认证风险底线不可被覆盖
      expect(resolved.find((a) => a.key === 'material')?.riskLevel).toBe('MEDIUM')
      expect(resolved.find((a) => a.key === 'moq')?.riskLevel).toBe('MEDIUM')
      expect(resolved.find((a) => a.key === 'lead_time_days')?.riskLevel).toBe('MEDIUM')
      expect(resolved.find((a) => a.key === 'certifications')?.riskLevel).toBe('HIGH')
    }
  })
})

describe('B6-EIGHT-INDUSTRY-PACKS: 认证矩阵、开通向导与 B6-09 未评估品类保护', () => {
  it.each(EIGHT_NEW_PACKS.map((p) => [p.code, p] as const))('%s 覆盖六大外贸目标市场并生成完整开通向导配置', (_code, pack) => {
    const registry = createDefaultIndustryRegistry()
    const markets = new Set(pack.certMatrix.map((c) => c.market))
    for (const requiredMarket of ['EU', 'US', 'UK', 'AU', 'JP', 'ASEAN'] as const) {
      expect(markets.has(requiredMarket), `${pack.code} missing certMatrix market ${requiredMarket}`).toBe(true)
    }

    for (const entry of pack.certMatrix) {
      expect(entry.certifications.length).toBeGreaterThan(0)
      expect(entry.note['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(entry.note.en.trim().length).toBeGreaterThan(0)
    }

    for (const sub of pack.subcategories) {
      const cfg = generateOnboardingConfig(registry, pack.code, sub.code)
      expect(cfg.packCode).toBe(pack.code)
      expect(cfg.packVersion).toBe(pack.version)
      expect(cfg.recommendedCertifications.EU.length).toBeGreaterThan(0)
      expect(cfg.recommendedCertifications.US.length).toBeGreaterThan(0)
      expect(cfg.recommendedCertifications.UK.length).toBeGreaterThan(0)
      expect(cfg.recommendedCertifications.AU.length).toBeGreaterThan(0)
      expect(cfg.recommendedCertifications.JP.length).toBeGreaterThan(0)
      expect(cfg.recommendedCertifications.ASEAN.length).toBeGreaterThan(0)
      expect(cfg.socialDefaultRequiresConfirmation).toBe(!sub.evaluated)
      expect(cfg.inquiryFields.length).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('B6-EIGHT-INDUSTRY-PACKS: 声明合规规则、询价字段、页面预设、术语与社媒支柱', () => {
  it.each(EIGHT_NEW_PACKS.map((p) => [p.code, p] as const))('%s 具备合法声明规则、询价字段、页面预设、术语种子与 6 大内容支柱', (_code, pack) => {
    expect(pack.claimRules.length).toBeGreaterThanOrEqual(3)
    const ruleIds = new Set<string>()
    for (const rule of pack.claimRules) {
      expect(rule.id.trim().length).toBeGreaterThan(0)
      expect(ruleIds.has(rule.id)).toBe(false)
      ruleIds.add(rule.id)
      expect(rule.code.trim().length).toBeGreaterThan(0)
      expect(['BLOCK', 'REQUIRE_HIGH_RISK_FACT']).toContain(rule.action)
      expect(rule.message['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(rule.message.en.trim().length).toBeGreaterThan(0)
      expect(() => new RegExp(rule.pattern, (rule.flags ?? 'i').replace(/g/g, ''))).not.toThrow()
    }

    expect(pack.inquiryFields.length).toBeGreaterThanOrEqual(3)
    const inquiryKeys = new Set<string>()
    for (const field of pack.inquiryFields) {
      expect(field.key.trim().length).toBeGreaterThan(0)
      expect(inquiryKeys.has(field.key)).toBe(false)
      inquiryKeys.add(field.key)
      expect(field.labels['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(field.labels.en.trim().length).toBeGreaterThan(0)
      if (field.fieldType === 'select' || field.fieldType === 'multiselect') {
        expect(field.options && field.options.length > 0, `${pack.code}/${field.key}: select field needs options`).toBe(true)
      }
    }

    expect(['grid-filter', 'spec-table', 'application-scene']).toContain(pack.pagePresets.categoryLayout)
    expect(pack.pagePresets.productSpecGroupOrder.length).toBeGreaterThanOrEqual(3)
    expect(pack.pagePresets.faqSeeds.length).toBeGreaterThanOrEqual(2)
    for (const faq of pack.pagePresets.faqSeeds) {
      expect(faq.question['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(faq.question.en.trim().length).toBeGreaterThan(0)
      expect(faq.answerTemplate['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(faq.answerTemplate.en.trim().length).toBeGreaterThan(0)
    }

    expect(pack.glossarySeeds.length).toBeGreaterThanOrEqual(5)
    const termKeys = new Set<string>()
    for (const term of pack.glossarySeeds) {
      expect(term.termKey.trim().length).toBeGreaterThan(0)
      expect(termKeys.has(term.termKey)).toBe(false)
      termKeys.add(term.termKey)
      expect(term.zhCN.trim().length).toBeGreaterThan(0)
      expect(term.en.trim().length).toBeGreaterThan(0)
    }

    expect(pack.contentPillars).toHaveLength(6)
    for (const pillar of pack.contentPillars) {
      expect(pillar.code.trim().length).toBeGreaterThan(0)
      expect(pillar.labels['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(pillar.labels.en.trim().length).toBeGreaterThan(0)
    }
  })

  it('各行业关键违规声明能被 evaluateIndustryClaims 正确拦截，提供对应证据后放行', () => {
    const registry = createDefaultIndustryRegistry()

    // 1. machinery: 禁止“某机构颁发的 CE 证书”
    const machinerySub = MACHINERY_PACK.subcategories[0]?.code ?? ''
    const machineryCeBlock = evaluateIndustryClaims(registry, 'machinery', machinerySub, 'CE certificate issued by SGS Lab.')
    expect(machineryCeBlock.some((v) => v.action === 'BLOCK')).toBe(true)

    // 2. furniture: BIFMA / 阻燃测试声明需要 test_report
    const furnitureSub = FURNITURE_PACK.subcategories[0]?.code ?? ''
    const furnitureMissing = evaluateIndustryClaims(registry, 'furniture', furnitureSub, 'Tested to BIFMA X5.1 commercial durability standard.')
    expect(furnitureMissing.some((v) => v.action === 'REQUIRE_HIGH_RISK_FACT')).toBe(true)
    const furnitureVerified = evaluateIndustryClaims(registry, 'furniture', furnitureSub, 'Tested to BIFMA X5.1 commercial durability standard.', {
      verifiedEvidences: ['test_report'],
    })
    expect(furnitureVerified).toEqual([])

    // 3. textiles: OEKO-TEX / GOTS / GRS 环保认证声明需要公开名录或范围证书
    const textilesSub = TEXTILES_PACK.subcategories[0]?.code ?? ''
    const textilesMissing = evaluateIndustryClaims(registry, 'textiles', textilesSub, 'Certified OEKO-TEX Standard 100 organic cotton fabric.')
    expect(textilesMissing.length).toBeGreaterThan(0)

    // 4. auto_parts: 禁止冒充原厂 Genuine OEM 配件（无品牌授权证明）
    const autoSub = AUTO_PARTS_PACK.subcategories[0]?.code ?? ''
    const autoMissing = evaluateIndustryClaims(registry, 'auto_parts', autoSub, 'Genuine OEM replacement brake pad for Toyota.')
    expect(autoMissing.length).toBeGreaterThan(0)
    const autoAuthorized = evaluateIndustryClaims(registry, 'auto_parts', autoSub, 'Genuine OEM replacement brake pad for Toyota.', {
      verifiedEvidences: ['brand_supply_authorization'],
    })
    expect(autoAuthorized).toEqual([])

    // 5. packaging: 食品接触包装禁止写 FDA approved
    const packagingSub = PACKAGING_PACK.subcategories[0]?.code ?? ''
    const packagingBlock = evaluateIndustryClaims(registry, 'packaging', packagingSub, 'Our kraft food box is FDA approved.')
    expect(packagingBlock.some((v) => v.action === 'BLOCK')).toBe(true)

    // 6. electronics: 整机禁止使用 UL Recognized
    const electronicsSub = ELECTRONICS_PACK.subcategories[0]?.code ?? ''
    const electronicsBlock = evaluateIndustryClaims(registry, 'electronics', electronicsSub, 'Finished smart power strip is UL Recognized.', {
      productScope: 'whole_product',
    })
    expect(electronicsBlock.some((v) => v.action === 'BLOCK')).toBe(true)

    // 7. building_materials: 防火阻燃等级（Class A1 / EN 13501）声明需要 test_report
    const bmSub = BUILDING_MATERIALS_PACK.subcategories[0]?.code ?? ''
    const bmMissing = evaluateIndustryClaims(registry, 'building_materials', bmSub, 'Fire-rated EN 13501-1 Class A1 aluminum composite panel.')
    expect(bmMissing.some((v) => v.action === 'REQUIRE_HIGH_RISK_FACT')).toBe(true)
    const bmVerified = evaluateIndustryClaims(registry, 'building_materials', bmSub, 'Fire-rated EN 13501-1 Class A1 aluminum composite panel.', {
      verifiedEvidences: ['test_report'],
    })
    expect(bmVerified).toEqual([])

    // 8. beauty_personal_care: 禁止写 FDA approved 或未经核验的医疗治病宣称
    const beautySub = BEAUTY_PERSONAL_CARE_PACK.subcategories[0]?.code ?? ''
    const beautyBlock = evaluateIndustryClaims(registry, 'beauty_personal_care', beautySub, 'FDA approved anti-aging serum that cures eczema.')
    expect(beautyBlock.some((v) => v.action === 'BLOCK')).toBe(true)
  })

  it('diffPackVersions 支持新增行业包的版本对比', () => {
    const upgraded: IndustryPack = {
      ...MACHINERY_PACK,
      version: '1.1.0',
    }
    const diff = diffPackVersions(MACHINERY_PACK, upgraded)
    expect(diff.packCode).toBe('machinery')
    expect(diff.versionOrder).toBe(1)
    expect(diff.addedAttributes).toEqual([])
    expect(diff.removedAttributes).toEqual([])
  })
})
