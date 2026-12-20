// C3-09/11: same theme, two independent merchant edits. Compare the current
// editor artefact with the CSS linked from the local buyer pages, not browser paint.
import { randomUUID } from 'node:crypto'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { pageDocumentSchema } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'atelier-lamps.sites.neutral-host.test'
const origin = 'https://' + hostname
const pages = [
  { path: '/', file: 'index.html', lang: 'en', text: 'Demo storefront (sample content)' },
  { path: '/contact', file: 'contact/index.html', lang: 'en', text: 'Contact us' },
  { path: '/zh-CN', file: 'zh-CN/index.html', lang: 'zh-CN', text: '商用 LED 照明工程解决方案' },
  { path: '/zh-CN/contact', file: 'zh-CN/contact/index.html', lang: 'zh-CN', text: '联系我们' },
] as const

function stylesheet(html: string, page: (typeof pages)[number]) {
  expect(html).toContain('<html lang="' + page.lang + '"')
  expect(html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]).toContain(page.text)
  const links = (html.match(/<link\b[^>]*>/g) ?? []).filter((tag) => tag.includes('rel="stylesheet"'))
  expect(links).toHaveLength(1)
  const href = links[0]?.match(/\shref="([^"]+)"/)?.[1]
  if (!href) throw Error('Missing stylesheet on ' + page.path)
  return href
}

const original = { primary: '#0b4f8a', heading: 'Inter' }
const colorOnly = { primary: '#1e3a8a', heading: 'Inter' }
const revised = { primary: '#1e3a8a', heading: 'Manrope' }
function checkTokens(css: string, brand: typeof original) {
  const root = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(root).toContain('--color-primary: ' + brand.primary + ';')
  expect(root).toContain('--font-heading: "' + brand.heading + '",')
  expect(root).toContain('--color-accent: #8a3b0b;')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('renews a seven-day brand preview and publishes the merged overrides only after an explicit release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('No external services in this local cluster')
  })
  vi.stubGlobal('fetch', network)
  let ms = Date.parse('2026-12-13T12:00:00.000Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(ms) })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.47'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'branding@lamp-sales.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sales-owner',
    tenantName: 'Atelier Lamps',
    tenantSlug: 'atelier-lamps',
    idempotencyKey: 'register-atelier-lamps',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'branding' })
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

  expect(site.settings.theme.id).toBe('lighting-studio')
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

  async function buyer(brand: typeof original) {
    const snapshots = []
    for (const page of pages) {
      const html = await get(page.path, 'text/html')
      const href = stylesheet(html, page)
      const css = await get(href, 'text/css')
      checkTokens(css, brand)
      snapshots.push({ html, href, css })
    }
    expect(new Set(snapshots.map((s) => s.href)).size).toBe(1)
    return snapshots
  }
  function preview(grant: ReturnType<typeof editor.createPreviewLink>, brand: typeof original) {
    const artifact = editor.renderPreviewByToken({ token: grant.token, industry: 'lighting' })
    const { hashedCssPath, files } = artifact
    const css = files[hashedCssPath]?.content ?? ''
    checkTokens(css, brand)
    const href = '/' + hashedCssPath
    for (const page of pages) {
      expect(stylesheet(files[page.file]?.content ?? '', page)).toBe(href)
    }
    return { href, css }
  }

  const first = await publish()
  const baseline = await buyer(original)
  async function unchanged() {
    expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(first)
    expect(await buyer(original)).toEqual(baseline)
  }

  editor.updateGlobalThemeOverrides(ctx, { color: { primary: colorOnly.primary } })
  const link = editor.createPreviewLink(ctx)
  expect(link.expiresAtIso).toBe('2026-12-20T12:00:00.000Z')
  const initial = preview(link, colorOnly)
  expect(initial.href).not.toBe(baseline[0]?.href)
  ms = Date.parse('2026-12-20T11:59:59.000Z')
  expect(preview(link, colorOnly)).toEqual(initial)
  await unchanged()

  ms = Date.parse('2026-12-20T12:00:01.000Z')
  expect(() => editor.renderPreviewByToken({ token: link.token, industry: 'lighting' })).toThrow(/preview link has expired/i)
  await unchanged()

  const updated = editor.updateGlobalThemeOverrides(ctx, { font: { heading: 'manrope' } })
  expect(updated.theme).toMatchObject({ id: site.settings.theme.id, overrides: { color: { primary: revised.primary }, font: { heading: 'manrope' } } })
  const renewed = editor.createPreviewLink(ctx)
  expect(renewed.expiresAtIso).toBe('2026-12-27T12:00:01.000Z')
  const approved = preview(renewed, revised)
  expect(approved.href).not.toBe(initial.href)
  await unchanged()

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  const released = await buyer(revised)
  for (const [index, { html, href, css }] of released.entries()) {
    expect({ href, css }).toEqual(approved)
    const main = (doc: string) => doc.match(/<main\b[^>]*>[\s\S]*?<\/main>/)?.[0]
    expect(main(html)).toBe(main(baseline[index]?.html ?? ''))
  }
  expect(network).not.toHaveBeenCalled()
})
