// C5-01/09 and C7-10. Follow static index → project cards → details on the local Worker.
// Fictional installations, no customer claims, browser search, third-party service or public site.
import { randomUUID } from 'node:crypto'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'project-showcase.sites.neutral-host.test'
const origin = 'https://' + hostname
const languages = ['en', 'zh-CN', 'zh-TW'] as const
type Language = (typeof languages)[number]
type Project = 'bench' | 'dock'
const words = {
  en: {
    heading: 'Sample projects',
    bench: { title: 'Assembly bench', summary: 'Local task lighting', detail: 'A suspended strip above the workbench.' },
    dock: { title: 'Loading dock', summary: 'Warehouse floodlights', detail: 'Two floodlights face the loading bays.' },
  },
  'zh-CN': {
    heading: '照明案例',
    bench: { title: '装配工位', summary: '局部照明', detail: '工作台上方悬挂条形灯。' },
    dock: { title: '卸货月台', summary: '仓库投光灯', detail: '两盏投光灯朝向卸货区。' },
  },
  'zh-TW': {
    heading: '應用實例',
    bench: { title: '組裝作業檯', summary: '檯面補光', detail: '作業檯上方設置長條吊燈。' },
    dock: { title: '裝卸貨區', summary: '倉儲照明', detail: '兩盞投射燈照亮貨車停靠區。' },
  },
}
const revision = '貨車停靠區投射照明'
const projects = ['bench', 'dock'] as const
const paths = { bench: '/projects/workbench', dock: '/projects/loading-bay' }

function detailPage(project: Project, lang: Language): PageData {
  const { title, detail } = words[lang][project]
  return {
    root: { props: { title } },
    content: [{ type: 'Hero', props: { id: 'project', _v: 1, headline: title, subheadline: detail, align: 'start', media: { kind: 'none' } } }],
  }
}

function casePage(ids: Record<Project, string>, lang: Language, edited = false): PageData {
  const { heading } = words[lang]
  const order = edited ? [...projects].reverse() : projects
  const items = order.map((project) => ({
    title: words[lang][project].title,
    summary: edited && project === 'dock' ? revision : words[lang][project].summary,
    results: [],
    link: { kind: 'page', pageId: ids[project] },
  }))
  return { root: { props: { title: heading } }, content: [{ type: 'CaseStudies', props: { id: 'showcase', _v: 1, title: heading, items } }] }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps each indexed summary attached to the correct local case and detail after a Traditional Chinese reorder', async () => {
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
  const otp = await tenancy.requestLoginOtp({ ip, email: 'projects@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'project-owner',
    tenantName: 'Project Lighting',
    tenantSlug: 'project-showcase',
    idempotencyKey: 'register-project-showcase',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'projects' })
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

  const listing = randomUUID()
  const ids = { bench: randomUUID(), dock: randomUUID() }
  async function createPage(pageId: string, route: string, content: (lang: Language) => PageData) {
    const result = await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', sourceMode: 'TEMPLATE', route, locale: 'en', initialData: content('en') })
    expect(result).toMatchObject({ data: { pageId, draftVersion: 1 } })
    for (const [locale, expectedVersion] of [
      ['zh-CN', 1],
      ['zh-TW', 2],
    ] as const) {
      const saved = editor.autosaveDraft(ctx, { pageId, locale, expectedVersion, pendingData: content(locale) })
      expect(saved).toMatchObject({ saved: true, page: { pageId, draftVersion: expectedVersion + 1 } })
    }
  }
  for (const project of projects) await createPage(ids[project], paths[project], (lang) => detailPage(project, lang))
  await createPage(listing, '/projects', (lang) => casePage(ids, lang))

  async function inspect(lang: Language, updated: boolean) {
    const prefix = lang === 'en' ? '' : '/' + lang
    const docs = JSON.parse(await get('/search-index.' + lang + '.json', 'application/json')) as SearchIndexDocument[]
    function find(pageId: string) {
      const entries = docs.filter((doc) => doc.id === lang + ':' + pageId)
      expect(entries).toHaveLength(1)
      const entry = entries[0]
      if (!entry) throw Error('Missing project index entry')
      expect(entry.locale).toBe(lang)
      return entry
    }
    const entry = find(listing)
    const { heading, bench, dock } = words[lang]
    const revised = lang === 'zh-TW' && updated
    const expected: readonly Project[] = revised ? ['dock', 'bench'] : ['bench', 'dock']
    const excerpt = revised ? [heading, dock.title, revision, bench.title, bench.summary] : [heading, bench.title, bench.summary, dock.title, dock.summary]
    expect(entry).toMatchObject({ route: prefix + '/projects', title: heading, excerpt: excerpt.join(' ') })
    if (lang === 'zh-TW') {
      expect(entry.keywords).toContain(revised ? revision : dock.summary)
      expect(entry.keywords).not.toContain(revised ? dock.summary : revision)
    }
    const html = await get(entry.route, 'text/html')
    expect(html).toContain('<html lang="' + lang + '"')
    expect(html).toContain('<h2>' + heading + '</h2>')
    const cards = [...html.matchAll(/<article\b[^>]*\bclass="case-item\b[^"]*"[^>]*>([\s\S]*?)<\/article>/g)]
    expect(cards).toHaveLength(2)
    const details: Record<string, string> = {}
    for (const [index, project] of expected.entries()) {
      const card = cards[index]?.[1] ?? ''
      const wordsForCard = words[lang][project]
      const summary = revised && project === 'dock' ? revision : wordsForCard.summary
      expect(card.match(/<h3>([^<]+)<\/h3>/)?.[1]).toBe(wordsForCard.title)
      expect(card.match(/<p>([^<]+)<\/p>/)?.[1]).toBe(summary)
      const links = [...card.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)]
      expect(links).toHaveLength(1)
      const href = links[0]?.[1]
      if (!href) throw Error('Missing case detail link')
      expect(href).toBe(prefix + paths[project])
      expect(find(ids[project])).toMatchObject({ route: href, title: wordsForCard.title })
      const detail = await get(href, 'text/html')
      expect(detail).toContain('<html lang="' + lang + '"')
      expect(detail).toContain('<h1>' + wordsForCard.title + '</h1>')
      expect(detail).toContain('<p class="subheadline">' + wordsForCard.detail + '</p>')
      expect(detail).not.toContain(words[lang][project === 'bench' ? 'dock' : 'bench'].detail)
      details[project] = detail
    }
    return { entry, html, details }
  }
  const first = await publish()
  const before = new Map<Language, Awaited<ReturnType<typeof inspect>>>()
  for (const lang of languages) before.set(lang, await inspect(lang, false))
  editor.setPageToDraft(ctx, listing)
  const saved = editor.autosaveDraft(ctx, { pageId: listing, locale: 'zh-TW', expectedVersion: 3, pendingData: casePage(ids, 'zh-TW', true) })
  expect(saved).toMatchObject({ saved: true, page: { pageId: listing, draftVersion: 4 } })
  expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)
  for (const lang of languages) expect(await inspect(lang, false)).toEqual(before.get(lang))
  const live = await publish()
  expect(live.releaseId).not.toBe(first.releaseId)
  for (const lang of languages) {
    const after = await inspect(lang, true)
    if (lang !== 'zh-TW') expect(after).toEqual(before.get(lang))
    else {
      expect(after.details).toEqual(before.get(lang)?.details)
      expect(after.html).not.toContain(words['zh-TW'].dock.summary)
      expect(after.html).toContain(revision)
    }
  }
  expect(network).not.toHaveBeenCalled()
})
