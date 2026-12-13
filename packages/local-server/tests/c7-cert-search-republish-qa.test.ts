// C1-03, C7-03/10. Read the public index and follow the result in the same local Worker.
// The same active certificate can be visible in one locale but not the other.
import { randomUUID } from 'node:crypto'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const titles = { en: 'Lamp certificates', 'zh-CN': '灯具证书' }
type Locale = keyof typeof titles
type Entry = { id: string; number: string }

function wall(locale: Locale, selection: Entry[]): PageData {
  const title = titles[locale]
  const source = { kind: 'selected', certificates: selection.map(({ id }) => ({ $fact: id })) }
  return {
    root: { props: { title } },
    content: [{ type: 'CertificateWall', props: { id: 'wall', _v: 1, title, source, showNumber: true } }],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('updates the published index and certificate wall for one locale without changing the other selection', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('In-process fixture only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T12:00:00Z') })
  const { tenancy, adapters, catalogFacts, orchestration } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.73'
  const tenantName = 'Catalog Lamps'
  const otp = await tenancy.requestLoginOtp({ email: 'catalog@lamps.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'catalog-editor',
    tenantName,
    tenantSlug: 'catalog-lamps',
    idempotencyKey: 'register-catalog-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'catalog' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })

  const modelCode = 'FixtureLamp'
  catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] })
  async function register(number: string): Promise<Entry> {
    const { fact, certificate } = await catalogFacts.registerCertificate({
      tenantId,
      actor: { type: 'USER', id: userId },
      certNumber: number,
      standard: 'Fixture',
      issuer: 'Sample Lab',
      applicableModels: [modelCode],
      holderName: tenantName,
      tenantLegalName: tenantName,
      hasAuthorizationDoc: false,
      validUntilDate: '2028-12-31',
      evidenceFileId: 'sample-' + number,
    })
    expect(certificate).toMatchObject({ status: 'ACTIVE', factId: fact.id })
    expect(fact).toMatchObject({ status: 'CONFIRMED', subjectType: 'CERTIFICATE', value: { t: 'text', text: expect.stringContaining(number) } })
    return { id: fact.id, number }
  }
  const a = await register('AlphaLamp')
  const b = await register('BetaLamp')
  const c = await register('GammaLamp')
  const all = [a, b, c]
  expect(new Set(all.map((item) => item.id)).size).toBe(3)

  const hostname = 'catalog-lamps.sites.neutral-host.test'
  const origin = 'https://' + hostname
  const pageId = randomUUID()
  const route = '/quality'
  async function rpc(name: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    expect(response.status, name).toBe(200)
    const reply: unknown = await response.json()
    expect(reply).toMatchObject({ ok: true })
    return reply
  }
  function chooseChinese(selection: Entry[], expectedVersion: number) {
    const saved = cluster.editor.autosaveDraft(ctx, { pageId, locale: 'zh-CN', pendingData: wall('zh-CN', selection), expectedVersion })
    expect(saved).toMatchObject({ saved: true, page: { draftVersion: expectedVersion + 1 } })
  }
  async function publish() {
    const reply = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw Error('Missing local release')
    expect(pointer).toMatchObject({ tenantId, hostname })
    expect(reply).toMatchObject({ data: { releaseId: pointer.releaseId, domainHostname: hostname } })
    return pointer
  }
  async function get(path: string, mime: string) {
    const url = new URL(path, origin)
    expect(url.origin).toBe(origin)
    const response = await cluster.fetch(new Request(url))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  async function inspect(locale: Locale, selected: Entry[], omitted: Entry) {
    const raw = await get('/search-index.' + locale + '.json', 'application/json')
    const docs = JSON.parse(raw) as SearchIndexDocument[]
    const rows = docs.filter((doc) => doc.id === locale + ':' + pageId)
    expect(rows).toHaveLength(1)
    const hit = rows[0]
    if (!hit) throw Error('Missing result for certificate page')
    expect(hit).toMatchObject({ locale, title: titles[locale], route: locale === 'en' ? route : '/zh-CN' + route })
    const html = await get(hit.route, 'text/html')
    expect(html).toContain('<html lang="' + locale + '"')
    expect(html).toContain('<h2>' + titles[locale] + '</h2>')
    const lists = [...html.matchAll(/<ul class="cert-list">([\s\S]*?)<\/ul>/g)]
    expect(lists).toHaveLength(1)
    const labels = [...(lists[0]?.[1] ?? '').matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1])
    expect(labels).toEqual(selected.map(({ number }) => expect.stringContaining(number)))
    expect(hit.excerpt).toBe([titles[locale], ...labels].join(' '))
    expect(hit.keywords).toEqual(expect.arrayContaining(selected.map(({ number }) => number.toLowerCase())))
    expect(raw.toLowerCase()).not.toContain(omitted.number.toLowerCase())
    expect(html).not.toContain(omitted.number)
    for (const entry of all) expect(raw).not.toContain(entry.id)
    return { hit, labels }
  }

  await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', sourceMode: 'TEMPLATE', route, locale: 'en', initialData: wall('en', [b, a]) })
  chooseChinese([a, c], 1)
  const first = await publish()
  const english = await inspect('en', [b, a], c)
  const chinese = await inspect('zh-CN', [a, c], b)
  chooseChinese([c, b], 2)
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)
  expect(await inspect('en', [b, a], c)).toEqual(english)
  expect(await inspect('zh-CN', [a, c], b)).toEqual(chinese)

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  expect(await inspect('en', [b, a], c)).toEqual(english)
  await inspect('zh-CN', [c, b], a)
  const stored = await catalogFacts.readerForTenant(tenantId).getMany(all.map((entry) => entry.id))
  for (const entry of all) expect(stored.get(entry.id)).toMatchObject({ status: 'CONFIRMED', validUntil: '2028-12-31' })
  expect(network).not.toHaveBeenCalled()
})
