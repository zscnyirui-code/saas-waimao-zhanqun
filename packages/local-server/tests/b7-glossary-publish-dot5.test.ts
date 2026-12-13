// B7-01/02/03: the merchant copies verified text into the editor.
// This is an explicit handoff, not a claim that the editor automatically invokes a translator.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('商户将术语校验通过的标题发布后，英文和繁中买家页均原样保留禁译品牌与型号', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected request outside the local glossary fixture')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2027-02-10T10:00:00.000Z') })
  const { adapters, tenancy, catalogFacts } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.79'
  const otp = await tenancy.requestLoginOtp({ email: 'merchant@glossary.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-glossary-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-glossary',
    idempotencyKey: 'fixture-glossary-registration',
    ip,
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })

  for (const termKey of ['LumaNova', 'Lp-AX']) {
    catalogFacts.upsertGlossaryTerm({ tenantId, termKey, lockedDoNotTranslate: true, translations: {}, sourceFactId: null })
  }
  catalogFacts.upsertGlossaryTerm({
    tenantId,
    termKey: '面板灯',
    lockedDoNotTranslate: false,
    translations: { en: 'panel light', 'zh-TW': '面板燈' },
    sourceFactId: null,
  })
  const source = 'LumaNova Lp-AX 面板灯'
  const expected = { en: 'LumaNova Lp-AX panel light', 'zh-TW': 'LumaNova Lp-AX 面板燈' }
  const en = catalogFacts.applyGlossaryLocks(tenantId, 'en', source)
  const tw = catalogFacts.applyGlossaryLocks(tenantId, 'zh-TW', source)
  for (const { protectedText } of [en, tw]) {
    expect(protectedText).not.toMatch(/LumaNova|Lp-AX|面板灯/)
    expect(new Set(protectedText.split(' ')).size).toBe(3)
  }
  // The English draft translated the last term freely. Correct only that word, using the reported missing target.
  const loose = en.protectedText.replace(/\S+$/, 'lamp')
  const repair = vi.fn(async (draft: string, missing: readonly string[]) => draft.replace(/lamp$/, missing.join(' ')))
  const english = await en.restoreWithOneRewrite(loose, repair)
  expect(repair).toHaveBeenCalledExactlyOnceWith('LumaNova Lp-AX lamp', ['panel light'])
  expect(english).toEqual({ status: 'ok', text: expected.en, rewritten: true, missingTerms: [] })
  const skip = vi.fn(async () => {
    throw new Error('A complete draft needs no rewrite')
  })
  const traditional = await tw.restoreWithOneRewrite(tw.protectedText, skip)
  expect(skip).not.toHaveBeenCalled()
  expect(traditional).toEqual({ status: 'ok', text: expected['zh-TW'], rewritten: false, missingTerms: [] })

  async function rpc(procedure: string, body: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const result = await response.json()
    expect(result, procedure).toMatchObject({ ok: true })
    expect(response.status, procedure).toBe(200)
    return result
  }
  const pageId = randomUUID()
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing home page fixture blocks')
  const initialData: PageData = {
    root: { props: { title: 'Fixture Lighting' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: 'Workshop lighting' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  for (const [locale, nextValue, draftVersion] of [
    ['en', english.text, 2],
    ['zh-TW', traditional.text, 3],
  ] as const) {
    const command: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale, blockId: 'hero', propKey: 'headline', nextValue }
    const edited = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(edited).toMatchObject({ data: { pageId, draftVersion } })
  }
  const hostname = 'glossary-fixture.sites.neutral-host.test'
  const published = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const live = await adapters.edgeKv.resolveHost(hostname)
  if (!live) throw new Error('Expected a routed local release')
  expect(live).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
  expect(published).toMatchObject({ data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
  for (const [path, locale] of [
    ['/', 'en'],
    ['/en', 'en'],
    ['/zh-TW', 'zh-TW'],
  ] as const) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain('text/html')
    const html = await response.text()
    expect(html, path).toContain('<html lang="' + locale + '"')
    const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map(([, text]) => text)
    expect(headings, path).toEqual([expected[locale]])
    expect(html, path).not.toMatch(/__GLOSSARY_|LumaNova Lp-AX lamp|Workshop lighting/)
  }
  expect(network).not.toHaveBeenCalled()
})
