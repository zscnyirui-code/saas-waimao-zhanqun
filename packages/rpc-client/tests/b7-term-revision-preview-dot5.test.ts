// B7-01/02/03 + B7-04: explicit handoff of a saved translation to the revised glossary and the draft editor.
// No model, automatic retranslation, automatic acceptance or live release is involved.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function merchant() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request in glossary preview')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T12:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.78'
  const login = await runtime.tenancy.requestLoginOtp({ ip, email: 'merchant@b7-preview.example' })
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: login.challengeId,
    code: login.codeForLocalDevOnly ?? '',
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'b7-preview',
    idempotencyKey: 'b7-preview-signup',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { tenantId, userId: owner.userId } : null) })
  const audit = runtime.growthOps.auditLedger
  const editor = createVisualEditorEngine({ audit, now })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor,
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit, now }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.example.invalid',
    getBearerToken: () => session,
    fetchImpl: (req) => apiServer.handleAdminFetch(req),
  })
  return { client, editor, catalog: runtime.catalogFacts, tenantId, owner, now, network, model }
}

async function previewPage(client: ReturnType<typeof createAdminRpcClient>, english: string, source: string) {
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  await client.call('editor.seedSettings', {
    settings: {
      schemaVersion: 1,
      theme: { id: 'lighting-studio' },
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Contact', 'zh-CN': '联系我们' } } },
      footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Fixture Lighting', 'zh-CN': '示例照明' }, social: [], aiNotice: false },
      contact: { email: 'sales@b7-preview.example' },
      seo: { titleTemplate: { en: '%s', 'zh-CN': '%s' }, defaultDescription: { en: 'Lighting', 'zh-CN': '照明' } },
      analytics: {},
    },
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const) {
    await client.call('editor.createPage', {
      pageId,
      pageType,
      route,
      locale: 'en',
      sourceMode: 'TEMPLATE',
      initialData: {
        root: { props: { title } },
        content: [{ type: 'RichText', props: { id: 'copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: title }] }] } } }],
      },
    })
  }
  const pageId = randomUUID()
  await client.call('editor.createPage', {
    pageId,
    pageType: 'HOME',
    route: '/',
    locale: 'en',
    sourceMode: 'TEMPLATE',
    initialData: {
      root: { props: { title: 'Fixture Lighting' } },
      content: [{ type: 'Hero', props: { id: 'hero', headline: english, media: { kind: 'none' }, align: 'start' } }],
    },
  })
  const edit = (locale: 'en' | 'zh-CN', nextValue: string) =>
    client.call('editor.applyCommand', {
      pageId,
      viewportMode: 'DESKTOP',
      command: { kind: 'UPDATE_TEXT_FIELD', locale, blockId: 'hero', propKey: 'headline', nextValue },
    })
  await edit('zh-CN', source)
  const { token } = await client.call<{ token: string }>('editor.createPreviewLink', { ttlDays: 7 })
  return { token, edit }
}

it('商户确认商品术语更正后复核旧译忆，手工采纳合规译文才改变英文预览，原型号和中文保持', async () => {
  const { client, editor, catalog, tenantId, owner, now, network, model } = await merchant()
  const product = await client.call<ProductCatalogItem>('products.upsert', {
    modelCode: 'GL-AX',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'GL-AX-W', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  expect(product).toMatchObject({ tenantId, modelCode: 'GL-AX' })
  const subject = { subjectType: 'PRODUCT', subjectId: product.id, attributeKey: 'product_name_en' }
  async function draft(text: string) {
    const value = { t: 'text', text }
    const fact = await client.call<LedgerFactEntry>('facts.createDraft', { ...subject, value, sourceKind: 'MERCHANT_INPUT' })
    expect(fact).toMatchObject({ ...subject, tenantId, status: 'DRAFT', value })
    return fact
  }
  async function confirm(fact: LedgerFactEntry, previous: LedgerFactEntry | null) {
    const receipt = await client.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', {
      factId: fact.id,
      confirmedAtIso: now().toISOString(),
    })
    expect(receipt.confirmed).toMatchObject({ ...subject, id: fact.id, confirmedByUserId: owner.userId, status: 'CONFIRMED', value: fact.value })
    expect(receipt.supersededFactId).toBe(previous?.id ?? null)
    return receipt.confirmed
  }
  const termKey = '面板灯'
  const source = product.modelCode + ' ' + termKey
  const bind = (fact: LedgerFactEntry) => {
    if (fact.value.t !== 'text') throw new Error('Expected a text product name')
    return client.call('glossary.upsertTerm', { termKey, translations: { en: fact.value.text }, sourceFactId: fact.id })
  }
  await client.call('glossary.upsertTerm', { termKey: product.modelCode, lockedDoNotTranslate: true })
  const first = await confirm(await draft('panel light'), null)
  await expect(bind(first)).resolves.toMatchObject({ termKey, sourceFactId: first.id, translations: { en: 'panel light' } })
  const apply = () => catalog.applyGlossaryLocks(tenantId, 'en', source)
  const skip = vi.fn(async () => {
    throw new Error('A fully covered title should not be rewritten')
  })
  async function restore(expected: string) {
    const locks = apply()
    expect(locks.protectedText).not.toMatch(/GL-AX|面板灯/)
    const result = await locks.restoreWithOneRewrite(locks.protectedText, skip)
    expect(result).toEqual({ text: expected, status: 'ok', missingTerms: [], rewritten: false })
    return result.text
  }
  const original = await restore('GL-AX panel light')
  const remember = (text: string) => catalog.saveTranslationMemory(tenantId, 'zh-CN', 'en', source, text)
  const recall = () => catalog.lookupTranslationMemory(tenantId, 'zh-CN', 'en', source)
  remember(original)
  const { token, edit } = await previewPage(client, original, source)
  function checkPreview(english: string) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    for (const [path, expected] of [
      ['index.html', english],
      ['zh-CN/index.html', 'GL-AX 面板灯'],
    ] as const) {
      const html = files[path]?.content ?? ''
      expect(
        [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map(([, text]) => text),
        path,
      ).toEqual([expected])
      expect(html, path).not.toContain('__GLOSSARY_')
    }
  }
  checkPreview(original)
  const proposed = await draft('ceiling luminaire')
  await expect(bind(proposed)).rejects.toMatchObject({ code: 'fact_unconfirmed', httpStatus: 422 })
  await restore(original)
  checkPreview(original)

  const revised = await confirm(proposed, first)
  await expect(bind(revised)).resolves.toMatchObject({ termKey, sourceFactId: revised.id, translations: { en: 'ceiling luminaire' } })
  const saved = recall()
  expect(saved).toBe(original)
  if (saved === null) throw new Error('Expected the previous accepted translation')
  const retry = vi.fn(async (text: string) => text)
  const review = await apply().restoreWithOneRewrite(saved, retry)
  expect(retry).toHaveBeenCalledExactlyOnceWith(original, ['ceiling luminaire'])
  expect(review).toEqual({ status: 'needs_review', text: original, missingTerms: ['ceiling luminaire'], rewritten: true })
  expect(recall()).toBe(original)
  checkPreview(original)

  const corrected = await restore('GL-AX ceiling luminaire')
  checkPreview(original)
  await edit('en', corrected)
  checkPreview(corrected)
  remember(corrected)
  expect(recall()).toBe(corrected)
  expect(skip).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
