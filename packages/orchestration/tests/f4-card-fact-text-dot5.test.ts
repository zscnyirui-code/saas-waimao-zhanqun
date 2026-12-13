// F4-01: an explicit test handoff between the ledger, locale formatter and
// programmatic renderer. This isn't a posting workflow or a browser screenshot.
import { randomUUID } from 'node:crypto'
import { type FactValue, formatFactValue } from '@platform/core'
import { createMediaStudioAndOpsPanoramaSuite } from '@platform/growth-ops'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('四种比例的英文和德文社媒卡片逐字采用已确认规格，更正草稿不生效，确认后不回写旧卡片', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.fn(() => {
    throw new Error('Offline card rendering only')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T09:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const connect = vi.spyOn(runtime.growthOps, 'connectSocialAccount')
  const { tenancy, catalogFacts } = runtime
  const ip = '192.0.2.36'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@f4.example.invalid', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected local identity fixture')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lamps',
    tenantSlug: 'f4-card-fixture',
    idempotencyKey: 'f4-card-fixture-register',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const product = catalogFacts.upsertProduct({
    tenantId,
    modelCode: 'LUX-42/A',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'LUX-42-W', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  const draft = (attributeKey: string, value: FactValue) =>
    catalogFacts.createCandidateFact({ tenantId, actor, subjectType: 'PRODUCT', subjectId: product.id, attributeKey, value, sourceKind: 'MERCHANT_INPUT' })
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now().toISOString() })
  const brand = await draft('brand', { t: 'text', text: 'Lumi & Co. <光>' })
  const modelCode = await draft('model_code', { t: 'text', text: product.modelCode })
  const original = await draft('luminous_flux', { t: 'number', n: 1234.56789, unit: 'lm' })
  await confirm(brand.id)
  await confirm(modelCode.id)
  await confirm(original.id)

  const reader = catalogFacts.readerForTenant(tenantId)
  const studio = createMediaStudioAndOpsPanoramaSuite({ now })
  const ratios = ['1:1', '4:5', '9:16', '16:9'] as const
  async function render(expectedId: string, expectedFlux: { en: string; de: string }) {
    const facts = await reader.confirmedFor('PRODUCT', product.id)
    expect(facts.map((fact) => fact.id).sort()).toEqual([brand.id, modelCode.id, expectedId].sort())
    function value(key: string) {
      const fact = facts.find((item) => item.attributeKey === key)
      if (fact?.status !== 'CONFIRMED') throw new Error(`No confirmed ${key}`)
      return fact.value
    }
    return (['en', 'de'] as const).flatMap((locale) => {
      const cards = studio.renderProgrammaticSocialCards({
        ratios,
        primaryHex: '#243F70',
        brandName: formatFactValue(value('brand'), locale),
        headline: formatFactValue(value('model_code'), locale),
        specHighlight: formatFactValue(value('luminous_flux'), locale),
      })
      expect(cards.map((card) => card.ratio)).toEqual(ratios)
      for (const card of cards) {
        // Compare all three complete text nodes to independent literals, not
        // substrings, the aria label or a second call to the formatter.
        const labels = Array.from(card.svgMarkup.matchAll(/<text\b[^>]*>([^<]*)<\/text>/gu), (m) => m[1])
        expect(labels, `${locale} ${card.ratio}`).toEqual(['Lumi &amp; Co. &lt;光&gt;', 'LUX-42/A', expectedFlux[locale]])
      }
      return cards
    })
  }
  const before = { en: '1,234.56789 lm', de: '1.234,56789 lm' }
  const firstCards = await render(original.id, before)
  const snapshot = structuredClone(firstCards)
  const correction = await draft('luminous_flux', { t: 'number', n: 9876.54321, unit: 'lm' })
  expect(correction.status).toBe('DRAFT')
  expect(await render(original.id, before)).toEqual(snapshot)
  expect((await confirm(correction.id)).supersededFactId).toBe(original.id)
  await render(correction.id, { en: '9,876.54321 lm', de: '9.876,54321 lm' })
  expect(firstCards).toEqual(snapshot)
  expect(connect).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
