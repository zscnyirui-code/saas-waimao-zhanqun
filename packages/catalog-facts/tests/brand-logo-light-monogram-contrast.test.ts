import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function variants(primaryHex: string) {
  const tenantId = 'synthetic-logo-contrast'
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const asset = catalogFacts.registerAsset({
    tenantId,
    sha256: 'synthetic-registered-logo',
    width: 800,
    height: 400,
    origin: 'MERCHANT',
    hasThirdPartyWatermark: false,
  })
  return createBrandAndCatalogStudio({ catalogFacts, audit }).generateBrandLogoVariants({ tenantId, logoAssetId: asset.id, brandMonogram: 'Field', primaryHex })
}

// Read the actual SVG paint rather than checking palette metadata or a color anywhere in the SVG.
function paint(svg: string, element: 'rect' | 'text'): string {
  const tag = svg.match(new RegExp('<' + element + '\\b[^>]*>'))?.[0]
  const value = tag?.match(/\bfill\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase()
  if (value === 'black') return '#000000'
  if (value === 'white') return '#ffffff'
  if (!value || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) throw new Error('Expected a solid SVG ' + element + ' fill, got ' + value)
  return value.length === 4 ? '#' + Array.from(value.slice(1), (c) => c + c).join('') : value
}

// Independent sRGB luminance and unrounded ratio: the repository's monogram text threshold is 4.5:1.
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const s = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}
function contrast(svg: string): number {
  const bg = luminance(paint(svg, 'rect')),
    fg = luminance(paint(svg, 'text'))
  return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
}

describe('B3-04 visible monogram on the light logo variant', () => {
  it.each(['#fff', '#fef08a'])('renders readable text on the actual white background for light primary %s', (primary) => {
    const { lightBgSvg } = variants(primary)
    expect(lightBgSvg).toMatch(/<text\b[^>]*>Field<\/text>/)
    expect(paint(lightBgSvg, 'rect')).toBe('#ffffff')
    expect(contrast(lightBgSvg)).toBeGreaterThanOrEqual(4.5)
  })
  it.each(['#1e3a8a', '#757575'])('retains the original foreground when the brand color already passes: %s', (primary) => {
    const { lightBgSvg } = variants(primary)
    expect(paint(lightBgSvg, 'rect')).toBe('#ffffff')
    expect(paint(lightBgSvg, 'text')).toBe(primary)
    expect(contrast(lightBgSvg)).toBeGreaterThanOrEqual(4.5)
  })
  it.each([
    ['#fef08a', '#0f172a'],
    ['#1e3a8a', '#ffffff'],
  ])('does not recolor the dark logo or favicon for primary %s', (primary, iconText) => {
    const { darkBgSvg, faviconSvg32 } = variants(primary)
    expect(paint(darkBgSvg, 'rect')).toBe('#0f172a')
    expect(paint(darkBgSvg, 'text')).toBe('#ffffff')
    expect(darkBgSvg).toMatch(/<text\b[^>]*>Field<\/text>/)
    expect(paint(faviconSvg32, 'rect')).toBe(primary)
    expect(paint(faviconSvg32, 'text')).toBe(iconText)
    expect(faviconSvg32).toMatch(/<text\b[^>]*>FIE<\/text>/)
  })
})
