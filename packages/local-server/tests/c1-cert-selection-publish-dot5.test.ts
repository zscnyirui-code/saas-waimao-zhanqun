// C1-03 / B2-09: selecting a certificate for display is distinct from holding it.
// All certificates, evidence IDs, release storage and buyer requests stay in this synthetic local cluster.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'selection-fixture.sites.neutral-host.test'
const titles = { en: 'Selected certificates', 'zh-TW': '產品證書' } as const
const routes = [
  ['/', 'en'],
  ['/en', 'en'],
  ['/zh-TW', 'zh-TW'],
] as const

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('证书墙只展示商户选定的有效证书，中英文买家页在重新发布后才按新顺序切换', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected request outside the local certificate fixture')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2027-02-10T10:00:00.000Z') })
  const { adapters, tenancy, catalogFacts } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.78'
  const otp = await tenancy.requestLoginOtp({ email: 'merchant@selection.example', ip })
  const tenantName = 'Fixture Lighting'
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-wall-owner',
    tenantName,
    tenantSlug: 'fixture-wall',
    idempotencyKey: 'fixture-wall-registration',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  const modelCode = 'Fixture-Pendant'
  catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] })
  const validUntilDate = '2028-12-31'
  async function register(certNumber: string) {
    const { certificate, fact } = await catalogFacts.registerCertificate({
      tenantId,
      actor: { type: 'USER', id: userId },
      certNumber,
      standard: 'Fixture',
      issuer: 'Sample lab',
      applicableModels: [modelCode],
      holderName: tenantName,
      tenantLegalName: tenantName,
      hasAuthorizationDoc: false,
      validUntilDate,
      evidenceFileId: 'fixture-file-' + certNumber,
    })
    expect(certificate).toMatchObject({ status: 'ACTIVE', factId: fact.id, applicableModels: [modelCode] })
    expect(fact).toMatchObject({ status: 'CONFIRMED', subjectType: 'CERTIFICATE', subjectId: certificate.id, validUntil: validUntilDate })
    return { number: certNumber, id: fact.id }
  }
  const a = await register('SampleWall-A')
  const b = await register('SampleWall-B')
  const c = await register('SampleWall-C')
  const portfolio = [a, b, c]
  expect(new Set(portfolio.map((item) => item.id)).size).toBe(3)

  const pageId = randomUUID()
  async function rpc(procedure: string, body: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const result = await response.json()
    expect(result, procedure).toMatchObject({ ok: true })
    expect(response.status, procedure).toBe(200)
    return result
  }
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing home page fixture blocks')
  const initialData: PageData = {
    root: { props: { title: tenantName } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: 'Workshop lighting' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  async function edit(command: EditorCommand, draftVersion: number) {
    const result = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(result).toMatchObject({ data: { pageId, draftVersion } })
  }
  function insert(locale: keyof typeof titles, chosen: string[], version: number) {
    const source = { kind: 'selected', certificates: chosen.map((id) => ({ $fact: id })) }
    const block = { type: 'CertificateWall', props: { id: 'wall', _v: 1, title: titles[locale], source, showNumber: true } }
    return edit({ kind: 'INSERT_BLOCK', locale, index: 1, block }, version)
  }
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  async function publish() {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await pointer()
    if (!live) throw new Error('Expected a routed local release')
    expect(live).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
    return live
  }
  async function buyerPages(expected: string[], excluded: string) {
    const pages = new Map<string, string>()
    for (const [path, locale] of routes) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const html = await response.text()
      expect(html, path).toContain('<html lang="' + locale + '"')
      expect(html, path).toContain(titles[locale])
      const walls = [...html.matchAll(/<ul class="cert-list">([\s\S]*?)<\/ul>/g)]
      expect(walls, path).toHaveLength(1)
      const items = [...(walls[0]?.[1] ?? '').matchAll(/<li>([^<]*)<\/li>/g)]
      expect(
        items.map(([, text]) => text?.match(/SampleWall-[ABC]/g)),
        path,
      ).toEqual(expected.map((number) => [number]))
      expect(html, path).not.toContain(excluded)
      pages.set(path, html)
    }
    return pages
  }

  // The first selection reverses registration order. Localize the wall as an actual second page locale.
  await insert('en', [c.id, a.id], 2)
  await edit({ kind: 'UPDATE_TEXT_FIELD', locale: 'zh-TW', blockId: 'wall', propKey: 'title', nextValue: titles['zh-TW'] }, 3)
  const first = await publish()
  const original = await buyerPages([c.number, a.number], b.number)

  await edit({ kind: 'DELETE_BLOCK', locale: 'en', blockId: 'wall' }, 4)
  await insert('en', [b.id, c.id], 5)
  await edit({ kind: 'DELETE_BLOCK', locale: 'zh-TW', blockId: 'wall' }, 6)
  await insert('zh-TW', [b.id, c.id], 7)
  expect(await pointer()).toEqual(first)
  expect(await buyerPages([c.number, a.number], b.number)).toEqual(original)

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  await buyerPages([b.number, c.number], a.number)
  // A is absent by choice, not because the merchant lost the certificate or it expired.
  const stored = await catalogFacts.readerForTenant(tenantId).getMany(portfolio.map((item) => item.id))
  expect(stored.size).toBe(3)
  for (const { id, number } of portfolio) {
    expect(stored.get(id)).toMatchObject({ status: 'CONFIRMED', validUntil: validUntilDate, value: { t: 'text', text: expect.stringContaining(number) } })
  }
  expect(network).not.toHaveBeenCalled()
})
