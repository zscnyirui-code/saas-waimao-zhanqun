// B4-MARKET-CERT-HINTS-READ 锁定验收测试：
// 覆盖 B4-11 产品目标市场认证提示只读查询：
// 1. 只读返回行业包 certMatrix 内置常见认证参考提示，支持按目标市场与细分品类过滤；
// 2. 始终标记为“行业常见参考提示 / 未核实认证状态”，绝不声称商户或产品已取得任何认证；
// 3. 未知行业包 / 非法输入返回明确错误码，无匹配目标市场时确定性返回空列表；
// 4. 返回对象深冻结/只读，尝试修改抛出 TypeError 且绝不污染源行业包定义；
// 5. 全部预置行业包（灯饰、小家电及 8 个扩展外贸行业）均具备中英文提示与免责声明。

import { describe, expect, it } from 'vitest'
import {
  createDefaultIndustryRegistry,
  DEFAULT_INDUSTRY_PACKS,
  LIGHTING_PACK,
  MARKET_CERT_HINTS_DISCLAIMER,
  queryMarketCertHints,
  queryMarketCertHintsFromRegistry,
  TARGET_MARKETS,
} from '../src/index.ts'

describe('B4-MARKET-CERT-HINTS-READ · B4-11 产品目标市场认证提示只读查询', () => {
  it('按行业包与全部预置行业（10 套）只读返回认证提示，且每条明确标注未核实参考状态', () => {
    expect(DEFAULT_INDUSTRY_PACKS.length).toBeGreaterThanOrEqual(10)

    for (const pack of DEFAULT_INDUSTRY_PACKS) {
      const res = queryMarketCertHints({ packCode: pack.code })
      expect(res.ok).toBe(true)
      if (!res.ok) continue

      expect(res.packCode).toBe(pack.code)
      expect(res.packVersion).toBe(pack.version)
      expect(res.targetMarkets).toEqual([])
      expect(res.subcategoryCode).toBeNull()
      expect(res.claimStatus).toBe('unverified_reference_only')
      expect(res.isProductCertified).toBe(false)
      expect(res.hints.length).toBe(pack.certMatrix.length)

      // 中英文免责声明齐全，且明确“不代表已取得/不声称取得”
      expect(res.disclaimer['zh-CN']).toContain('参考提示')
      expect(res.disclaimer['zh-CN']).toContain('不代表')
      expect(res.disclaimer.en.toLowerCase()).toContain('reference hints only')
      expect(res.disclaimer.en.toLowerCase()).toContain('does not state or verify')

      for (const hint of res.hints) {
        expect(TARGET_MARKETS).toContain(hint.market)
        expect(hint.claimStatus).toBe('unverified_reference_only')
        expect(hint.isProductCertified).toBe(false)
        expect(hint.source).toBe('industry_pack_cert_matrix')
        expect(hint.certifications.length).toBeGreaterThan(0)
        expect(hint.note['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(hint.note.en.trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('支持按目标市场过滤（去重），无匹配目标市场时确定性返回空数组且保留免责声明', () => {
    const euUs = queryMarketCertHints({
      packCode: 'lighting',
      targetMarkets: ['EU', 'US', 'EU'],
    })
    expect(euUs.ok).toBe(true)
    if (!euUs.ok) return
    expect(euUs.targetMarkets).toEqual(['EU', 'US'])
    expect(euUs.hints.length).toBeGreaterThan(0)
    expect(euUs.hints.every((h) => h.market === 'EU' || h.market === 'US')).toBe(true)

    // 用自定义行业包验证“该包在指定市场无条目”时的确定性空列表行为
    const registry = createDefaultIndustryRegistry()
    registry.register({
      ...LIGHTING_PACK,
      code: 'custom_eu_only_pack',
      version: '1.0.0',
      certMatrix: LIGHTING_PACK.certMatrix.filter((entry) => entry.market === 'EU'),
    })
    const emptyRes = queryMarketCertHintsFromRegistry(registry, {
      packCode: 'custom_eu_only_pack',
      targetMarkets: ['JP'],
    })
    expect(emptyRes.ok).toBe(true)
    if (!emptyRes.ok) return
    expect(emptyRes.hints).toEqual([])
    expect(emptyRes.claimStatus).toBe('unverified_reference_only')
    expect(emptyRes.isProductCertified).toBe(false)
    expect(emptyRes.disclaimer).toEqual(MARKET_CERT_HINTS_DISCLAIMER)
  })

  it('支持按细分品类过滤，同时保留全品类通用条目（subcategoryCodes 为空）', () => {
    const res = queryMarketCertHints({
      packCode: 'lighting',
      targetMarkets: ['EU'],
      subcategoryCode: 'outdoor_industrial',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.subcategoryCode).toBe('outdoor_industrial')
    expect(res.hints.length).toBeGreaterThan(0)
    for (const hint of res.hints) {
      expect(hint.market).toBe('EU')
      if (hint.subcategoryCodes !== null) {
        expect(hint.subcategoryCodes).toContain('outdoor_industrial')
      }
    }
  })

  it('未知行业包、不存在的版本或空行业包编码返回明确错误码', () => {
    const empty = queryMarketCertHints({ packCode: '   ' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) {
      expect(empty.errorCode).toBe('INVALID_INPUT')
      expect(empty.message['zh-CN'].length).toBeGreaterThan(0)
      expect(empty.message.en.length).toBeGreaterThan(0)
    }

    const unknown = queryMarketCertHints({ packCode: 'non_existent_pack_xyz' })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.errorCode).toBe('UNKNOWN_INDUSTRY_PACK')
      expect(unknown.packCode).toBe('non_existent_pack_xyz')
      expect(unknown.message['zh-CN']).toContain('non_existent_pack_xyz')
      expect(unknown.message.en).toContain('non_existent_pack_xyz')
    }

    const unknownVer = queryMarketCertHints({ packCode: 'lighting', version: '99.0.0' })
    expect(unknownVer.ok).toBe(false)
    if (!unknownVer.ok) {
      expect(unknownVer.errorCode).toBe('UNKNOWN_INDUSTRY_PACK')
      expect(unknownVer.message['zh-CN']).toContain('99.0.0')
      expect(unknownVer.message.en).toContain('99.0.0')
    }
  })

  it('返回结果深冻结只读，尝试原地修改抛出异常且绝不污染源行业包定义', () => {
    const originalCertCount = LIGHTING_PACK.certMatrix[0]?.certifications.length ?? 0
    const originalNoteZh = LIGHTING_PACK.certMatrix[0]?.note['zh-CN']

    const res = queryMarketCertHints({ packCode: 'lighting' })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(Object.isFrozen(res)).toBe(true)
    expect(Object.isFrozen(res.hints)).toBe(true)
    expect(Object.isFrozen(res.disclaimer)).toBe(true)
    expect(Object.isFrozen(res.targetMarkets)).toBe(true)

    const first = res.hints[0]
    expect(first).toBeDefined()
    if (!first) return
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first.certifications)).toBe(true)
    expect(Object.isFrozen(first.note)).toBe(true)

    expect(() => {
      ;(res as { isProductCertified: boolean }).isProductCertified = true
    }).toThrow(TypeError)
    expect(() => {
      ;(first.certifications as string[]).push('FAKE_CERT')
    }).toThrow(TypeError)
    expect(() => {
      ;(first.note as { 'zh-CN': string })['zh-CN'] = 'TAMPERED'
    }).toThrow(TypeError)

    // 确认源行业包未被污染
    expect(LIGHTING_PACK.certMatrix[0]?.certifications.length).toBe(originalCertCount)
    expect(LIGHTING_PACK.certMatrix[0]?.note['zh-CN']).toBe(originalNoteZh)
  })
})
