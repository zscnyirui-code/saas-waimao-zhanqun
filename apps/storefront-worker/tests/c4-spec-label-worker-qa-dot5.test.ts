// C4-03/05/06 × C1-03: ordinary label edits through the single-page patch
// handler. The merchant release step is explicit; no AI model or admin UI.
import { scanFactRefs } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const pageId = 'c4000000-0000-4000-8000-000000000501'
const path = '/desk-lamp'
const original = { en: 'Power', 'zh-CN': '功率' }
const english = { ...original, en: 'Rated power' }
const both = { ...english, 'zh-CN': '额定功率' }
type Labels = typeof original
type Site = CompileInput['site']
const locales = ['en', 'zh-CN'] as const
const order = { en: 'Minimum order', 'zh-CN': '最小起订量' }

// Require the entire result to match before passing the actual patch result
// (not a reconstructed site) to the renderer.
function checkSite(result: unknown, expected: Site): asserts result is Site {
  expect(result).toStrictEqual(expected)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps both confirmed values and a pending correction separate when localizing the label, cutting over only on explicit release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Local catalogue test only')
  })
  vi.stubGlobal('fetch', external)
  const now = '2026-12-13T12:00:00.000Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const { catalogFacts, siteEngine, adapters, tenancy } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.53'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@lamp-labels.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'spec-label-owner',
    tenantName: 'Desk Lamps',
    tenantSlug: 'desk-lamps',
    idempotencyKey: 'register-desk-lamps',
  })
  const tenantId = tenant.id
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'desk-lamps')
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })

  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk', categoryCode: 'lighting', variants: [] })
  const actor = { type: 'USER', id: owner.userId } as const
  const reader = catalogFacts.readerForTenant(tenantId)
  const candidate = (attributeKey: 'wattage' | 'moq', n: number) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey,
      sourceKind: 'MERCHANT_INPUT',
      value: attributeKey === 'wattage' ? { t: 'number', n, unit: 'W' } : { t: 'number', n },
    })
  const confirm = async (factId: string) => (await catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now })).confirmed
  const power = await confirm((await candidate('wattage', 48)).id)
  const minimum = await confirm((await candidate('moq', 240)).id)
  const pending = await candidate('wattage', 72)
  const ids = [power.id, minimum.id, pending.id]
  const initial = await reader.getMany(ids)
  expect(initial.get(pending.id)).toMatchObject({ subjectId: product.id, status: 'DRAFT', value: { t: 'number', n: 72, unit: 'W' } })

  function site(labels: Labels): Site {
    const baseline = buildDemoCompileInput().site
    function data(locale: keyof Labels) {
      const rows = [
        { label: labels[locale], value: { $fact: power.id } },
        { label: order[locale], value: { $fact: minimum.id } },
      ]
      return {
        root: { props: { title: locale === 'en' ? 'Desk lamp' : '台灯' } },
        content: [{ type: 'SpecTable', props: { id: 'specs', _v: 1, striped: true, source: { kind: 'rows', rows } } }],
      }
    }
    const document = { schemaVersion: 1, locales: { en: data('en'), 'zh-CN': data('zh-CN') } }
    return { ...baseline, pages: [...baseline.pages, { type: 'CUSTOM', id: pageId, route: path, document }] }
  }
  async function compile(source: Site, releaseId: string) {
    const { refs, malformed } = scanFactRefs(source)
    expect(malformed).toEqual([])
    const bound = refs.map((ref) => ref.factId)
    expect(bound).toEqual([power.id, minimum.id, power.id, minimum.id])
    const confirmedFacts = await reader.getMany([...new Set(bound)])
    expect([...confirmedFacts.values()].map((f) => f.status)).toEqual(['CONFIRMED', 'CONFIRMED'])
    const { files } = renderer.compileStaticSiteRelease({
      ...buildDemoCompileInput(),
      baseUrl,
      site: source,
      tenantId,
      releaseId,
      confirmedFacts,
      today: now.slice(0, 10),
    })
    return () => siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T0', servingState: 'NORMAL', files })
  }
  function revise(source: Site, locale: keyof Labels, labels: Labels) {
    const input = { settings: source.settings, pages: source.pages.map((page) => ({ ...page })) }
    const before = structuredClone(input)
    const result = siteEngine.applySafeConversationPatch({
      site: input,
      pageId,
      locale,
      operations: [{ op: 'replace', path: '/content/0/props/source/rows/0/label', value: labels[locale] }],
    })
    expect(input).toStrictEqual(before)
    expect(result.staleLocalesForPage).toStrictEqual(locale === 'en' ? ['zh-CN'] : [])
    const changed: unknown = result.updatedSite
    checkSite(changed, site(labels))
    return changed
  }
  async function read(labels: Labels, releaseId: string) {
    const pointer = await adapters.edgeKv.resolveHost(host)
    expect(pointer).toMatchObject({ tenantId, releaseId })
    const pages = { en: '', 'zh-CN': '' }
    for (const locale of locales) {
      const res = await worker.fetch(new Request(baseUrl + (locale === 'en' ? '' : '/zh-CN') + path))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      expect(html).toContain('<html lang="' + locale + '"')
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
      const rows = [...main.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
      expect(rows.map(([, name, value]) => [name, value])).toEqual([
        [labels[locale], '48 W'],
        [order[locale], '240'],
      ])
      expect(html).not.toContain('72 W')
      pages[locale] = html
    }
    return { pointer, pages }
  }

  const source = site(original)
  const first = await compile(source, 'spec-v1')
  await first()
  const baseline = await read(original, 'spec-v1')
  const amended = revise(source, 'en', english)
  const next = await compile(amended, 'spec-v2')
  expect(await read(original, 'spec-v1')).toStrictEqual(baseline)
  await next()
  const second = await read(english, 'spec-v2')
  expect(second.pages['zh-CN']).toBe(baseline.pages['zh-CN'])
  const translated = revise(amended, 'zh-CN', both)
  const final = await compile(translated, 'spec-v3')
  expect(await read(english, 'spec-v2')).toStrictEqual(second)
  await final()
  expect((await read(both, 'spec-v3')).pages.en).toBe(second.pages.en)
  expect(source).toStrictEqual(site(original))
  expect(amended).toStrictEqual(site(english))
  expect(await reader.getMany(ids)).toStrictEqual(initial)
  expect(external).not.toHaveBeenCalled()
})
