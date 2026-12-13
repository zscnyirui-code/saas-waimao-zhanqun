// C3-05/08/09 and C7-10. Remove only the separate optional section.
// Check the local, published buyer HTML and its own search index, not web indexing.
import { randomUUID } from 'node:crypto'
import type { SearchIndexDocument } from '@platform/renderer'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { type ComponentData, type PageData, pageDocumentSchema } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'seasonal-lamps.sites.neutral-host.test'
const origin = 'https://' + hostname
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const requiredId = 'demo-contact-inquiry'
const copy = {
  en: { home: '/', path: '/contact', label: 'Contact', title: 'Contact us', campaign: 'Autumn lighting workshop', submit: 'Submit inquiry' },
  'zh-CN': { home: '/zh-CN', path: '/zh-CN/contact', label: '联系我们', title: '联系我们', campaign: '秋季照明选型活动', submit: '提交询盘' },
}

function contact(data: PageData, locale: Locale): PageData {
  const form = data.content.find((b) => b.type === 'InquiryForm' && b.props.id === requiredId)
  if (!form) throw Error('Expected demo contact form')
  const section = (id: string, child: ComponentData): ComponentData => ({
    type: 'Section',
    props: { id, _v: 1, width: 'container', background: 'default', padding: 'normal', children: [child] },
  })
  const content = { blocks: [{ type: 'p', children: [{ text: copy[locale].campaign }] }] }
  const promo = section('seasonal', { type: 'RichText', props: { id: 'notice', _v: 1, width: 'normal', content } })
  return { ...data, content: [promo, section('requests', form)] }
}

function inspect(html: string, index: string, pageId: string, locale: Locale, removed: boolean) {
  const { campaign, path, title, submit } = copy[locale]
  const active = locale !== 'en' || !removed
  const other = locale === 'en' ? 'zh-CN' : 'en'
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  expect(main.includes('id="seasonal"')).toBe(active)
  expect(main.includes(campaign)).toBe(active)
  expect(main).not.toContain(copy[other].campaign)
  expect(main).toContain('<h2>' + title + '</h2>')
  expect(main.match(/data-block-id="demo-contact-inquiry"/g)).toHaveLength(1)
  expect(main).toMatch(/<section\b[^>]*id="requests"[^>]*>[\s\S]*?<section\b[^>]*id="inquiry"/)
  const forms = main.match(/<form\b[^>]*>[\s\S]*?<\/form>/g) ?? []
  expect(forms).toHaveLength(1)
  const form = forms[0] ?? ''
  expect(form).toMatch(/<form\b[^>]*method="post"[^>]*action="\/_api\/inquiry"/)
  for (const field of ['name', 'email', 'message', 'consent']) {
    const tag = (form.match(/<(input|textarea)\b[^>]*>/g) ?? []).filter((t) => t.includes('name="' + field + '"'))
    expect(tag, field).toHaveLength(1)
    expect(tag[0], field).toMatch(/\srequired\b/)
    if (field === 'consent') {
      expect(tag[0]).toContain('type="checkbox"')
      expect(tag[0]).not.toMatch(/\schecked\b/)
    }
  }
  expect(form).toContain('>' + submit + '</button>')
  const records = JSON.parse(index) as SearchIndexDocument[]
  const matches = records.filter((d) => d.id === locale + ':' + pageId || d.route === path)
  expect(matches).toHaveLength(1)
  expect(matches[0]).toMatchObject({ id: locale + ':' + pageId, locale, route: path, excerpt: active ? campaign + ' ' + title : title })
  expect(index.includes(campaign)).toBe(active)
  expect(index).not.toContain(copy[other].campaign)
  return { main, form, entry: matches[0] }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('retires the English workshop on republication without losing the other locale or the required nested contact forms', async () => {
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
  const ip = '192.0.2.47'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'campaign@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sales-owner',
    tenantName: 'Seasonal Lamps',
    tenantSlug: 'seasonal-lamps',
    idempotencyKey: 'register-seasonal-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'campaign' })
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

  const contactId = site.pages.find((p) => p.type === 'CONTACT')?.id
  if (!contactId) throw Error('Missing contact page')
  const pageId = contactId
  const requiredBlockIds = [requiredId]
  for (const p of site.pages) {
    const { en, 'zh-CN': zh } = pageDocumentSchema.parse(p.document).locales
    if (!en || !zh) throw Error('Both translations are required')
    const isContact = p.id === pageId
    await rpc('editor.createPage', {
      pageId: p.id,
      pageType: p.type,
      route: p.route,
      locale: 'en',
      sourceMode: 'TEMPLATE',
      initialData: isContact ? contact(en, 'en') : en,
      requiredBlockIds: isContact ? requiredBlockIds : [],
    })
    const saved = editor.autosaveDraft(ctx, { pageId: p.id, expectedVersion: 1, locale: 'zh-CN', pendingData: isContact ? contact(zh, 'zh-CN') : zh })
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
  async function published(removed: boolean) {
    const result = []
    for (const locale of locales) {
      const { home, label, path } = copy[locale]
      const front = await get(home, 'text/html')
      const nav = front.match(/<nav\b[^>]*aria-label="Primary navigation"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
      const links = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].filter((m) => m[2] === label)
      expect(links).toHaveLength(1)
      const href = links[0]?.[1]
      if (!href) throw Error('No contact link in the main menu')
      expect(href).toBe(path)
      const html = await get(href, 'text/html')
      const index = await get('/search-index.' + locale + '.json', 'application/json')
      result.push({ html, index, surface: inspect(html, index, pageId, locale, removed) })
    }
    return result
  }

  const live = await publish()
  const original = await published(false)
  editor.setPageToDraft(ctx, pageId)
  const { token } = editor.createPreviewLink(ctx)
  async function checkDraft(version: number, removed: boolean) {
    const record = editor.getPage(ctx, pageId)
    expect(record).toMatchObject({ draftVersion: version, requiredBlockIds })
    expect(record.locales.en?.content.map((b) => b.props.id)).toEqual(removed ? ['requests'] : ['seasonal', 'requests'])
    expect(record.locales['zh-CN']?.content.map((b) => b.props.id)).toEqual(['seasonal', 'requests'])
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    const previews = locales.map((locale) =>
      inspect(
        files[copy[locale].path.slice(1) + '/index.html']?.content ?? '',
        files['search-index.' + locale + '.json']?.content ?? '',
        pageId,
        locale,
        removed,
      ),
    )
    expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(live)
    expect(await published(false)).toEqual(original)
    return previews
  }
  const command = { kind: 'DELETE_BLOCK', locale: 'en', blockId: 'seasonal' }
  await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
  const updated = await checkDraft(3, true)
  editor.undo(ctx, pageId)
  expect(await checkDraft(4, false)).toEqual(original.map((r) => r.surface))
  editor.redo(ctx, pageId)
  expect(await checkDraft(5, true)).toEqual(updated)

  const newRelease = await publish()
  expect(newRelease.releaseId).not.toBe(live.releaseId)
  const latest = await published(true)
  expect(latest.map((r) => r.surface)).toEqual(updated)
  expect(latest.map((r) => r.surface.form)).toEqual(original.map((r) => r.surface.form))
  expect(latest[1]?.surface).toEqual(original[1]?.surface)
  expect(network).not.toHaveBeenCalled()
})
