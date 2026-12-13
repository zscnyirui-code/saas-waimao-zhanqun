// C3-06/09/10, C7-03. Use the editor's own page-copy operation and tracked
// local publisher. A copied introduction is a new page, not an alias.
import { randomUUID } from 'node:crypto'
import type { SearchIndexDocument } from '@platform/renderer'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { type PageData, pageDocumentSchema } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'gallery-lamps.sites.neutral-host.test'
const origin = 'https://' + hostname
const languages = ['en', 'zh-CN'] as const
type Language = (typeof languages)[number]
type View = 'about' | 'showroom'
const copy = {
  en: {
    prefix: '',
    ask: 'Ask our team',
    label: 'Contact the studio',
    submit: 'Submit inquiry',
    about: { title: 'Our workshop', text: 'Meet the people assembling our lamps.' },
    showroom: { title: 'Visit our showroom', text: 'Compare pendant lights in the gallery.' },
  },
  'zh-CN': {
    prefix: '/zh-CN',
    ask: '咨询团队',
    label: '联系工作室',
    submit: '提交询盘',
    about: { title: '我们的工坊', text: '认识组装灯具的工匠。' },
    showroom: { title: '参观我们的展厅', text: '在展厅对比不同款式的吊灯。' },
  },
}

function about(lang: Language, contactId: string): PageData {
  const {
    about: { title, text },
    ask,
    label,
  } = copy[lang]
  return {
    root: { props: { title } },
    content: [
      { type: 'Hero', props: { id: 'intro', _v: 1, headline: title, subheadline: text, media: { kind: 'none' }, align: 'start' } },
      { type: 'CtaBanner', props: { id: 'ask', _v: 1, headline: ask, action: { label, link: { kind: 'page', pageId: contactId } } } },
    ],
  }
}

function inspect(html: string, lang: Language, view: View) {
  const words = copy[lang]
  const { title, text } = words[view]
  expect(html).toContain('<html lang="' + lang + '"')
  expect(html).toContain('<title>' + title)
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  expect(main).toContain('<h1>' + title + '</h1>')
  expect(main).toContain('<p class="subheadline">' + text + '</p>')
  expect(main).not.toContain(words[view === 'about' ? 'showroom' : 'about'].text)
  const banner = main.match(/<section\b[^>]*\bid="ask"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
  expect(banner).toContain('<h2>' + words.ask + '</h2>')
  const buttons = [...banner.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
  expect(buttons.map((m) => m.slice(1))).toEqual([[words.prefix + '/contact', words.label]])
  const href = buttons[0]?.[1]
  if (!href) throw Error('Contact link missing')
  return { main, href }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('copies a published About page into a separate bilingual showroom while preserving each contact destination', async () => {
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
  const otp = await tenancy.requestLoginOtp({ ip, email: 'showroom@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sales-owner',
    tenantName: 'Gallery Lamps',
    tenantSlug: 'gallery-lamps',
    idempotencyKey: 'register-gallery-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'showroom' })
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
  const site = buildDemoSiteSpec()
  editor.seedSiteSettings(ctx, site.settings)

  for (const p of site.pages) {
    const { en, 'zh-CN': zh } = pageDocumentSchema.parse(p.document).locales
    if (!en || !zh) throw Error('Missing bilingual fixture')
    await rpc('editor.createPage', { pageId: p.id, pageType: p.type, route: p.route, locale: 'en', sourceMode: 'TEMPLATE', initialData: en })
    const saved = editor.autosaveDraft(ctx, { pageId: p.id, expectedVersion: 1, locale: 'zh-CN', pendingData: zh })
    expect(saved).toMatchObject({ saved: true, page: { draftVersion: 2 } })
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

  const contactId = site.pages.find((p) => p.type === 'CONTACT')?.id
  if (!contactId) throw Error('Missing contact page')
  const sourceId = randomUUID()
  await rpc('editor.createPage', {
    pageId: sourceId,
    pageType: 'ABOUT',
    route: '/about',
    locale: 'en',
    sourceMode: 'TEMPLATE',
    initialData: about('en', contactId),
  })
  expect(editor.autosaveDraft(ctx, { pageId: sourceId, locale: 'zh-CN', expectedVersion: 1, pendingData: about('zh-CN', contactId) })).toMatchObject({
    saved: true,
    page: { draftVersion: 2 },
  })
  const first = await publish()
  const source = editor.getPage(ctx, sourceId)
  expect(source).toMatchObject({ pageType: 'ABOUT', status: 'PUBLISHED', route: '/about', hasEverPublished: true })

  async function lookup(lang: Language) {
    return JSON.parse(await get('/search-index.' + lang + '.json', 'application/json')) as SearchIndexDocument[]
  }

  async function follow(records: SearchIndexDocument[], lang: Language, view: View, id: string) {
    const { prefix, submit } = copy[lang]
    const { title, text } = copy[lang][view]
    const path = prefix + '/' + view
    const hits = records.filter((d) => d.id === lang + ':' + id || d.route === path || d.title === title)
    expect(hits).toHaveLength(1)
    const hit = hits[0]
    if (!hit) throw Error('No indexed page for ' + path)
    expect(hit).toMatchObject({ route: path, id: lang + ':' + id, locale: lang, title })
    expect(hit.excerpt).toContain(text)
    const html = await get(hit.route, 'text/html')
    expect(html).toContain('rel="canonical" href="' + origin + path + '"')
    const { main, href } = inspect(html, lang, view)
    const contact = await get(href, 'text/html')
    expect(contact).toContain('<html lang="' + lang + '"')
    const form = contact.match(/<form\b[^>]*action="\/_api\/inquiry"[^>]*>[\s\S]*?<\/form>/)?.[0] ?? ''
    expect(form).toContain('>' + submit + '</button>')
    return { hit, html, main, form }
  }
  async function originalOnly() {
    expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)
    const results = []
    for (const lang of languages) {
      const records = await lookup(lang)
      const { prefix, showroom } = copy[lang]
      expect(records.some((d) => d.route === prefix + '/showroom' || d.title === showroom.title)).toBe(false)
      results.push({ records, sourcePage: await follow(records, lang, 'about', sourceId) })
      const missing = await cluster.fetch(new Request(origin + prefix + '/showroom'))
      expect(missing.status).toBe(404)
    }
    return results
  }
  const baseline = await originalOnly()
  const clone = editor.duplicatePage(ctx, sourceId, '/showroom')
  const copyId = clone.pageId
  expect(copyId).not.toBe(sourceId)
  expect(clone).toMatchObject({ pageType: 'CUSTOM', status: 'DRAFT', route: '/showroom', draftVersion: 1, hasEverPublished: false })
  expect(clone.locales).toEqual(source.locales)

  // Change the title and intro on the actual copy. Do not rebuild its CTA.
  for (const [index, lang] of languages.entries()) {
    const draft = structuredClone(clone.locales[lang])
    const hero = draft?.content.find((b) => b.props.id === 'intro')
    if (!draft || !hero) throw Error('Missing copied intro')
    const { title, text } = copy[lang].showroom
    draft.root.props.title = title
    hero.props.headline = title
    hero.props.subheadline = text
    const saved = editor.autosaveDraft(ctx, { pageId: copyId, locale: lang, expectedVersion: index + 1, pendingData: draft })
    expect(saved).toMatchObject({ saved: true, page: { pageId: copyId, draftVersion: index + 2 } })
    expect(editor.getPage(ctx, copyId).locales[lang]?.content[1]).toEqual(source.locales[lang]?.content[1])
  }
  expect(editor.getPage(ctx, sourceId)).toEqual(source)
  const { token } = editor.createPreviewLink(ctx)
  const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
  function preview(lang: Language, view: View) {
    const key = (copy[lang].prefix + '/' + view + '/index.html').slice(1)
    return inspect(files[key]?.content ?? '', lang, view).main
  }
  const previews = languages.map((lang) => ({ original: preview(lang, 'about'), copy: preview(lang, 'showroom') }))
  expect(await originalOnly()).toEqual(baseline)

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  expect(editor.getPage(ctx, copyId)).toMatchObject({ status: 'PUBLISHED', hasEverPublished: true, draftVersion: 3 })
  expect(editor.getPage(ctx, sourceId)).toEqual(source)
  for (const [i, lang] of languages.entries()) {
    const records = await lookup(lang)
    const company = await follow(records, lang, 'about', sourceId)
    const showroom = await follow(records, lang, 'showroom', copyId)
    expect(company).toEqual(baseline[i]?.sourcePage)
    expect(records.filter((d) => d.id !== lang + ':' + copyId)).toEqual(baseline[i]?.records)
    expect(company.main).toBe(previews[i]?.original)
    expect(showroom.main).toBe(previews[i]?.copy)
    expect(showroom.form).toBe(company.form)
  }
  expect(network).not.toHaveBeenCalled()
})
