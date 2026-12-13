// C1-01/05/06, D1-01: inspect only the rendered contact destinations. Do not follow links or submit a form.
// Explicit site settings in the local editor, not a test of the admin settings UI or click tracking.
import { randomUUID } from 'node:crypto'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'chat-lighting.sites.neutral-host.test'
const email = 'sales@example.test'
// Fictional numbers in the reserved 555-01xx range.
const first = '+12025550104'
const second = '+12025550177'
type Recipient = typeof first | typeof second | null
const copy = {
  en: { label: 'Ask about samples', message: 'Could I order samples A+B & C? Kit #42', title: 'Request a sample quote' },
  'zh-CN': { label: '咨询样品', message: '请问 A+B 与 C 组合装 #42 可以寄样吗？', title: '申请样品报价' },
}
type Locale = keyof typeof copy
const contact = (recipient: Recipient) => (recipient ? { email, whatsapp: recipient } : { email })

function home(locale: Locale): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing inquiry form')
  const { label, message, title } = copy[locale]
  return {
    root: { props: { title } },
    content: [
      { type: 'WhatsAppButton', props: { id: 'samples', label, position: 'inline', prefillMessage: message } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title } },
    ],
  }
}

function checkHome(html: string, locale: Locale, recipient: Recipient) {
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? ''
  expect(footer).toContain(email)
  const { label, message, title } = copy[locale]
  const anchors = [...main.matchAll(/<a\b[^>]*\shref="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
  const matching = anchors.filter(([, , text]) => text === label)
  expect(matching).toHaveLength(1)
  const href = matching[0]?.[1]?.replaceAll('&amp;', '&')
  if (!href) throw new Error('Missing sample inquiry destination')

  // An exact fragment alone is not useful if its target is absent or does not contain the form.
  expect(html.match(/\sid="inquiry"/g)).toHaveLength(1)
  const target = main.match(/<section\b[^>]*\sid="inquiry"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
  expect(target).toContain('>' + title + '<')
  expect(target).toMatch(/<form\b[^>]*action="\/_api\/inquiry"/)
  expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)

  const chatLinks = html.match(/\shref="https:\/\/wa\.me\/[^"]+"/g) ?? []
  if (!recipient) {
    expect(href).toBe('#inquiry')
    expect(chatLinks).toHaveLength(0)
    return
  }
  expect(chatLinks).toHaveLength(1)
  const url = new URL(href)
  expect(url.origin + url.pathname).toBe('https://wa.me/' + recipient.slice(1))
  expect([...url.searchParams]).toEqual([['text', message]])
  expect(url.hash).toBe('')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('retires the old chat recipient on publication, keeps a working inquiry anchor and publishes the new number in both languages', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:50:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.78'
  const otp = await tenancy.requestLoginOtp({ email: 'chat@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-chat-owner',
    tenantName: 'Chat Lighting',
    tenantSlug: 'chat-lighting',
    idempotencyKey: 'register-chat',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'chat' })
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
    locales: ['en', 'zh-CN'],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询价' } } },
    footer: {
      columns: [],
      legal: { privacyPageId, termsPageId },
      copyright: { en: 'Chat Lighting', 'zh-CN': '车间照明' },
      social: [],
      aiNotice: false,
    },
    contact: contact(first),
    seo: { titleTemplate: { en: '%s', 'zh-CN': '%s' }, defaultDescription: { en: 'Lighting', 'zh-CN': '照明' } },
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
    initialData: home('en'),
    requiredBlockIds: ['contact'],
  })
  const saved = editor.autosaveDraft(ctx, { pageId, locale: 'zh-CN', expectedVersion: 1, pendingData: home('zh-CN') })
  expect(saved).toMatchObject({ saved: true, page: { draftVersion: 2 } })
  const { token } = editor.createPreviewLink(ctx)
  const savedPage = editor.getPage(ctx, pageId)
  function preview(recipient: Recipient) {
    expect(editor.getSiteSettings(ctx).contact).toEqual(contact(recipient))
    expect(editor.getPage(ctx, pageId).locales).toStrictEqual(savedPage.locales)
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    checkHome(files['index.html']?.content ?? '', 'en', recipient)
    checkHome(files['zh-CN/index.html']?.content ?? '', 'zh-CN', recipient)
  }

  async function buyer(recipient: Recipient) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('Expected a local release')
    expect(pointer).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    const pages: string[] = []
    for (const [path, locale] of [
      ['/', 'en'],
      ['/en', 'en'],
      ['/zh-CN', 'zh-CN'],
    ] as const) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const html = await response.text()
      checkHome(html, locale, recipient)
      pages.push(html)
    }
    expect(pages[0]).toBe(pages[1])
    return { pointer, pages }
  }

  async function publish(recipient: Recipient) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const current = await buyer(recipient)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: current.pointer.releaseId } })
    return current
  }

  preview(first)
  const original = await publish(first)
  editor.seedSiteSettings(ctx, { ...editor.getSiteSettings(ctx), contact: contact(null) })
  preview(null)
  expect(await buyer(first)).toEqual(original)
  const fallback = await publish(null)
  editor.seedSiteSettings(ctx, { ...editor.getSiteSettings(ctx), contact: contact(second) })
  preview(second)
  expect(await buyer(null)).toEqual(fallback)
  const rerouted = await publish(second)
  expect(new Set([original, fallback, rerouted].map((release) => release.pointer.releaseId)).size).toBe(3)
  expect(network).not.toHaveBeenCalled()
})
