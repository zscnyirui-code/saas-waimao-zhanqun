// C3-02 / C3-09: optional announcement visibility is an editor decision, not a change to the inquiry form.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'mobile-notice.sites.neutral-host.test'
const announcement = 'Holiday dispatch dates are available on request'
const headline = 'Workshop lighting'

function home(): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Expected InquiryForm in the core registry')
  return {
    root: { props: { title: 'Lighting catalogue' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline, media: { kind: 'none' }, align: 'start' } },
      { type: 'Announcement', props: { id: 'dispatch', text: announcement, tone: 'notice' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

function checkHome(html: string, visible: boolean) {
  expect(html).toContain(headline)
  expect(html.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
  expect(html.includes(announcement)).toBe(visible)
  expect(html.match(/<aside\b[^>]*id="dispatch"[^>]*>/g) ?? []).toHaveLength(visible ? 1 : 0)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function merchant() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T09:00:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.51'
  const otp = await tenancy.requestLoginOtp({ email: 'notice@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-notice-owner',
    tenantName: 'Notice Lighting',
    tenantSlug: 'notice-lighting',
    idempotencyKey: 'register-notice',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'notice' })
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
      copyright: { en: 'Notice Lighting' },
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
    expect(response.status, procedure + ': ' + (response.ok ? 'success' : JSON.stringify(result))).toBe(200)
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
  function preview(visible: boolean) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    checkHome(files['index.html']?.content ?? '', visible)
  }

  async function buyer(visible: boolean) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    expect(pointer).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    const pages: string[] = []
    for (const route of ['/', '/en']) {
      const response = await cluster.fetch(new Request('https://' + hostname + route))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      checkHome(html, visible)
      pages.push(html)
    }
    expect(network).not.toHaveBeenCalled()
    return { pointer, pages }
  }

  async function publish(visible: boolean) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await buyer(visible)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.pointer?.releaseId } })
    return live
  }

  async function toggle(hidden: boolean) {
    const command: EditorCommand = { kind: 'TOGGLE_BLOCK_HIDDEN', locale: 'en', blockId: 'dispatch', hidden }
    const result = await rpc('editor.applyCommand', { pageId, viewportMode: 'MOBILE_SIMPLIFIED', command })
    expect(result).toMatchObject({ data: { pageId } })
    preview(!hidden)
  }

  preview(true)
  const original = await publish(true)
  return { original, buyer, publish, toggle }
}

it('previews hiding and showing a dispatch notice on mobile without changing the published buyer pages', async () => {
  const { original, buyer, toggle } = await merchant()
  await toggle(true)
  expect(await buyer(true)).toEqual(original)
  await toggle(false)
  expect(await buyer(true)).toEqual(original)
})

it('publishes the mobile visibility decision in both directions and keeps the inquiry form on both buyer routes', async () => {
  const { original, buyer, publish, toggle } = await merchant()
  await toggle(true)
  expect(await buyer(true)).toEqual(original)
  const hidden = await publish(false)
  expect(hidden.pointer?.releaseId).not.toBe(original.pointer?.releaseId)
  await toggle(false)
  expect(await buyer(false)).toEqual(hidden)
  const restored = await publish(true)
  expect(restored.pointer?.releaseId).not.toBe(hidden.pointer?.releaseId)
})
