// R-111, C3-10, C7-03. Discard only a new in-memory never-published page.
// The local cluster must not carry the abandoned page ID into its next real compile.
import { randomUUID } from 'node:crypto'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'pendant-workshop.sites.neutral-host.test'
const origin = 'https://' + hostname
const oemRoute = '/custom-lighting'
const stableRoute = '/finishes'
const abandonedTitle = 'Preliminary carton concept'
const abandonedCopy = 'Try the temporary sleeve design.'
const approvedTitle = 'Private label workflow'
const confirmed = [
  { stepNumber: 1, title: 'Review artwork', description: 'Send your logo and preferred finish.' },
  { stepNumber: 2, title: 'Check the sample', description: 'Confirm label placement on the pendant.' },
  { stepNumber: 3, title: 'Approve packaging', description: 'Review the carton proof before production.' },
]

function processPage(title: string, steps: typeof confirmed): PageData {
  return {
    root: { props: { title } },
    content: [{ type: 'OemProcess', props: { id: 'order', _v: 2, title, layoutStyle: 'vertical', showLeadTime: false, steps } }],
  }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('publishes only the new OEM workflow at a discarded draft address while an existing finish page stays intact', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('No external services in this local cluster')
  })
  vi.stubGlobal('fetch', network)
  const ms = Date.parse('2026-12-13T11:00:00.000Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(ms) })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.47'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'workshop@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'label-owner',
    tenantName: 'Pendant Workshop',
    tenantSlug: 'pendant-workshop',
    idempotencyKey: 'register-pendant-workshop',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'workshop' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')

  async function rpc(name: string, input: unknown) {
    const result = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const reply: unknown = await result.json()
    expect(result.status, name + ': ' + (result.ok ? 'ok' : JSON.stringify(reply))).toBe(200)
    expect(reply).toMatchObject({ ok: true })
    return reply
  }
  async function publish() {
    const reply = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw Error('No published version')
    expect(pointer).toMatchObject({ tenantId, hostname })
    expect(reply).toMatchObject({ data: { domainHostname: hostname, releaseId: pointer.releaseId } })
    return pointer
  }

  async function get(path: string, mime: string) {
    const target = new URL(path, origin)
    expect(target.origin).toBe(origin)
    const response = await cluster.fetch(new Request(target.href))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }

  const control = randomUUID()
  const abandoned = randomUUID()
  const replacement = randomUUID()

  async function create(pageId: string, pageType: 'OEM' | 'CUSTOM', route: string, initialData: PageData) {
    const result = await rpc('editor.createPage', { pageId, pageType, route, locale: 'en', sourceMode: 'TEMPLATE', initialData })
    expect(result).toMatchObject({ data: { pageId, pageType, route, status: 'DRAFT', hasEverPublished: false } })
  }
  async function inspect(released: boolean) {
    const stable = await get(stableRoute, 'text/html')
    expect(stable).toContain('<h1>Pendant finishes</h1>')
    const index = await get('/search-index.en.json', 'application/json')
    const docs = JSON.parse(index) as SearchIndexDocument[]
    const find = (route: string) => docs.filter((doc) => doc.route === route)
    expect(find(stableRoute)).toMatchObject([{ id: 'en:' + control, title: 'Pendant finishes' }])
    expect(index).not.toContain(abandoned)
    expect(index).not.toContain(abandonedTitle)
    const hits = find(oemRoute)
    if (released) {
      expect(hits).toMatchObject([{ id: 'en:' + replacement, locale: 'en', title: approvedTitle }])
    } else {
      expect(hits).toHaveLength(0)
      expect(index).not.toContain(replacement)
    }
    const response = await cluster.fetch(new Request(origin + (hits[0]?.route ?? oemRoute)))
    expect(response.status).toBe(released ? 200 : 404)
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).not.toContain(abandonedTitle)
    expect(html).not.toContain(abandonedCopy)
    if (released) {
      expect(html).toContain('<h2>' + approvedTitle + '</h2>')
      const section = html.match(/<section\b[^>]*\bclass="block-oem\b[^"]*"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
      const steps = [...section.matchAll(/<li><strong>([^<]+)<\/strong><p>([^<]+)<\/p><\/li>/g)]
      expect(steps.map((step) => step.slice(1))).toEqual(confirmed.map((step) => [step.stepNumber + '. ' + step.title, step.description]))
    } else {
      expect(html).not.toContain(approvedTitle)
    }
    return { stable, docs, html }
  }

  await create(control, 'CUSTOM', stableRoute, {
    root: { props: { title: 'Pendant finishes' } },
    content: [{ type: 'Hero', props: { id: 'finishes', _v: 1, headline: 'Pendant finishes', media: { kind: 'none' }, align: 'start' } }],
  })
  const first = await publish()
  const original = await inspect(false)
  await create(abandoned, 'OEM', oemRoute, processPage(abandonedTitle, [{ stepNumber: 1, title: 'Packaging mockup', description: abandonedCopy }]))
  expect(await inspect(false)).toEqual(original)
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)
  expect(editor.getPage(ctx, abandoned)).toMatchObject({ tenantId, pageId: abandoned, status: 'DRAFT', hasEverPublished: false })
  editor.deleteDraftPage(ctx, abandoned)

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  expect(await inspect(false)).toEqual(original)
  await create(replacement, 'OEM', oemRoute, processPage(approvedTitle, confirmed))
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(second)
  expect(await inspect(false)).toEqual(original)
  const final = await publish()
  expect(new Set([first.releaseId, second.releaseId, final.releaseId]).size).toBe(3)
  const live = await inspect(true)
  expect(live.stable).toBe(original.stable)
  expect(live.docs.filter((doc) => doc.route !== oemRoute)).toEqual(original.docs)
  expect(editor.getPage(ctx, replacement)).toMatchObject({ route: oemRoute, status: 'PUBLISHED', hasEverPublished: true })
  expect(editor.listRedirects(ctx)).toEqual([])
  expect(network).not.toHaveBeenCalled()
})
