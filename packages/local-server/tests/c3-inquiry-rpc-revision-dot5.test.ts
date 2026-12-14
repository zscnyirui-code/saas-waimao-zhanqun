// C3-12 / D1-12: exercise the local merchant procedures themselves, including
// replacing an already published requirement. No buyer submissions or live hosts.
import { randomUUID } from 'node:crypto'
import type { InquiryFormSettings } from '@platform/editor-engine'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { pageDocumentSchema } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const host = 'revised-form.sites.neutral-host.test'
const pages = [
  ['/', 'index.html', 'en'],
  ['/contact', 'contact/index.html', 'en'],
  ['/zh-CN', 'zh-CN/index.html', 'zh'],
  ['/zh-CN/contact', 'zh-CN/contact/index.html', 'zh'],
] as const

const initial: InquiryFormSettings = {
  fields: [
    { key: 'name', labelEn: 'Buyer name', labelZh: '采购联系人', required: true },
    { key: 'email', labelEn: 'Contact email', labelZh: '联系邮箱', required: true },
    { key: 'message', labelEn: 'Description', labelZh: '需求说明', required: true },
    { key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true },
  ],
  postSubmitMessageEn: 'Thank you for the order details.',
  postSubmitMessageZh: '感谢您提供采购明细。',
}
const revised: InquiryFormSettings = {
  fields: [...initial.fields.filter((f) => f.key !== 'quantity'), { key: 'quantity', labelEn: 'Estimated units', labelZh: '预计采购数量', required: false }],
  postSubmitMessageEn: 'Thank you for your project inquiry.',
  postSubmitMessageZh: '感谢您咨询项目方案。',
}

// Inspect the actual form and the label bound to each control, not search
// hits from a script, metadata or another section of the page.
function checkForm(html: string, config: InquiryFormSettings, language: 'en' | 'zh') {
  const forms = html.match(/<form\b[^>]*data-inquiry-form="true"[^>]*>[\s\S]*?<\/form>/g)
  expect(forms).toHaveLength(1)
  const form = forms?.[0] ?? ''
  const success = language === 'en' ? config.postSubmitMessageEn : config.postSubmitMessageZh
  expect(form.match(/data-success-message="([^"]*)"/)?.[1]).toBe(success)
  const controls = form.match(/<(?:input|textarea)\b[^>]*>/g) ?? []
  function control(name: string, required: boolean) {
    const found = controls.filter((tag) => tag.includes('name="' + name + '"'))
    expect(found, name).toHaveLength(1)
    expect(/\srequired(?:\s|=|>)/.test(found[0] ?? ''), name).toBe(required)
    return found[0] ?? ''
  }
  control('consent', true)
  for (const field of config.fields) {
    const id = control(field.key, field.required).match(/\bid="([^"]+)"/)?.[1]
    expect(id).toBeTruthy()
    const expected = language === 'en' ? field.labelEn : field.labelZh
    expect(form).toContain('<label for="' + id + '">' + expected + '</label>')
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('replaces required quantity with a new optional label via merchant RPC, without changing the old buyer snapshot before republish', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Use only the in-process cluster')
  })
  vi.stubGlobal('fetch', external)
  let time = Date.parse('2026-12-14T09:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.81'
  const otp = await tenancy.requestLoginOtp({ email: 'revision@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-merchant',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-lighting',
    idempotencyKey: 'register-form-revision',
  })
  const ownerSession = { userId: owner.userId, tenantId: tenant.id }
  const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: 'form-settings' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')

  function client(locale: 'en' | 'zh-CN') {
    const token = randomUUID()
    cluster.registerAdminBearerToken(token, { ...ownerSession, locale })
    return async (name: string, input: unknown) => {
      const response = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/' + name, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      )
      expect(response.status, name).toBe(200)
      const result: unknown = await response.json()
      expect(result, name).toMatchObject({ ok: true })
      return result
    }
  }

  const english = client('en')
  const chinese = client('zh-CN')
  const site = buildDemoSiteSpec()
  editor.seedSiteSettings(ctx, site.settings)
  for (const page of site.pages) {
    const locales = pageDocumentSchema.parse(page.document).locales
    if (!locales.en || !locales['zh-CN']) throw new Error('Expected bilingual fixture')
    await english('editor.createPage', {
      pageId: page.id,
      pageType: page.type,
      route: page.route,
      locale: 'en',
      sourceMode: 'TEMPLATE',
      initialData: locales.en,
    })
    const draft = editor.autosaveDraft(ctx, { pageId: page.id, expectedVersion: 1, locale: 'zh-CN', pendingData: locales['zh-CN'] })
    expect(draft.saved).toBe(true)
  }

  const grant = editor.createPreviewLink(ctx, 7)
  function preview(config: InquiryFormSettings) {
    const { files } = editor.renderPreviewByToken({ token: grant.token, industry: 'lighting' })
    for (const [, path, language] of pages) checkForm(files[path]?.content ?? '', config, language)
  }
  async function live(config: InquiryFormSettings) {
    const pointer = await adapters.edgeKv.resolveHost(host)
    if (!pointer) throw new Error('Missing published version')
    const bodies: string[] = []
    for (const [path, , language] of pages) {
      const response = await cluster.fetch(new Request('https://' + host + path))
      expect(response.status, path).toBe(200)
      const html = await response.text()
      checkForm(html, config, language)
      bodies.push(html)
    }
    return { releaseId: pointer.releaseId, bodies }
  }

  const publish = { domainHostname: host, industry: 'lighting' }
  expect(await english('editor.configureInquiryForm', initial)).toEqual({ ok: true, data: initial })
  expect(await chinese('editor.getInquiryFormSettings', {})).toEqual({ ok: true, data: initial })
  preview(initial)
  const firstReceipt = await english('site.compileAndPublish', publish)
  const first = await live(initial)
  expect(firstReceipt).toMatchObject({ data: { domainHostname: host, releaseId: first.releaseId } })

  time += 60_000
  expect(await chinese('editor.configureInquiryForm', revised)).toEqual({ ok: true, data: revised })
  expect(await english('editor.getInquiryFormSettings', {})).toEqual({ ok: true, data: revised })
  preview(revised)
  expect(await live(initial)).toEqual(first)

  const nextReceipt = await chinese('site.compileAndPublish', publish)
  const next = await live(revised)
  expect(nextReceipt).toMatchObject({ data: { domainHostname: host, releaseId: next.releaseId } })
  expect(next.releaseId).not.toBe(first.releaseId)
  expect(await english('editor.getInquiryFormSettings', {})).toEqual({ ok: true, data: revised })
  expect(external).not.toHaveBeenCalled()
})
