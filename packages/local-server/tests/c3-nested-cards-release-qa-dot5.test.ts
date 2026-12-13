// C3-01/02/08/09: use ordinary desktop insertions and the simplified editor command.
// Read the preview and local Worker, not browser layout or a live form submission.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { type ComponentData, coreRegistry, pageDocumentSchema, walkBlocks } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const hostname = 'nested-lamps.sites.neutral-host.test'
const copy = {
  en: {
    prefix: '',
    guide: 'Choose a lamp',
    contact: 'Ask about samples',
    open: 'Read the guide',
    ask: 'Contact sales',
    detail: 'Measure your work surface',
    form: 'Contact us',
  },
  'zh-CN': { prefix: '/zh-CN', guide: '选择灯具', contact: '咨询样品', open: '阅读指南', ask: '联系销售', detail: '测量工作台尺寸', form: '联系我们' },
}
const changed = 'Request a lamp sample'
function cards(locale: Locale, guideId: string, contactId: string): ComponentData {
  const { guide, contact, open, ask } = copy[locale]
  const card = (id: string, headline: string, label: string, pageId: string) => ({
    type: 'CtaBanner',
    props: { id, _v: 1, headline, action: { label, link: { kind: 'page', pageId } } },
  })
  return {
    type: 'Columns',
    props: {
      id: locale + '-choice',
      _v: 1,
      ratio: '1:1',
      stackOrder: 'first',
      first: [card(locale + '-read', guide, open, guideId)],
      second: [card(locale + '-ask', contact, ask, contactId)],
      third: [],
    },
  }
}
function body(html: string, locale: Locale) {
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]
  if (!main) throw Error('Missing main content')
  return main
}
function inspect(html: string, locale: Locale, edited: boolean) {
  const main = body(html, locale)
  const { prefix, guide, contact, open, ask } = copy[locale]
  const sections = [...main.matchAll(/<section\b([^>]*\bclass="block-cta-banner"[^>]*)>([\s\S]*?)<\/section>/g)]
  const links = sections.map(([, attrs = '', card = '']) => {
    const id = attrs.match(/\sid="([^"]+)"/)?.[1]
    const title = card.match(/<h2>([^<]+)<\/h2>/)?.[1]
    const actions = [...card.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
    expect(actions).toHaveLength(1)
    return { id, title, url: actions[0]?.[1], label: actions[0]?.[2] }
  })
  expect(links).toEqual([
    { id: locale + '-read', title: guide, url: prefix + '/selection', label: open },
    { id: locale + '-ask', title: edited && locale === 'en' ? changed : contact, url: prefix + '/contact', label: ask },
  ])
  expect(main.includes(changed)).toBe(edited && locale === 'en')
  expect(main.match(/data-block-id="demo-home-inquiry"/g)).toHaveLength(1)
  return links
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('updates only the English right-hand card and serves both pairs of destinations on explicit republication', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('No external services in this local cluster')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T12:00:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.37'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'cards@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sales-owner',
    tenantName: 'Nested Lamps',
    tenantSlug: 'nested-lamps',
    idempotencyKey: 'register-nested-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'cards' })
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
  const homeId = site.pages.find((p) => p.type === 'HOME')?.id
  const contactId = site.pages.find((p) => p.type === 'CONTACT')?.id
  if (!homeId || !contactId) throw Error('Need both home and contact')
  const pageId = homeId
  const guideId = randomUUID()
  const guide = (title: string) => ({
    root: { props: { title } },
    content: [{ type: 'Hero', props: { id: 'intro', headline: title, media: { kind: 'none' }, align: 'start' } }],
  })
  const document = { schemaVersion: 1, locales: { en: guide(copy.en.detail), 'zh-CN': guide(copy['zh-CN'].detail) } }
  const selection = { type: 'CUSTOM' as const, id: guideId, route: '/selection', document }
  for (const p of [...site.pages, selection]) {
    const { en, 'zh-CN': zh } = pageDocumentSchema.parse(p.document).locales
    if (!en || !zh) throw Error('Both translations are required')
    await rpc('editor.createPage', { pageId: p.id, pageType: p.type, route: p.route, locale: 'en', sourceMode: 'TEMPLATE', initialData: en })
    const saved = editor.autosaveDraft(ctx, { pageId: p.id, expectedVersion: 1, locale: 'zh-CN', pendingData: zh })
    expect(saved).toMatchObject({ saved: true, page: { draftVersion: 2 } })
  }
  async function get(path: string, locale: Locale) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    body(html, locale)
    return html
  }
  async function publish() {
    const reply = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw Error('No published version')
    expect(pointer).toMatchObject({ tenantId, hostname })
    expect(reply).toMatchObject({ data: { domainHostname: hostname, releaseId: pointer.releaseId } })
    return pointer
  }
  const live = await publish()
  const initial = { en: await get('/', 'en'), 'zh-CN': await get('/zh-CN', 'zh-CN') }
  for (const locale of locales) expect(body(initial[locale], locale)).not.toContain('block-cta-banner')
  const { token } = editor.createPreviewLink(ctx)
  async function preview(edited: boolean, version: number) {
    const draft = editor.getPage(ctx, pageId)
    expect(draft.draftVersion).toBe(version)
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    const result = []
    for (const locale of locales) {
      const data = draft.locales[locale]
      if (!data) throw Error('Missing translation')
      const ids: string[] = []
      walkBlocks(
        data,
        (t) => coreRegistry.get(t)?.slots ?? [],
        ({ block }) => ids.push(block.props.id),
      )
      expect(ids).toEqual(['demo-home-hero', locale + '-choice', locale + '-read', locale + '-ask', 'demo-home-inquiry'])
      const previewPath = locale === 'en' ? 'index.html' : 'zh-CN/index.html'
      result.push(inspect(files[previewPath]?.content ?? '', locale, edited))
      expect(await get(copy[locale].prefix || '/', locale)).toBe(initial[locale])
    }
    expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(live)
    return result
  }

  for (const locale of locales) {
    const command: EditorCommand = { kind: 'INSERT_BLOCK', locale, index: 1, block: cards(locale, guideId, contactId) }
    await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
  }
  const before = await preview(false, 4)
  const change: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'en-ask', propKey: 'headline', nextValue: changed }
  await rpc('editor.applyCommand', { pageId, viewportMode: 'MOBILE_SIMPLIFIED', command: change })
  const after = await preview(true, 5)
  editor.undo(ctx, pageId)
  expect(await preview(false, 6)).toEqual(before)
  editor.redo(ctx, pageId)
  expect(await preview(true, 7)).toEqual(after)

  const released = await publish()
  expect(released.releaseId).not.toBe(live.releaseId)
  for (const [i, locale] of locales.entries()) {
    const { prefix, detail, form } = copy[locale]
    const links = inspect(await get(prefix || '/', locale), locale, true)
    expect(links).toEqual(after[i])
    const [read, ask] = links
    if (!read?.url || !ask?.url) throw Error('Both links must be present')
    const selectionPage = body(await get(read.url, locale), locale)
    expect(selectionPage).toContain('<h1>' + detail + '</h1>')
    const contactPage = body(await get(ask.url, locale), locale)
    expect(contactPage).toContain('<h2>' + form + '</h2>')
    expect(contactPage.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
  }
  expect(network).not.toHaveBeenCalled()
})
