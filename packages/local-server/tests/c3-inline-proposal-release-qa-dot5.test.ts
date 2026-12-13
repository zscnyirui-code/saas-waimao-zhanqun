// C3-08/14/15: exercise the local editor's deterministic SHORTEN proposal, not an external model.
// Proposal and history use the editor API. Publishing is a separate merchant RPC, followed by Worker reads.
import { randomUUID } from 'node:crypto'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'studio-lamps.sites.neutral-host.test'
const original = 'Explore Workbench Lighting'
const shortened = 'Workbench Lighting'
const translation = '探索工作台照明方案'
type Locale = 'en' | 'zh-CN'

function home(locale: Locale, headline = original): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing inquiry form')
  const english = locale === 'en'
  return {
    root: { props: { title: english ? 'Workshop lamps' : '车间灯具' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: english ? headline : translation, media: { kind: 'none' }, align: 'start' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title: english ? 'Request samples' : '索取样品' } },
    ],
  }
}

function checkHome(html: string, locale: Locale, english: string) {
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  // Match the entire heading: the shorter proposal is a substring of the original.
  expect([...main.matchAll(/<h1\b[^>]*>([^<]*)<\/h1>/g)].map((match) => match[1])).toStrictEqual([locale === 'en' ? english : translation])
  expect(main).toContain(locale === 'en' ? '>Request samples<' : '>索取样品<')
  expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps an inline shortening proposal out of the page until accepted and off the buyer site until republished', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:58:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.83'
  const otp = await tenancy.requestLoginOtp({ email: 'inline@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-inline-owner',
    tenantName: 'Studio Lamps',
    tenantSlug: 'studio-lamps',
    idempotencyKey: 'register-inline',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'inline' })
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
      copyright: { en: 'Studio Lamps', 'zh-CN': '车间照明' },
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

  function checkDraft(version: number, english: string) {
    const draft = editor.getPage(ctx, pageId)
    expect(draft.draftVersion).toBe(version)
    expect(draft.requiredBlockIds).toEqual(['contact'])
    expect(draft.staleLocales).toStrictEqual(english === original ? [] : ['zh-CN'])
    expect(draft.locales).toStrictEqual({ en: home('en', english), 'zh-CN': home('zh-CN') })
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    checkHome(files['index.html']?.content ?? '', 'en', english)
    checkHome(files['zh-CN/index.html']?.content ?? '', 'zh-CN', english)
    return draft
  }

  async function readRelease(headline: string) {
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
      checkHome(html, lang, headline)
      pages.push(html)
    }
    expect(pages[0]).toBe(pages[1])
    return { pointer, pages }
  }

  async function publish(headline: string) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const current = await readRelease(headline)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: current.pointer.releaseId } })
    return current
  }

  const first = await publish(original)
  const baseline = checkDraft(2, original)
  const history = editor.listVersions(ctx, pageId)
  const proposal = editor.proposeInlineAiEdit(ctx, { pageId, locale: 'en', blockId: 'hero', propKey: 'headline', action: 'SHORTEN' })
  const { proposalId } = proposal
  expect(proposal).toMatchObject({
    proposalId: expect.any(String),
    tenantId,
    pageId,
    locale: 'en',
    blockId: 'hero',
    propKey: 'headline',
    action: 'SHORTEN',
    originalText: original,
    proposedText: shortened,
    applied: false,
  })
  expect(checkDraft(2, original)).toStrictEqual(baseline)
  expect(editor.listVersions(ctx, pageId)).toStrictEqual(history)
  expect(await readRelease(original)).toStrictEqual(first)

  const accepted = editor.applyInlineAiProposal(ctx, proposalId)
  expect(checkDraft(3, shortened)).toStrictEqual(accepted)
  expect(await readRelease(original)).toStrictEqual(first)
  const undone = editor.undo(ctx, pageId)
  expect(checkDraft(4, original)).toStrictEqual(undone)
  expect(await readRelease(original)).toStrictEqual(first)
  const redone = editor.redo(ctx, pageId)
  expect(checkDraft(5, shortened)).toStrictEqual(redone)
  expect(await readRelease(original)).toStrictEqual(first)

  expect(editor.diffVersions(ctx, pageId, 2, 5, 'en')).toMatchObject({ addedBlockIds: [], removedBlockIds: [], modifiedBlockIds: ['hero'] })
  expect(editor.diffVersions(ctx, pageId, 2, 5, 'zh-CN')).toMatchObject({ addedBlockIds: [], removedBlockIds: [], modifiedBlockIds: [] })
  const updated = await publish(shortened)
  expect(updated.pointer.releaseId).not.toBe(first.pointer.releaseId)
  expect(updated.pages[2]).toBe(first.pages[2])
  expect(updated.pages[0]).toBe(first.pages[0]?.replace('<h1>' + original + '</h1>', '<h1>' + shortened + '</h1>'))
  // Publication does not translate the Chinese page or clear its editor reminder.
  checkDraft(5, shortened)
  const ledger = runtime.growthOps.auditLedger
  const inline = ledger.queryForTenant(tenantId).filter((event) => event.action.startsWith('page.inline_ai_'))
  const actor = { actorId: userId, targetType: 'page', targetId: pageId }
  expect(inline).toMatchObject([
    { ...actor, action: 'page.inline_ai_proposed', safeMetadata: { proposalId, action: 'SHORTEN' } },
    { ...actor, action: 'page.inline_ai_applied', safeMetadata: { proposalId, version: 3 } },
  ])
  expect(ledger.verifyChainIntegrity().intact).toBe(true)
  expect(network).not.toHaveBeenCalled()
})
