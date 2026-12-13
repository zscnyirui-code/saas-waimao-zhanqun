// C3-10 / C7-03. Exercise the published snapshots, not a hand-built redirect map.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('serves a restored page directly and sends its former URL to it in one hop, only after republishing', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('In-process fixture only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T12:00:00Z') })
  const { runtime, editor } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.30'
  const otp = await tenancy.requestLoginOtp({ email: 'publisher@guide.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'guide-editor',
    tenantName: 'Guide Lamps',
    tenantSlug: 'guide-lamps',
    idempotencyKey: 'register-guide-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'guide' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })

  const hostname = 'guide-lamps.sites.neutral-host.test'
  const origin = 'https://' + hostname
  const a = '/lighting-guide'
  const b = '/lamp-guide'
  const pageId = randomUUID()
  const title = 'Pendant sizing guide'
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

  async function publish(route: string) {
    const reply = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw Error('Missing local release')
    expect(pointer).toMatchObject({ tenantId, hostname })
    expect(reply).toMatchObject({ data: { releaseId: pointer.releaseId, domainHostname: hostname } })
    expect(editor.getPage(ctx, pageId)).toMatchObject({ pageId, route, status: 'PUBLISHED' })
    return pointer
  }

  function move(route: string) {
    editor.setPageToDraft(ctx, pageId)
    expect(editor.renamePageRoute(ctx, pageId, route).page).toMatchObject({ pageId, route, status: 'DRAFT' })
  }

  async function read(url: string) {
    expect(new URL(url).origin).toBe(origin)
    return cluster.fetch(new Request(url, { redirect: 'manual' }))
  }

  async function body(url: string) {
    const response = await read(url)
    expect(response.status, url).toBe(200)
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<h1>' + title + '</h1>')
    return html
  }

  async function inspect(current: string, previous?: string) {
    const html = await body(origin + current)
    if (!previous) {
      const absent = await read(origin + b)
      expect(absent.status).toBe(404)
      expect(absent.headers.get('location')).toBeNull()
    } else {
      const old = await read(origin + previous)
      expect(old.status).toBe(301)
      const target = old.headers.get('location')
      if (!target) throw Error('Missing redirect target')
      const destination = new URL(target, origin + previous).href
      expect(destination).toBe(origin + current)
      expect(await body(destination)).toBe(html)
    }
    return html
  }

  await rpc('editor.createPage', {
    pageId,
    route: a,
    pageType: 'CUSTOM',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: {
      root: { props: { title } },
      content: [{ type: 'Hero', props: { id: 'guide', _v: 1, headline: title, media: { kind: 'none' }, align: 'start' } }],
    },
  })
  const first = await publish(a)
  const initial = await inspect(a)
  move(b)
  expect(await inspect(a)).toBe(initial)
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)

  const second = await publish(b)
  expect(second.releaseId).not.toBe(first.releaseId)
  const moved = await inspect(b, a)
  move(a)
  expect(await inspect(b, a)).toBe(moved)
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(second)

  const third = await publish(a)
  expect(new Set([first.releaseId, second.releaseId, third.releaseId]).size).toBe(3)
  await inspect(a, b)
  expect(network).not.toHaveBeenCalled()
})
