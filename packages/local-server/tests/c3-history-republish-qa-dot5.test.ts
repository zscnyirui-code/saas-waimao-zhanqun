// C3-08/09: restoring a never-published draft is not a rollback of a live release.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'history.sites.neutral-host.test'
const first = 'Workshop lighting'
const intermediate = 'Studio lighting'
const latest = 'Warehouse lighting'

function home(): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Expected InquiryForm in the core registry')
  return {
    root: { props: { title: 'Lighting catalogue' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: first, media: { kind: 'none' }, align: 'start' } },

      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

function checkHome(html: string, headline: string) {
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  expect(main.match(/<h1>[^<]*<\/h1>/g)).toEqual(['<h1>' + headline + '</h1>'])
  for (const other of [first, intermediate, latest]) {
    if (other !== headline) expect(main).not.toContain(other)
  }
  expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps a restored intermediate edit off both buyer routes until the merchant publishes it separately', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:00:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.51'
  const otp = await tenancy.requestLoginOtp({ email: 'history@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-history-owner',
    tenantName: 'History Lighting',
    tenantSlug: 'history-lighting',
    idempotencyKey: 'register-history',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'history' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en'],
    header: { logo: null, nav: [], languageSwitcher: false, inquiryButton: { enabled: true, label: { en: 'Inquiry' } } },
    footer: {
      columns: [],
      legal: { privacyPageId, termsPageId },
      copyright: { en: 'History Lighting' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'contact@example.test' },
    seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Lighting' } },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const) {
    editor.createPage(ctx, {
      pageId,
      pageType,
      route,
      sourceMode: 'TEMPLATE',
      locale: 'en',
      initialData: {
        root: { props: { title } },
        content: [{ type: 'RichText', props: { id: 'copy', content: { blocks: [{ type: 'p', children: [{ text: title }] }] }, width: 'normal' } }],
      },
    })
  }

  async function rpc(procedure: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, procedure).toBe(200)
    expect(result).toMatchObject({ ok: true })
    return result
  }

  const pageId = randomUUID()
  await rpc('editor.createPage', {
    pageId,
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: home(),
    requiredBlockIds: ['contact'],
  })
  const { token } = editor.createPreviewLink(ctx)
  function preview(expected: string) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    checkHome(files['index.html']?.content ?? '', expected)
  }

  async function buyer(expected: string) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('No published release')
    expect(pointer).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    const pages: string[] = []
    for (const route of ['/', '/en']) {
      const response = await cluster.fetch(new Request('https://' + hostname + route))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      checkHome(html, expected)
      pages.push(html)
    }
    return { pointer, pages }
  }

  async function publish(expected: string) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await buyer(expected)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.pointer.releaseId } })
    return live
  }

  async function rename(nextValue: string, draftVersion: number) {
    const command: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'hero', propKey: 'headline', nextValue }
    const result = await rpc('editor.applyCommand', { pageId, viewportMode: 'MOBILE_SIMPLIFIED', command })
    expect(result).toMatchObject({ data: { pageId, draftVersion } })
    preview(nextValue)
  }

  preview(first)
  const original = await publish(first)
  await rename(intermediate, 2)
  const unpublished = editor.getPage(ctx, pageId)
  expect(await buyer(first)).toEqual(original)
  // A repeated command gets its own version, but not its own undo step.
  await rename(intermediate, 3)
  expect(await buyer(first)).toEqual(original)
  expect(editor.undo(ctx, pageId).draftVersion).toBe(4)
  preview(first)
  expect(await buyer(first)).toEqual(original)
  // Reapplying the original value must not consume the pending redo.
  await rename(first, 5)
  expect(await buyer(first)).toEqual(original)
  expect(editor.redo(ctx, pageId)).toMatchObject({ draftVersion: 6, locales: unpublished.locales })
  preview(intermediate)
  expect(await buyer(first)).toEqual(original)

  await rename(latest, 7)
  expect(await buyer(first)).toEqual(original)
  const current = await publish(latest)
  expect(current.pointer.releaseId).not.toBe(original.pointer.releaseId)

  const before = editor.listVersions(ctx, pageId)
  expect(before.map((snapshot) => snapshot.version)).toEqual([1, 2, 3, 4, 5, 6, 7])
  const restored = editor.restoreVersion(ctx, pageId, unpublished.draftVersion)
  expect(restored.draftVersion).toBe(8)
  expect(restored.locales).toStrictEqual(unpublished.locales)
  const after = editor.listVersions(ctx, pageId)
  expect(after).toHaveLength(before.length + 1)
  expect(after.slice(0, -1)).toStrictEqual(before)
  expect(after.at(-1)).toMatchObject({ version: 8, savedByUserId: userId, locales: unpublished.locales })
  const noStructuralChange = { addedBlockIds: [], removedBlockIds: [] }
  expect(editor.diffVersions(ctx, pageId, 2, 8, 'en')).toMatchObject({ ...noStructuralChange, modifiedBlockIds: [] })
  expect(editor.diffVersions(ctx, pageId, 7, 8, 'en')).toMatchObject({ ...noStructuralChange, modifiedBlockIds: ['hero'] })
  preview(intermediate)
  expect(await buyer(latest)).toEqual(current)
  const republished = await publish(intermediate)
  expect([original.pointer.releaseId, current.pointer.releaseId]).not.toContain(republished.pointer.releaseId)
  expect(network).not.toHaveBeenCalled()
})
