// 验收测试：B6 行业包（灯饰与小家电全品类、三层属性字典、认证矩阵、声明规则、自定义属性、向导预设、评估集与版本差异）。
// 期望值出处：
//   docs/spec/modules/B6-行业包-灯饰与小家电全品类.md (B6-01 ~ B6-15 及 B6 验收标准)
//   packages/industry-packs/src/types.ts

import { AppError, FACT_RISK_LEVELS } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  APPLIANCE_PACK,
  ATTRIBUTE_LAYERS,
  ATTRIBUTE_VALUE_TYPES,
  createDefaultIndustryRegistry,
  createIndustryPackRegistry,
  diffPackVersions,
  evaluateIndustryClaims,
  GLOBAL_ATTRIBUTES,
  generateOnboardingConfig,
  HIGH_RISK_PRODUCT_FLAGS,
  LIGHTING_PACK,
  normalizeTenantCustomAttribute,
  resolveAttributesForCategory,
  TARGET_MARKETS,
} from '../src/index.ts'
import type { AttributeDef, ClaimRule, IndustryPack, SubcategoryDef, TenantCustomAttributeInput } from '../src/types.ts'

function textOf(attr: Pick<AttributeDef, 'key' | 'labels'>): string {
  return `${attr.key} ${attr.labels['zh-CN']} ${attr.labels.en}`.toLowerCase()
}

function findAttribute(attrs: readonly AttributeDef[], pattern: RegExp): AttributeDef | undefined {
  return attrs.find((a) => pattern.test(textOf(a)))
}

function findSubcategory(pack: IndustryPack, pattern: RegExp): SubcategoryDef | undefined {
  return pack.subcategories.find((s) => pattern.test(`${s.code} ${s.labels['zh-CN']} ${s.labels.en}`))
}

function expectAppError(fn: () => unknown): AppError {
  try {
    fn()
  } catch (err) {
    if (err instanceof AppError) return err
    throw new Error(`Expected AppError, received: ${String(err)}`)
  }
  throw new Error('Expected function to throw AppError, but it succeeded')
}

function assertValidAttributes(attrs: readonly AttributeDef[]): void {
  const keys = new Set<string>()
  for (const attr of attrs) {
    expect(attr.key.trim().length).toBeGreaterThan(0)
    expect(keys.has(attr.key)).toBe(false)
    keys.add(attr.key)
    expect(ATTRIBUTE_LAYERS).toContain(attr.layer)
    expect(ATTRIBUTE_VALUE_TYPES).toContain(attr.valueType)
    expect(typeof attr.required).toBe('boolean')
    expect(FACT_RISK_LEVELS).toContain(attr.riskLevel)
    expect(attr.labels['zh-CN'].trim().length).toBeGreaterThan(0)
    expect(attr.labels.en.trim().length).toBeGreaterThan(0)
  }
}

describe('B6-01 三层属性字典与通用属性', () => {
  it('导出规范定义的四层属性层级、七种值类型、六类高风险标记与目标市场枚举', () => {
    expect(ATTRIBUTE_LAYERS).toEqual(['GLOBAL', 'FAMILY', 'SUBCATEGORY', 'TENANT_CUSTOM'])
    expect(ATTRIBUTE_VALUE_TYPES).toEqual(['text', 'number', 'range', 'enum', 'date', 'boolean', 'list'])
    expect(HIGH_RISK_PRODUCT_FLAGS).toEqual(['lithium_battery', 'wireless_radio', 'food_contact', 'health_sanitizing', 'heating_blade', 'children_use'])
    expect(TARGET_MARKETS).toEqual(['EU', 'US', 'UK', 'AU', 'JP', 'ASEAN', 'GLOBAL'])
  })

  it('GLOBAL_ATTRIBUTES 覆盖全部通用属性且字段元数据完整合法', () => {
    expect(GLOBAL_ATTRIBUTES.length).toBeGreaterThanOrEqual(8)
    assertValidAttributes(GLOBAL_ATTRIBUTES)

    for (const attr of GLOBAL_ATTRIBUTES) {
      expect(attr.layer).toBe('GLOBAL')
    }

    const requiredGlobalConcepts: readonly [string, RegExp][] = [
      ['型号', /型号|model/i],
      ['尺寸', /尺寸|dimension|size/i],
      ['重量', /重量|weight/i],
      ['材质', /材质|材料|material/i],
      ['颜色', /颜色|color|colour/i],
      ['质保', /质保|保修|warranty/i],
      ['认证', /认证|certif/i],
      ['包装', /包装|packag/i],
    ]

    for (const [label, pattern] of requiredGlobalConcepts) {
      const matched = findAttribute(GLOBAL_ATTRIBUTES, pattern)
      expect(matched, `GLOBAL_ATTRIBUTES 缺少通用属性: ${label}`).toBeDefined()
    }
  })

  it('默认注册表包含 GLOBAL_ATTRIBUTES 与灯饰、小家电两个行业包', () => {
    const registry = createDefaultIndustryRegistry()
    expect(registry.globalAttributes().length).toBe(GLOBAL_ATTRIBUTES.length)
    expect(registry.list().map((p) => p.code)).toContain(LIGHTING_PACK.code)
    expect(registry.list().map((p) => p.code)).toContain(APPLIANCE_PACK.code)
    expect(registry.get(LIGHTING_PACK.code)?.version).toBe(LIGHTING_PACK.version)
    expect(registry.get(APPLIANCE_PACK.code)?.version).toBe(APPLIANCE_PACK.version)
  })
})

describe('B6-02 灯饰全品类行业包', () => {
  const lightingSubcategorySpecs: readonly [string, RegExp][] = [
    ['商业照明', /商业照明|commercial/i],
    ['户外与工矿', /户外|工矿|outdoor|industrial/i],
    ['家居装饰', /家居|装饰|decorative|residential|home/i],
    ['灯带与模组', /灯带|模组|strip|module/i],
    ['太阳能', /太阳能|solar/i],
    ['智能照明', /智能|smart/i],
  ]

  const sharedLightingAttributes: readonly [string, RegExp][] = [
    ['功率', /功率|wattage|power/i],
    ['光通量', /光通量|lumen|luminous_flux/i],
    ['光效', /光效|efficacy|lm\/w/i],
    ['色温', /色温|cct|color_temp/i],
    ['显色指数', /显色|cri|ra/i],
    ['光束角', /光束角|beam_angle/i],
    ['输入电压', /输入电压|input_voltage|voltage/i],
    ['功率因数', /功率因数|power_factor|pf/i],
    ['防护等级', /防护等级|ip_rating|ingress/i],
    ['调光方式', /调光|dimm/i],
    ['寿命', /寿命|lifespan|lifetime|l70/i],
    ['工作温度', /工作温度|operating_temp|working_temp/i],
  ]

  it('LIGHTING_PACK 包含全部 6 个细分品类并具备完整属性元数据', () => {
    expect(LIGHTING_PACK.subcategories).toHaveLength(6)
    expect(LIGHTING_PACK.labels['zh-CN'].trim().length).toBeGreaterThan(0)
    expect(LIGHTING_PACK.labels.en.trim().length).toBeGreaterThan(0)
    assertValidAttributes(LIGHTING_PACK.attributes)

    for (const [name, pattern] of lightingSubcategorySpecs) {
      const sub = findSubcategory(LIGHTING_PACK, pattern)
      expect(sub, `LIGHTING_PACK 缺少细分品类: ${name}`).toBeDefined()
      if (sub) {
        expect(sub.labels['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(sub.labels.en.trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('每个灯饰细分品类经 resolveAttributesForCategory 合并三层属性且包含全部共用属性', () => {
    const registry = createDefaultIndustryRegistry()

    for (const sub of LIGHTING_PACK.subcategories) {
      const resolved = resolveAttributesForCategory(registry, LIGHTING_PACK.code, sub.code)
      assertValidAttributes(resolved)
      expect(resolved.some((a) => a.layer === 'GLOBAL')).toBe(true)
      expect(resolved.some((a) => a.layer === 'FAMILY')).toBe(true)
      expect(resolved.some((a) => a.layer === 'SUBCATEGORY' && a.subcategoryCode === sub.code)).toBe(true)

      for (const [name, pattern] of sharedLightingAttributes) {
        expect(findAttribute(resolved, pattern), `${sub.code} 缺少灯饰共用属性: ${name}`).toBeDefined()
      }
    }
  })

  it('户外与工矿、灯带与模组、太阳能、智能照明包含各自细分专属属性', () => {
    const registry = createDefaultIndustryRegistry()

    const outdoor = findSubcategory(LIGHTING_PACK, /户外|工矿|outdoor|industrial/i)
    const strip = findSubcategory(LIGHTING_PACK, /灯带|模组|strip|module/i)
    const solar = findSubcategory(LIGHTING_PACK, /太阳能|solar/i)
    const smart = findSubcategory(LIGHTING_PACK, /智能|smart/i)

    expect(outdoor).toBeDefined()
    expect(strip).toBeDefined()
    expect(solar).toBeDefined()
    expect(smart).toBeDefined()

    if (outdoor) {
      const attrs = resolveAttributesForCategory(registry, LIGHTING_PACK.code, outdoor.code)
      expect(findAttribute(attrs, /防撞|ik_rating|\bik\b|impact/i)).toBeDefined()
    }
    if (strip) {
      const attrs = resolveAttributesForCategory(registry, LIGHTING_PACK.code, strip.code)
      expect(findAttribute(attrs, /灯珠|leds?_per_m|led_density/i)).toBeDefined()
      expect(findAttribute(attrs, /裁剪|cut_length|cutting/i)).toBeDefined()
    }
    if (solar) {
      const attrs = resolveAttributesForCategory(registry, LIGHTING_PACK.code, solar.code)
      expect(findAttribute(attrs, /光伏|solar_panel|pv_power/i)).toBeDefined()
      expect(findAttribute(attrs, /电池|battery/i)).toBeDefined()
      expect(findAttribute(attrs, /续航|runtime|autonomy|backup/i)).toBeDefined()
    }
    if (smart) {
      const attrs = resolveAttributesForCategory(registry, LIGHTING_PACK.code, smart.code)
      expect(findAttribute(attrs, /通信协议|协议|protocol/i)).toBeDefined()
    }
  })
})

describe('B6-03 小家电全品类行业包', () => {
  const applianceSubcategorySpecs: readonly [string, RegExp][] = [
    ['厨房', /厨房|kitchen/i],
    ['个人护理', /个护|个人护理|personal/i],
    ['环境电器', /环境|environment|air/i],
    ['清洁电器', /清洁|cleaning|vacuum/i],
  ]

  const sharedApplianceAttributes: readonly [string, RegExp][] = [
    ['额定电压与频率', /额定电压|电压.*频率|rated_voltage|voltage_freq/i],
    ['额定功率', /额定功率|rated_power|power/i],
    ['插头类型', /插头|plug/i],
    ['线长', /线长|cord_length|cable_length/i],
    ['噪音', /噪音|noise/i],
    ['安全保护', /安全保护|safety_protect|protection/i],
    ['能效等级', /能效|energy_efficiency|energy_rating/i],
  ]

  it('APPLIANCE_PACK 包含全部 4 个细分品类并具备完整属性元数据', () => {
    expect(APPLIANCE_PACK.subcategories).toHaveLength(4)
    expect(APPLIANCE_PACK.labels['zh-CN'].trim().length).toBeGreaterThan(0)
    expect(APPLIANCE_PACK.labels.en.trim().length).toBeGreaterThan(0)
    assertValidAttributes(APPLIANCE_PACK.attributes)

    for (const [name, pattern] of applianceSubcategorySpecs) {
      const sub = findSubcategory(APPLIANCE_PACK, pattern)
      expect(sub, `APPLIANCE_PACK 缺少细分品类: ${name}`).toBeDefined()
    }
  })

  it('每个小家电细分品类经 resolveAttributesForCategory 合并三层属性且包含全部共用属性', () => {
    const registry = createDefaultIndustryRegistry()

    for (const sub of APPLIANCE_PACK.subcategories) {
      const resolved = resolveAttributesForCategory(registry, APPLIANCE_PACK.code, sub.code)
      assertValidAttributes(resolved)
      expect(resolved.some((a) => a.layer === 'GLOBAL')).toBe(true)
      expect(resolved.some((a) => a.layer === 'FAMILY')).toBe(true)
      expect(resolved.some((a) => a.layer === 'SUBCATEGORY' && a.subcategoryCode === sub.code)).toBe(true)

      for (const [name, pattern] of sharedApplianceAttributes) {
        expect(findAttribute(resolved, pattern), `${sub.code} 缺少小家电共用属性: ${name}`).toBeDefined()
      }
    }
  })

  it('厨房、个人护理、环境电器、清洁电器包含各自细分专属属性', () => {
    const registry = createDefaultIndustryRegistry()

    const kitchen = findSubcategory(APPLIANCE_PACK, /厨房|kitchen/i)
    const personal = findSubcategory(APPLIANCE_PACK, /个护|个人护理|personal/i)
    const env = findSubcategory(APPLIANCE_PACK, /环境|environment|air/i)
    const cleaning = findSubcategory(APPLIANCE_PACK, /清洁|cleaning|vacuum/i)

    if (kitchen) {
      const attrs = resolveAttributesForCategory(registry, APPLIANCE_PACK.code, kitchen.code)
      expect(findAttribute(attrs, /容量|capacity/i)).toBeDefined()
      expect(findAttribute(attrs, /食品接触|接触食品|food_contact/i)).toBeDefined()
    }
    if (personal) {
      const attrs = resolveAttributesForCategory(registry, APPLIANCE_PACK.code, personal.code)
      expect(findAttribute(attrs, /防水|waterproof|ipx/i)).toBeDefined()
    }
    if (env) {
      const attrs = resolveAttributesForCategory(registry, APPLIANCE_PACK.code, env.code)
      expect(findAttribute(attrs, /适用面积|coverage|area/i)).toBeDefined()
      expect(findAttribute(attrs, /风量|airflow|cadr/i)).toBeDefined()
    }
    if (cleaning) {
      const attrs = resolveAttributesForCategory(registry, APPLIANCE_PACK.code, cleaning.code)
      expect(findAttribute(attrs, /吸力|suction/i)).toBeDefined()
      expect(findAttribute(attrs, /尘盒|dust_bin|dust_cup|dust_capacity/i)).toBeDefined()
    }
  })
})

describe('B6-04 认证矩阵（市场 × 品类）', () => {
  it('灯饰与小家电在 EU/US/UK/AU/JP 五大核心市场均有常见认证与双语提示', () => {
    const registry = createDefaultIndustryRegistry()

    for (const pack of [LIGHTING_PACK, APPLIANCE_PACK]) {
      const markets = new Set(pack.certMatrix.map((c) => c.market))
      expect(markets.has('EU')).toBe(true)
      expect(markets.has('US')).toBe(true)
      expect(markets.has('UK')).toBe(true)
      expect(markets.has('AU')).toBe(true)
      expect(markets.has('JP')).toBe(true)

      for (const entry of pack.certMatrix) {
        expect(entry.certifications.length).toBeGreaterThan(0)
        expect(entry.note['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(entry.note.en.trim().length).toBeGreaterThan(0)
      }

      const firstSub = pack.subcategories[0]
      expect(firstSub).toBeDefined()
      if (firstSub) {
        const config = generateOnboardingConfig(registry, pack.code, firstSub.code)
        const euCerts = config.recommendedCertifications.EU.join(' ')
        const usCerts = config.recommendedCertifications.US.join(' ')
        const ukCerts = config.recommendedCertifications.UK.join(' ')
        const auCerts = config.recommendedCertifications.AU.join(' ')
        const jpCerts = config.recommendedCertifications.JP.join(' ')

        expect(euCerts).toMatch(/CE/)
        expect(euCerts).toMatch(/RoHS/)
        expect(usCerts).toMatch(/UL|ETL/)
        expect(usCerts).toMatch(/FCC/)
        expect(ukCerts).toMatch(/UKCA/)
        expect(auCerts).toMatch(/RCM/)
        expect(jpCerts).toMatch(/PSE/)
      }
    }
  })
})

describe('B6-05 & B6-06 声明措辞规则与高风险品类', () => {
  it('区分整机 UL Listed 与部件 UL Recognized，混用时拦截、匹配时放行', () => {
    const registry = createDefaultIndustryRegistry()
    const subCode = LIGHTING_PACK.subcategories[0]?.code ?? ''
    expect(subCode).not.toBe('')

    const wholeWithRecognized = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, 'Our LED panel light is UL Recognized for US market.', {
      productScope: 'whole_product',
    })
    expect(wholeWithRecognized.length).toBeGreaterThan(0)
    expect(wholeWithRecognized.some((v) => /UL\s*Recognized/i.test(v.matchedText))).toBe(true)
    for (const v of wholeWithRecognized) {
      expect(v.ruleId.trim().length).toBeGreaterThan(0)
      expect(v.code.trim().length).toBeGreaterThan(0)
      expect(v.message['zh-CN'].trim().length).toBeGreaterThan(0)
      expect(v.message.en.trim().length).toBeGreaterThan(0)
    }

    const componentWithRecognized = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, 'Internal LED driver component is UL Recognized.', {
      productScope: 'component',
    })
    expect(componentWithRecognized.some((v) => /UL\s*Recognized/i.test(v.matchedText))).toBe(false)

    const componentWithListed = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, 'This power driver component is UL Listed.', {
      productScope: 'component',
    })
    expect(componentWithListed.length).toBeGreaterThan(0)
    expect(componentWithListed.some((v) => /UL\s*Listed/i.test(v.matchedText))).toBe(true)

    const wholeWithListed = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, 'Finished luminaire is UL Listed.', {
      productScope: 'whole_product',
    })
    expect(wholeWithListed.some((v) => /UL\s*Listed/i.test(v.matchedText))).toBe(false)
  })

  it('禁止写成“由某机构颁发的 CE 证书 / CE certificate issued by ...”并判定为 BLOCK', () => {
    const registry = createDefaultIndustryRegistry()
    const subCode = LIGHTING_PACK.subcategories[0]?.code ?? ''

    const zhViolations = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, '本产品持有由 SGS 颁发的 CE 证书。')
    expect(zhViolations.length).toBeGreaterThan(0)
    expect(zhViolations.some((v) => v.action === 'BLOCK')).toBe(true)

    const enViolations = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, 'With CE certificate issued by TUV Lab.')
    expect(enViolations.length).toBeGreaterThan(0)
    expect(enViolations.some((v) => v.action === 'BLOCK')).toBe(true)
  })

  it('禁止小家电写 FDA approved 并判定为 BLOCK', () => {
    const registry = createDefaultIndustryRegistry()
    const kitchen = findSubcategory(APPLIANCE_PACK, /厨房|kitchen/i)
    expect(kitchen).toBeDefined()
    if (!kitchen) return

    const violations = evaluateIndustryClaims(registry, APPLIANCE_PACK.code, kitchen.code, 'Food grade air fryer basket, FDA approved.')
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.some((v) => v.action === 'BLOCK' && /FDA\s*approved/i.test(v.matchedText))).toBe(true)
  })

  it('Energy Star / DLC 声明须具备 public_directory_listing 证据', () => {
    const registry = createDefaultIndustryRegistry()
    const commercial = findSubcategory(LIGHTING_PACK, /商业照明|commercial/i)
    expect(commercial).toBeDefined()
    if (!commercial) return

    const energyStarMissing = evaluateIndustryClaims(registry, LIGHTING_PACK.code, commercial.code, 'Certified Energy Star high bay luminaire.')
    expect(energyStarMissing.some((v) => /Energy\s*Star/i.test(v.matchedText))).toBe(true)

    const dlcMissing = evaluateIndustryClaims(registry, LIGHTING_PACK.code, commercial.code, 'Listed on DLC Premium 5.1.')
    expect(dlcMissing.some((v) => /DLC/i.test(v.matchedText))).toBe(true)

    const cleanResult = evaluateIndustryClaims(registry, LIGHTING_PACK.code, commercial.code, 'Certified Energy Star and DLC Premium luminaire.', {
      verifiedEvidences: ['public_directory_listing'],
    })
    expect(cleanResult.some((v) => /Energy\s*Star|DLC/i.test(v.matchedText))).toBe(false)
  })

  it('品牌光源或驱动（Cree / Osram / MeanWell）须具备 brand_supply_authorization 证据', () => {
    const registry = createDefaultIndustryRegistry()
    const subCode = LIGHTING_PACK.subcategories[0]?.code ?? ''

    for (const phrase of ['Equipped with Cree LED chips', 'Powered by Osram LEDs', 'Built-in MeanWell driver']) {
      const missing = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, phrase)
      expect(missing.length, `${phrase} 未提供授权证明应报错`).toBeGreaterThan(0)

      const authClean = evaluateIndustryClaims(registry, LIGHTING_PACK.code, subCode, phrase, {
        verifiedEvidences: ['brand_supply_authorization'],
      })
      expect(authClean.length, `${phrase} 提供授权证明后应放行`).toBe(0)
    }
  })

  it('除菌/净化/医疗健康功效声明未提供 test_report 时拦截，且六类高风险标记齐全', () => {
    const registry = createDefaultIndustryRegistry()
    const env = findSubcategory(APPLIANCE_PACK, /环境|environment|air/i)
    expect(env).toBeDefined()
    if (!env) return

    const missingSterilization = evaluateIndustryClaims(registry, APPLIANCE_PACK.code, env.code, 'Provides 99.9% sterilization against bacteria.')
    expect(missingSterilization.length).toBeGreaterThan(0)

    const missingPurification = evaluateIndustryClaims(registry, APPLIANCE_PACK.code, env.code, 'Medical grade air purification removes viruses.')
    expect(missingPurification.length).toBeGreaterThan(0)

    const reportClean = evaluateIndustryClaims(registry, APPLIANCE_PACK.code, env.code, 'Tested 99.9% sterilization and air purification.', {
      verifiedEvidences: ['test_report'],
    })
    expect(reportClean).toEqual([])

    const allFlagsPresent = new Set<string>()
    for (const sub of [...LIGHTING_PACK.subcategories, ...APPLIANCE_PACK.subcategories]) {
      for (const flag of sub.highRiskFlags) {
        expect(HIGH_RISK_PRODUCT_FLAGS).toContain(flag)
        allFlagsPresent.add(flag)
      }
    }
    expect(allFlagsPresent.has('lithium_battery')).toBe(true)
    expect(allFlagsPresent.has('wireless_radio')).toBe(true)
    expect(allFlagsPresent.has('food_contact')).toBe(true)
    expect(allFlagsPresent.has('health_sanitizing')).toBe(true)
    expect(allFlagsPresent.has('heating_blade')).toBe(true)
    expect(allFlagsPresent.has('children_use')).toBe(true)
  })
})

describe('B6-07 租户自定义属性防绕过规范化', () => {
  it('normalizeTenantCustomAttribute 强制将 LOW 提升为 MEDIUM，未指定默认 MEDIUM，保留 HIGH', () => {
    const fromLow = normalizeTenantCustomAttribute({
      key: 'custom_beam_shape',
      nameZh: '光斑形状',
      nameEn: 'Beam Shape',
      valueType: 'text',
      unit: 'deg',
      riskLevel: 'LOW',
    })
    expect(fromLow.layer).toBe('TENANT_CUSTOM')
    expect(fromLow.riskLevel).toBe('MEDIUM')
    expect(fromLow.required).toBe(false)
    expect(fromLow.unit).toBe('deg')
    expect(fromLow.labels).toEqual({ 'zh-CN': '光斑形状', en: 'Beam Shape' })

    const fromDefault = normalizeTenantCustomAttribute({
      key: 'custom_finish',
      nameZh: '表面工艺',
      nameEn: 'Surface Finish',
      valueType: 'enum',
    })
    expect(fromDefault.layer).toBe('TENANT_CUSTOM')
    expect(fromDefault.riskLevel).toBe('MEDIUM')

    const fromHigh = normalizeTenantCustomAttribute({
      key: 'custom_uv_leakage',
      nameZh: '紫外泄漏量',
      nameEn: 'UV Leakage',
      valueType: 'number',
      unit: 'uW/cm2',
      required: true,
      riskLevel: 'HIGH',
    })
    expect(fromHigh.layer).toBe('TENANT_CUSTOM')
    expect(fromHigh.riskLevel).toBe('HIGH')
    expect(fromHigh.required).toBe(true)
  })

  it('resolveAttributesForCategory 合并租户自定义属性并保持防绕过风险等级', () => {
    const registry = createDefaultIndustryRegistry()
    const subCode = LIGHTING_PACK.subcategories[0]?.code ?? ''
    const customInputs: TenantCustomAttributeInput[] = [
      {
        key: 'tenant_glare_ugr',
        nameZh: '防眩等级 UGR',
        nameEn: 'UGR Glare Rating',
        valueType: 'number',
        riskLevel: 'LOW',
      },
    ]

    const resolved = resolveAttributesForCategory(registry, LIGHTING_PACK.code, subCode, customInputs)
    assertValidAttributes(resolved)
    const glare = resolved.find((a) => a.key === 'tenant_glare_ugr')
    expect(glare).toBeDefined()
    expect(glare?.layer).toBe('TENANT_CUSTOM')
    expect(glare?.riskLevel).toBe('MEDIUM')
  })

  it('查询不存在的行业包或细分品类抛出 AppError', () => {
    const registry = createDefaultIndustryRegistry()
    const err1 = expectAppError(() => resolveAttributesForCategory(registry, 'unknown_pack', 'sub'))
    expect(['not_found', 'invalid_input']).toContain(err1.code)

    const err2 = expectAppError(() => resolveAttributesForCategory(registry, LIGHTING_PACK.code, 'nonexistent_sub'))
    expect(['not_found', 'invalid_input']).toContain(err2.code)
  })
})

describe('B6-09 未经评估的细分品类与开通向导配置', () => {
  it('evaluated === false 时 socialDefaultRequiresConfirmation === true；evaluated === true 时为 false', () => {
    const evaluatedSub: SubcategoryDef = {
      code: 'evaluated_sub',
      labels: { 'zh-CN': '已评估品类', en: 'Evaluated Subcategory' },
      evaluated: true,
      highRiskFlags: ['wireless_radio'],
    }
    const unevaluatedSub: SubcategoryDef = {
      code: 'unevaluated_sub',
      labels: { 'zh-CN': '未评估品类', en: 'Unevaluated Subcategory' },
      evaluated: false,
      highRiskFlags: ['lithium_battery'],
    }

    const samplePack: IndustryPack = {
      code: 'eval_check_pack',
      version: '1.0.0',
      labels: { 'zh-CN': '测试行业', en: 'Test Industry' },
      subcategories: [evaluatedSub, unevaluatedSub],
      attributes: [],
      certMatrix: LIGHTING_PACK.certMatrix,
      claimRules: [],
      inquiryFields: LIGHTING_PACK.inquiryFields,
      pagePresets: LIGHTING_PACK.pagePresets,
      glossarySeeds: LIGHTING_PACK.glossarySeeds,
      contentPillars: LIGHTING_PACK.contentPillars,
    }

    const registry = createIndustryPackRegistry([samplePack])

    const evalCfg = generateOnboardingConfig(registry, 'eval_check_pack', 'evaluated_sub')
    expect(evalCfg.socialDefaultRequiresConfirmation).toBe(false)
    expect(evalCfg.effectiveHighRiskFlags).toContain('wireless_radio')
    expect(evalCfg.attributes.length).toBeGreaterThanOrEqual(GLOBAL_ATTRIBUTES.length)

    const unevalCfg = generateOnboardingConfig(registry, 'eval_check_pack', 'unevaluated_sub')
    expect(unevalCfg.socialDefaultRequiresConfirmation).toBe(true)
    expect(unevalCfg.effectiveHighRiskFlags).toContain('lithium_battery')
    expect(unevalCfg.attributes.length).toBeGreaterThanOrEqual(GLOBAL_ATTRIBUTES.length)
  })
})

describe('B6-10 ~ B6-14 页面预设、询价字段、术语、社媒支柱与评估集', () => {
  it('B6-10 & B6-12 & B6-13：两个行业包均具备页面预设、中英术语种子与 6 大社媒内容支柱', () => {
    for (const pack of [LIGHTING_PACK, APPLIANCE_PACK]) {
      expect(['grid-filter', 'spec-table', 'application-scene']).toContain(pack.pagePresets.categoryLayout)
      expect(pack.pagePresets.productSpecGroupOrder.length).toBeGreaterThan(0)
      expect(pack.pagePresets.faqSeeds.length).toBeGreaterThan(0)
      for (const faq of pack.pagePresets.faqSeeds) {
        expect(faq.question['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(faq.question.en.trim().length).toBeGreaterThan(0)
        expect(faq.answerTemplate['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(faq.answerTemplate.en.trim().length).toBeGreaterThan(0)
      }

      expect(pack.glossarySeeds.length).toBeGreaterThan(0)
      for (const term of pack.glossarySeeds) {
        expect(term.termKey.trim().length).toBeGreaterThan(0)
        expect(term.zhCN.trim().length).toBeGreaterThan(0)
        expect(term.en.trim().length).toBeGreaterThan(0)
      }

      expect(pack.contentPillars).toHaveLength(6)
      const pillarText = pack.contentPillars.map((p) => `${p.code} ${p.labels['zh-CN']} ${p.labels.en}`).join(' | ')
      expect(pillarText).toMatch(/亮点|highlight|feature/i)
      expect(pillarText).toMatch(/案例|case|project|application/i)
      expect(pillarText).toMatch(/工厂|factory|manufacturing/i)
      expect(pillarText).toMatch(/认证|certif/i)
      expect(pillarText).toMatch(/安装|使用|install|usage|tip/i)
      expect(pillarText).toMatch(/展会|exhibition|trade/i)
    }
  })

  it('B6-11：询价表单专属字段符合灯饰与小家电业务需求', () => {
    const lightingFieldText = LIGHTING_PACK.inquiryFields.map((f) => `${f.key} ${f.labels['zh-CN']} ${f.labels.en}`).join(' | ')
    expect(lightingFieldText).toMatch(/色温|cct|color_temp/i)
    expect(lightingFieldText).toMatch(/调光|dimm/i)
    expect(lightingFieldText).toMatch(/项目类型|project_type|application/i)

    const applianceFieldText = APPLIANCE_PACK.inquiryFields.map((f) => `${f.key} ${f.labels['zh-CN']} ${f.labels.en}`).join(' | ')
    expect(applianceFieldText).toMatch(/电压|插头|voltage|plug/i)
    expect(applianceFieldText).toMatch(/贴牌|定制|oem|odm|custom/i)
  })

  it('B6-14 & B6-09：评估集严格为 14 dev + 6 holdout，且每个已评估细分品类至少覆盖 1 家', () => {
    const lightingEvals = LIGHTING_PACK.evalAllocations ?? []
    const applianceEvals = APPLIANCE_PACK.evalAllocations ?? []
    const allEvals = [...lightingEvals, ...applianceEvals]

    expect(allEvals).toHaveLength(20)
    expect(new Set(allEvals.map((e) => e.caseId)).size).toBe(20)
    expect(allEvals.filter((e) => e.split === 'dev')).toHaveLength(14)
    expect(allEvals.filter((e) => e.split === 'holdout')).toHaveLength(6)

    for (const item of allEvals) {
      expect(['MY', 'SG', 'VN']).toContain(item.country)
      expect(['zh-CN', 'en']).toContain(item.sourceLanguage)
      expect(['clean', 'messy', 'sparse']).toContain(item.qualityTier)
    }

    const registry = createDefaultIndustryRegistry()
    for (const [pack, evals] of [
      [LIGHTING_PACK, lightingEvals],
      [APPLIANCE_PACK, applianceEvals],
    ] as const) {
      const coveredSubs = new Set(evals.map((e) => e.subcategoryCode))
      for (const sub of pack.subcategories) {
        const onboarding = generateOnboardingConfig(registry, pack.code, sub.code)
        if (sub.evaluated) {
          expect(coveredSubs.has(sub.code), `${pack.code}/${sub.code} 标为 evaluated=true，评估集必须至少覆盖 1 家`).toBe(true)
          expect(onboarding.socialDefaultRequiresConfirmation).toBe(false)
        } else {
          expect(coveredSubs.has(sub.code), `${pack.code}/${sub.code} 标为 evaluated=false，不应在评估集中`).toBe(false)
          expect(onboarding.socialDefaultRequiresConfirmation).toBe(true)
        }
      }
    }
  })
})

describe('B6-15 版本锁定与升级差异（diffPackVersions）', () => {
  it('准确计算 v1.0.0 到 v1.1.0 的属性增删、风险等级变更、新增细分品类与声明规则差异', () => {
    const baseSub: SubcategoryDef = {
      code: 'office_chair',
      labels: { 'zh-CN': '办公椅', en: 'Office Chair' },
      evaluated: true,
      highRiskFlags: [],
    }
    const addedSub: SubcategoryDef = {
      code: 'standing_desk',
      labels: { 'zh-CN': '升降桌', en: 'Standing Desk' },
      evaluated: false,
      highRiskFlags: ['children_use'],
    }
    const keptAttr: AttributeDef = {
      key: 'seat_height',
      layer: 'FAMILY',
      valueType: 'range',
      unit: 'mm',
      required: true,
      riskLevel: 'LOW',
      labels: { 'zh-CN': '座高', en: 'Seat Height' },
    }
    const removedAttr: AttributeDef = {
      key: 'legacy_packaging_note',
      layer: 'FAMILY',
      valueType: 'text',
      required: false,
      riskLevel: 'LOW',
      labels: { 'zh-CN': '旧版包装备注', en: 'Legacy Packaging Note' },
    }
    const addedAttr: AttributeDef = {
      key: 'max_load_kg',
      layer: 'FAMILY',
      valueType: 'number',
      unit: 'kg',
      required: true,
      riskLevel: 'HIGH',
      labels: { 'zh-CN': '最大承重', en: 'Max Load' },
    }
    const ruleKept: ClaimRule = {
      id: 'rule-keep',
      code: 'KEEP_RULE',
      pattern: 'keep_me',
      action: 'BLOCK',
      message: { 'zh-CN': '保留规则', en: 'Kept rule' },
    }
    const ruleRemoved: ClaimRule = {
      id: 'rule-old',
      code: 'OLD_RULE',
      pattern: 'old_claim',
      action: 'BLOCK',
      message: { 'zh-CN': '旧规则', en: 'Old rule' },
    }
    const ruleAdded: ClaimRule = {
      id: 'rule-new',
      code: 'NEW_RULE',
      pattern: 'new_claim',
      action: 'REQUIRE_HIGH_RISK_FACT',
      requiredEvidenceKind: 'test_report',
      message: { 'zh-CN': '新规则', en: 'New rule' },
    }

    const v100: IndustryPack = {
      code: 'version_test',
      version: '1.0.0',
      labels: { 'zh-CN': '版本测试', en: 'Version Test' },
      subcategories: [baseSub],
      attributes: [keptAttr, removedAttr],
      certMatrix: [],
      claimRules: [ruleKept, ruleRemoved],
      inquiryFields: [],
      pagePresets: LIGHTING_PACK.pagePresets,
      glossarySeeds: [],
      contentPillars: LIGHTING_PACK.contentPillars,
    }

    const v110: IndustryPack = {
      ...v100,
      version: '1.1.0',
      subcategories: [baseSub, addedSub],
      attributes: [{ ...keptAttr, riskLevel: 'HIGH' }, addedAttr],
      claimRules: [ruleKept, ruleAdded],
    }

    const forward = diffPackVersions(v100, v110)
    expect(forward.packCode).toBe('version_test')
    expect(forward.fromVersion).toBe('1.0.0')
    expect(forward.toVersion).toBe('1.1.0')
    expect(forward.versionOrder).toBe(1)
    expect(forward.addedAttributes).toEqual(['max_load_kg'])
    expect(forward.removedAttributes).toEqual(['legacy_packaging_note'])
    expect(forward.riskChangedAttributes).toEqual([{ key: 'seat_height', from: 'LOW', to: 'HIGH' }])
    expect(forward.addedSubcategories).toEqual(['standing_desk'])
    expect(forward.addedClaimRules).toContain('rule-new')
    expect(forward.removedClaimRules).toContain('rule-old')

    const same = diffPackVersions(v100, v100)
    expect(same.versionOrder).toBe(0)
    expect(same.addedAttributes).toEqual([])
    expect(same.removedAttributes).toEqual([])
    expect(same.riskChangedAttributes).toEqual([])
    expect(same.addedSubcategories).toEqual([])

    const backward = diffPackVersions(v110, v100)
    expect(backward.versionOrder).toBe(-1)

    const registry = createIndustryPackRegistry([v100, v110])
    expect(registry.get('version_test', '1.0.0')?.version).toBe('1.0.0')
    expect(registry.get('version_test', '1.1.0')?.version).toBe('1.1.0')

    const mismatchErr = expectAppError(() => diffPackVersions(v100, { ...v110, code: 'other_pack' }))
    expect(['invalid_input', 'validation_failed']).toContain(mismatchErr.code)
  })
})

describe('B6 核心验收标准：纯数据注册第三个行业完整跑通全链路', () => {
  it('不改代码只加数据，注册 furniture 办公家具行业包后跑通属性解析、声明扫描与开通向导', () => {
    const furniturePack: IndustryPack = {
      code: 'furniture',
      version: '1.0.0',
      labels: { 'zh-CN': '办公家具', en: 'Office Furniture' },
      subcategories: [
        {
          code: 'ergonomic_chair',
          labels: { 'zh-CN': '人体工学椅', en: 'Ergonomic Chair' },
          evaluated: true,
          highRiskFlags: [],
        },
        {
          code: 'kids_study_desk',
          labels: { 'zh-CN': '儿童学习桌', en: 'Kids Study Desk' },
          evaluated: false,
          highRiskFlags: ['children_use'],
        },
      ],
      attributes: [
        {
          key: 'frame_material',
          layer: 'FAMILY',
          familyCode: 'furniture',
          valueType: 'enum',
          required: true,
          riskLevel: 'LOW',
          labels: { 'zh-CN': '框架材质', en: 'Frame Material' },
        },
        {
          key: 'lumbar_support_type',
          layer: 'SUBCATEGORY',
          familyCode: 'furniture',
          subcategoryCode: 'ergonomic_chair',
          valueType: 'text',
          required: true,
          riskLevel: 'LOW',
          labels: { 'zh-CN': '腰靠类型', en: 'Lumbar Support Type' },
        },
        {
          key: 'height_adjustment_range',
          layer: 'SUBCATEGORY',
          familyCode: 'furniture',
          subcategoryCode: 'kids_study_desk',
          valueType: 'range',
          unit: 'cm',
          required: true,
          riskLevel: 'MEDIUM',
          labels: { 'zh-CN': '升降高度范围', en: 'Height Adjustment Range' },
        },
      ],
      certMatrix: [
        {
          market: 'US',
          certifications: ['BIFMA X5.1', 'GREENGUARD'],
          note: { 'zh-CN': '北美商用办公家具常见认证', en: 'Common certifications for North American office furniture' },
        },
        {
          market: 'EU',
          certifications: ['EN 1335', 'REACH'],
          note: { 'zh-CN': '欧盟办公椅标准与化学品规范', en: 'EU office chair standard and chemical compliance' },
        },
      ],
      claimRules: [
        {
          id: 'furniture-bifma-test',
          code: 'BIFMA_REQUIRES_TEST_REPORT',
          pattern: 'BIFMA\\s+(?:certified|X5\\.1)',
          flags: 'i',
          requiredEvidenceKind: 'test_report',
          action: 'REQUIRE_HIGH_RISK_FACT',
          message: { 'zh-CN': '声称符合 BIFMA 标准需上传检测报告', en: 'BIFMA claims require a verified test report' },
        },
      ],
      inquiryFields: [
        {
          key: 'moq_container',
          fieldType: 'select',
          required: true,
          labels: { 'zh-CN': '目标订购柜型', en: 'Container Load' },
        },
      ],
      pagePresets: {
        categoryLayout: 'application-scene',
        productSpecGroupOrder: ['ergonomics', 'materials', 'dimensions'],
        faqSeeds: [
          {
            question: { 'zh-CN': '是否支持平板包装以降低海运体积？', en: 'Do you support flat-pack shipping?' },
            answerTemplate: { 'zh-CN': '支持 CKD/SKD 包装，详情参考规格表。', en: 'Yes, CKD/SKD packaging is available.' },
          },
        ],
      },
      glossarySeeds: [{ termKey: 'bifma', zhCN: 'BIFMA 办公家具标准', en: 'BIFMA Standard' }],
      contentPillars: LIGHTING_PACK.contentPillars,
    }

    const registry = createDefaultIndustryRegistry()
    registry.register(furniturePack)

    const resolvedAttrs = resolveAttributesForCategory(registry, 'furniture', 'ergonomic_chair', [
      { key: 'custom_mesh_brand', nameZh: '网布品牌', nameEn: 'Mesh Brand', valueType: 'text', riskLevel: 'LOW' },
    ])
    expect(resolvedAttrs.length).toBeGreaterThanOrEqual(GLOBAL_ATTRIBUTES.length + 3)
    expect(resolvedAttrs.some((a) => a.layer === 'GLOBAL')).toBe(true)
    expect(resolvedAttrs.some((a) => a.key === 'frame_material')).toBe(true)
    expect(resolvedAttrs.some((a) => a.key === 'lumbar_support_type')).toBe(true)
    expect(resolvedAttrs.find((a) => a.key === 'custom_mesh_brand')?.riskLevel).toBe('MEDIUM')
    expect(resolvedAttrs.some((a) => a.key === 'height_adjustment_range')).toBe(false)

    const blocked = evaluateIndustryClaims(registry, 'furniture', 'ergonomic_chair', 'Passed BIFMA X5.1 durability test.')
    expect(blocked).toHaveLength(1)
    expect(blocked[0]?.ruleId).toBe('furniture-bifma-test')
    expect(blocked[0]?.action).toBe('REQUIRE_HIGH_RISK_FACT')

    const allowed = evaluateIndustryClaims(registry, 'furniture', 'ergonomic_chair', 'Passed BIFMA X5.1 durability test.', {
      verifiedEvidences: ['test_report'],
    })
    expect(allowed).toEqual([])

    const chairOnboarding = generateOnboardingConfig(registry, 'furniture', 'ergonomic_chair')
    expect(chairOnboarding.packCode).toBe('furniture')
    expect(chairOnboarding.socialDefaultRequiresConfirmation).toBe(false)
    expect(chairOnboarding.recommendedCertifications.US).toContain('BIFMA X5.1')
    expect(chairOnboarding.recommendedCertifications.EU).toContain('EN 1335')

    const kidsDeskOnboarding = generateOnboardingConfig(registry, 'furniture', 'kids_study_desk')
    expect(kidsDeskOnboarding.socialDefaultRequiresConfirmation).toBe(true)
    expect(kidsDeskOnboarding.effectiveHighRiskFlags).toContain('children_use')
  })
})
