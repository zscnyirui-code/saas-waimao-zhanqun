// C3-01/02/08/09: follow actual block text and the one required inquiry form through local preview and release.
// No drag events, browser layout, form submission, external publication or CDN are simulated.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { type ComponentData, coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'layout-lighting.sites.neutral-host.test'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const copy = {
  en: {
    hero: 'Lighting for workbenches',
    size: 'Measure the bench width',
    mounting: 'Choose a mounting bracket',
    samples: 'Ask about sample delivery',
    contact: 'Request a lighting quote',
  },
  'zh-CN': {
    hero: '工作台照明方案',
    size: '测量工作台宽度',
    mounting: '选择安装支架',
    samples: '了解样品寄送方式',
    contact: '申请灯具报价',
  },
}
const order = {
  original: ['hero', 'size', 'mounting', 'contact'],
  appended: ['hero', 'size', 'mounting', 'contact', 'samples'],
  first: ['samples', 'hero', 'size', 'mounting', 'contact'],
  down: ['hero', 'samples', 'size', 'mounting', 'contact'],
  final: ['hero', 'samples', 'mounting', 'size', 'contact'],
} as const
type Stage = keyof typeof order

function paragraph(id: 'size' | 'mounting' | 'samples', locale: Locale): ComponentData {
  const text = copy[locale][id]
  return { type: 'RichText', props: { id, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }
}

function home(locale: Locale): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing inquiry form')
  return {
    root: { props: { title: copy[locale].hero } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: copy[locale].hero, media: { kind: 'none' }, align: 'start' } },
      paragraph('size', locale),
      paragraph('mounting', locale),
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title: copy[locale].contact } },
    ],
  }
}

function checkHome(html: string, locale: Locale, stage: Stage) {
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  const sections = [...main.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/g)]
  expect(sections, locale + ' ' + stage).toHaveLength(order[stage].length)
  for (const [index, id] of order[stage].entries()) {
    expect(sections[index]?.[1], locale + ' ' + id).toContain('>' + copy[locale][id] + '<')
  }
  expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
  expect(main.includes(copy[locale].samples)).toBe(stage !== 'original')
  for (const text of Object.values(copy[locale === 'en' ? 'zh-CN' : 'en'])) expect(main).not.toContain(text)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('shows desktop and mobile edits in each language preview without reordering the published home until a separate release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:20:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.75'
  const otp = await tenancy.requestLoginOtp({ email: 'layout@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-layout-owner',
    tenantName: 'Layout Lighting',
    tenantSlug: 'layout-lighting',
    idempotencyKey: 'register-layout',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'layout' })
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
      copyright: { en: 'Layout Lighting', 'zh-CN': '车间照明' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'contact@example.test' },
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
  const stages: Record<Locale, Stage> = { en: 'original', 'zh-CN': 'original' }
  function preview(version: number) {
    const draft = editor.getPage(ctx, pageId)
    expect(draft.draftVersion).toBe(version)
    expect(draft.requiredBlockIds).toEqual(['contact'])
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    for (const lang of locales) {
      expect(draft.locales[lang]?.content.map((block) => block.props.id)).toEqual(order[stages[lang]])
      checkHome(files[lang === 'en' ? 'index.html' : 'zh-CN/index.html']?.content ?? '', lang, stages[lang])
    }
  }

  async function readRelease(stage: Stage) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('Missing in-process release')
    expect(pointer).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    const pages: string[] = []
    for (const [path, lang] of [
      ['/', 'en'],
      ['/en', 'en'],
      ['/zh-CN', 'zh-CN'],
    ] as const) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const html = await response.text()
      checkHome(html, lang, stage)
      pages.push(html)
    }
    expect(pages[0]).toBe(pages[1])
    return { pointer, pages }
  }

  async function publish(stage: Stage) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const current = await readRelease(stage)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: current.pointer.releaseId } })
    return current
  }

  let version = 2
  preview(version)
  const original = await publish('original')
  async function checkDraft(locale: Locale, stage: Stage) {
    stages[locale] = stage
    version += 1
    preview(version)
    expect(await readRelease('original')).toEqual(original)
  }

  async function edit(command: EditorCommand & { locale: Locale }, stage: Stage) {
    const viewportMode = command.kind === 'MOVE_BLOCK_STEP' ? 'MOBILE_SIMPLIFIED' : 'DESKTOP'
    const edited = await rpc('editor.applyCommand', { pageId, viewportMode, command })
    expect(edited).toMatchObject({ data: { pageId, draftVersion: version + 1 } })
    await checkDraft(command.locale, stage)
  }

  // Each translation has its own copy. Moving the English blocks must not silently reorder the Chinese draft.
  for (const locale of locales) {
    await edit({ kind: 'INSERT_BLOCK', locale, index: 4, block: paragraph('samples', locale) }, 'appended')
    await edit({ kind: 'REORDER_BLOCK_DRAG', locale, fromIndex: 4, toIndex: 0 }, 'first')
    await edit({ kind: 'MOVE_BLOCK_STEP', locale, blockId: 'samples', direction: 'DOWN' }, 'down')
    await edit({ kind: 'MOVE_BLOCK_STEP', locale, blockId: 'mounting', direction: 'UP' }, 'final')
    editor.undo(ctx, pageId)
    await checkDraft(locale, 'down')
    editor.redo(ctx, pageId)
    await checkDraft(locale, 'final')
  }
  const updated = await publish('final')
  expect(updated.pointer.releaseId).not.toBe(original.pointer.releaseId)
  expect(network).not.toHaveBeenCalled()
})
