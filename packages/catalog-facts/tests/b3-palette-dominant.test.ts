import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function extract(sampleRgbHexes: readonly string[]) {
  const audit = { record: async () => {} }
  const studio = createBrandAndCatalogStudio({ audit, catalogFacts: createCatalogFactsService({ audit }) })
  return studio.extractBrandPaletteAndFont({ sampleRgbHexes, fontFamily: 'ibm-plex-sans' })
}

describe('B3-05 品牌色采样', () => {
  it('按规范化后的采样频数提取主辅色，而不是按采样顺序截取前两项', () => {
    // 海军蓝 3 次、浅橙 2 次、绿色 1 次；不同的十六进制写法仍然是同一种颜色。
    const swatches = ['#0f0', '#FC9', '#036', '#ffcc99', '#003366', '#036']
    for (const samples of [swatches, [...swatches].reverse()]) {
      const palette = extract(samples)
      expect(palette.primaryHex).toBe('#003366')
      expect(palette.accentHex).toBe('#ffcc99')
      expect(palette.onPrimaryTextHex).toBe('#ffffff')
      expect(palette.contrastRatioOnPrimary).toBeGreaterThanOrEqual(4.5)
      expect(palette.fontFamily).toBe('ibm-plex-sans')
    }
  })

  it('主色占据前两个位置时，辅色仍选频数第二的不同色', () => {
    const palette = extract(['#036', '#003366', '#0f0', '#FCA', '#036', '#ffccaa'])
    expect(palette.primaryHex).toBe('#003366')
    expect(palette.accentHex).toBe('#ffccaa')
  })

  it('频数相同时保持首次出现顺序，兼容只提供了不同色的调用方', () => {
    const palette = extract(['#ffcc99', '#003366', '#00ff00'])
    expect(palette.primaryHex).toBe('#ffcc99')
    expect(palette.accentHex).toBe('#003366')
    expect(palette.onPrimaryTextHex).toBe('#0f172a')
    expect(palette.contrastRatioOnPrimary).toBeGreaterThanOrEqual(4.5)
  })

  it('仅有一种颜色时，回退到它作为辅色', () => {
    for (const samples of [['#036'], ['#036', '#003366', '#036']]) {
      const palette = extract(samples)
      expect(palette.primaryHex).toBe('#003366')
      expect(palette.accentHex).toBe('#003366')
    }
  })
})
