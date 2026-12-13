// C6-01/07: interrupt a candidate upload, before any cutover. The only fault is a
// single in-process object-store rejection, not a process crash or post-live smoke failure.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { EditorCommand } from '@platform/editor-engine'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'guide-library.sites.neutral-host.test'

function article(headline: string): PageData {
  return {
    root: { props: { title: 'Industrial lighting guide' } },
    content: [
      {
        type: 'ArticleBody',
        props: { id: 'guide', _v: 1, headline, content: { blocks: [{ type: 'p', children: [{ text: 'Ask for sample lighting layouts.' }] }] } },
      },
    ],
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps both buyer guides on the old release during and after a partial upload, then publishes the retained edits on retry', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Local publish fixture only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T11:50:00Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters } = runtime
  const { storage, edgeKv } = adapters
  expect([storage.impl, edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox && adapters.customDomain.sandbox).toBe(true)
  const ip = '192.0.2.86'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@guide-library.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'guide-library-owner',
    tenantName: 'Guide Library',
    tenantSlug: 'guide-library',
    idempotencyKey: 'guide-library-registration',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'guide-publication' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  const guides = [
    { pageId: randomUUID(), route: '/warehouse', original: 'Warehouse light planning', revised: 'Warehouse aisle lighting' },
    { pageId: randomUUID(), route: '/workshop', original: 'Workshop light planning', revised: 'Workbench lighting layouts' },
  ] as const

  async function rpc(procedure: string, input: unknown, status = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, procedure + ': ' + JSON.stringify(result)).toBe(status)
    expect(result).toMatchObject({ ok: status === 200 })
    return result
  }
  const publish = (status = 200) => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' }, status)
  async function buyers() {
    const pointer = await edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('Missing platform route')
    const pages: string[] = []
    for (const { route } of guides) {
      const response = await cluster.fetch(new Request('https://' + hostname + route))
      expect(response.status, route).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      pages.push(await response.text())
    }
    return { pointer, pages }
  }
  async function checkPublished(which: 'original' | 'revised') {
    const receipt = await publish()
    const live = await buyers()
    const { releaseId, storagePrefix } = live.pointer
    expect(live.pointer).toMatchObject({ hostname, tenantId, storagePrefix: 'releases/' + tenantId + '/' + releaseId })
    expect(receipt).toMatchObject({ data: { domainHostname: hostname, releaseId, storagePrefix } })
    for (const [i, guide] of guides.entries()) {
      const html = live.pages[i] ?? ''
      const visible = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/)?.[1]
      expect(visible).toContain(guide[which])
      expect(html).not.toContain(guide[which === 'original' ? 'revised' : 'original'])
      const file = await storage.getObject({ tenantId, path: storagePrefix + guide.route + '/index.html' })
      expect(new TextDecoder().decode(file?.body)).toBe(html)
      expect(editor.getPage(ctx, guide.pageId)).toMatchObject({ status: 'PUBLISHED', draftVersion: which === 'original' ? 1 : 2 })
    }
    return live
  }

  for (const { route, pageId, original } of guides) {
    await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', route, locale: 'en', initialData: article(original) })
  }
  const first = await checkPublished('original')
  for (const { pageId, revised } of guides) {
    editor.setPageToDraft(ctx, pageId)
    const command: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'guide', propKey: 'headline', nextValue: revised }
    const saved = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(saved).toMatchObject({ data: { pageId, draftVersion: 2, status: 'DRAFT', locales: { en: article(revised) } } })
  }
  const drafts = () => guides.map(({ pageId }) => editor.getPage(ctx, pageId))
  const retained = drafts()
  const put = storage.putObject.bind(storage)
  const routes = vi.spyOn(edgeKv, 'putRoute')
  // Do not assume the order of the two guides or a fixed count of preceding assets.
  const staged: string[] = []
  const during: (typeof first)[] = []
  let candidate = ''
  const upload = vi.spyOn(storage, 'putObject').mockImplementation(async (input) => {
    const guide = guides.find((g) => input.path.endsWith(g.route + '/index.html'))
    if (!guide || input.path.includes('/en/')) return put(input)
    const prefix = input.path.slice(0, -(guide.route + '/index.html').length)
    if (!candidate) {
      candidate = prefix
      const stored = await put(input)
      const partial = await storage.getObject({ tenantId, path: input.path })
      expect(new TextDecoder().decode(partial?.body)).toContain(guide.revised)
      staged.push(guide.route)
      return stored
    }
    expect(prefix).toBe(candidate)
    expect(staged).not.toContain(guide.route)
    expect(await storage.getObject({ tenantId, path: input.path })).toBeNull()
    during.push(await buyers())
    throw new AppError('external_unavailable', 'Synthetic storage interruption')
  })

  expect(await publish(503)).toMatchObject({ error: { code: 'external_unavailable' } })
  upload.mockRestore()
  expect(staged).toHaveLength(1)
  expect(during).toStrictEqual([first])
  expect(await buyers()).toStrictEqual(first)
  expect(drafts()).toStrictEqual(retained)
  // The platform name may be reattached to the old release during the attempt.
  for (const [route] of routes.mock.calls) expect(route).toEqual(first.pointer)
  const retried = await checkPublished('revised')
  expect(new Set([first.pointer.storagePrefix, candidate, retried.pointer.storagePrefix]).size).toBe(3)
  for (const [i, guide] of guides.entries()) {
    const previous = await storage.getObject({ tenantId, path: first.pointer.storagePrefix + guide.route + '/index.html' })
    expect(new TextDecoder().decode(previous?.body)).toBe(first.pages[i])
  }
  expect(network).not.toHaveBeenCalled()
})
