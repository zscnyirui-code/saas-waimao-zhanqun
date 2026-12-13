import { describe, expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function sceneFixture(origin: 'MERCHANT' | 'AI' | 'LICENSED_STOCK') {
  const audit = { record: vi.fn(async () => {}) }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit })
  const source = catalogFacts.registerAsset({
    tenantId: 'shop-one',
    sha256: 'b'.repeat(64),
    width: 1600,
    height: 1000,
    origin,
    hasThirdPartyWatermark: false,
  })
  const registerComposite = vi.spyOn(catalogFacts, 'registerAsset')
  const compose = (tenantId = 'shop-one') =>
    studio.composeAiProductScene({
      tenantId,
      sourceCutoutAssetId: source.id,
      foregroundCutoutMaskSha256: 'a'.repeat(64),
      compositedForegroundMaskSha256: 'a'.repeat(64),
      backgroundPrompt: 'Synthetic studio background',
    })
  return { compose, registerComposite }
}

describe('B5-05 real product photography as scene foreground', () => {
  it.each(['LICENSED_STOCK', 'AI'] as const)('does not register a composite from %s even when the mask matches', (origin) => {
    const { compose, registerComposite } = sceneFixture(origin)
    expect.soft(() => compose()).toThrowError(expect.objectContaining({ code: 'gate_blocked' }))
    expect(registerComposite).not.toHaveBeenCalled()
  })
  it('keeps merchant photography eligible and identifies the resulting composite as synthetic', () => {
    const { compose, registerComposite } = sceneFixture('MERCHANT')
    expect(compose()).toMatchObject({
      compositeAsset: { tenantId: 'shop-one', origin: 'AI' },
      c2paSyntheticTag: true,
      euAiActDisclosureRequired: true,
      subjectPixelsUnchanged: true,
    })
    expect(registerComposite).toHaveBeenCalledTimes(1)
  })
  it('an unrelated shop cannot supply the foreground, even from a merchant source', () => {
    const { compose, registerComposite } = sceneFixture('MERCHANT')
    expect(() => compose('shop-two')).toThrowError(expect.objectContaining({ code: 'not_found' }))
    expect(registerComposite).not.toHaveBeenCalled()
  })
})
