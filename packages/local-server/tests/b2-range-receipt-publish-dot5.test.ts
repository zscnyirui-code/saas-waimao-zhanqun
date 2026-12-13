// B2-01/03/12/14, C1-03. One concrete CUSTOM detail page, not an expansion of a PRODUCT :slug template.
// The fact service receives the values. The page receives IDs and localized labels only.
import { randomUUID } from 'node:crypto'
import { fromMajor } from '@platform/core'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'desk-fixture.sites.neutral-host.test'
const path = '/products/desk-lamp'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const labels = {
  en: { title: 'Desk lamp', height: 'Adjustable height', day: 'Sample available', route: path },
  'zh-CN': { title: '台灯', height: '高度调节范围', day: '样品可用日', route: '/zh-CN' + path },
}

function detail(locale: Locale, rangeId: string, dateId: string): PageData {
  const { title, height, day } = labels[locale]
  const rows = [
    { label: height, value: { $fact: rangeId } },
    { label: day, value: { $fact: dateId } },
  ]
  return {
    root: { props: { title } },
    content: [{ type: 'SpecTable', props: { id: 'dimensions', _v: 1, striped: true, source: { kind: 'rows', rows } } }],
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('B2 确认回执与导出保留原始时刻，英简买家页及静态索引只在两项确认后展示尺寸区间与样品业务日', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn().mockRejectedValue(new Error('This fixture is local only'))
  vi.stubGlobal('fetch', outbound)
  const clock = '2026-12-13T16:30:00.456Z'
  const offsetStamp = '2026-12-14T00:31:07.654321+08:00'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(clock))
  const cluster = createLocalPlatformCluster({ now: () => new Date() })
  const { editor, runtime } = cluster
  const { adapters, tenancy, catalogFacts, orchestration, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.kyb.sandbox).toBe(true)
  const ip = '192.0.2.73'
  const otp = await tenancy.requestLoginOtp({ email: 'desk-fixture@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'fixture-desk-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-desk',
    idempotencyKey: 'register-fixture-desk',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const context = () => tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-desk' })
  // Synthetic T1 only: in-process wallet and sandbox document metadata, no external account.
  await runtime.wallet.topup({ tenantId, amount: fromMajor('50.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'fixture-desk-credit' })
  tenancy.markFirstTopupCompleted(tenantId)
  const review = await tenancy.submitKybCase(context(), {
    registrationCountry: 'MY',
    registrationNumber: 'FIXTURE-DESK',
    legalName: 'Fixture Lighting',
    legalRepresentative: 'Fixture Owner',
    registeredAddress: 'Fixture Street',
    operatingAddress: 'Fixture Street',
    domainOrCorporateEmailVerified: true,
    beneficialOwners: [{ name: 'Fixture Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/desk/document', retainUntilIso: '2031-12-13T00:00:00Z' }],
    idempotencyKey: 'fixture-desk-verification',
  })
  expect(review.status).toBe('APPROVED')
  const ctx = context()
  expect(ctx.trustLevel).toBe('T1')
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })

  async function rpc(procedure: string, input: unknown, status = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(result, procedure).toMatchObject({ ok: status === 200 })
    expect(response.status, procedure).toBe(status)
    return result
  }
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk A', categoryCode: 'lighting', variants: [] })
  const subject = { subjectType: 'PRODUCT', subjectId: product.id } as const
  const source = { tenantId, actor: { type: 'USER', id: userId }, ...subject, sourceKind: 'MERCHANT_INPUT' } as const
  const range = { t: 'range', min: 326.25, max: 545.75, unit: 'mm' } as const
  const date = { t: 'date', date: '2027-01-06' } as const
  const height = await catalogFacts.createCandidateFact({ ...source, attributeKey: 'adjustable_height', value: range })
  const day = await catalogFacts.createCandidateFact({ ...source, attributeKey: 'sample_available_on', value: date })
  const receipt = (id: string, value: typeof range | typeof date, confirmedAtIso: string) => ({
    data: { confirmed: { ...subject, id, value, status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso }, supersededFactId: null },
  })
  const events = () => growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.action === 'fact.confirm')
  const audit = (targetId: string, createdAtIso: string) => ({ targetId, tenantId, targetType: 'fact', actorId: userId, actorKind: 'USER', createdAtIso })
  // All synthetic CSV values are comma-free, including the literal offset and the range.
  function csv() {
    const [head, ...lines] = catalogFacts.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/)
    if (!head || lines.length !== 2) throw new Error('Expected two exported product facts')
    return lines.map((line) => {
      const cells = line.split(',')
      return Object.fromEntries(head.split(',').map((key, i) => [key, cells[i]]))
    })
  }
  const rangeRow = {
    ...subject,
    id: height.id,
    valueType: 'range',
    value: '326.25-545.75 mm',
    status: 'CONFIRMED',
    confirmedByUserId: userId,
    confirmedAtIso: clock,
  }
  const dateRow = { ...subject, id: day.id, valueType: 'date', value: '2027-01-06' }
  expect(await rpc('facts.confirm', { factId: height.id })).toMatchObject(receipt(height.id, range, clock))
  expect(csv()).toMatchObject([rangeRow, { ...dateRow, status: 'DRAFT', confirmedByUserId: '', confirmedAtIso: '' }])
  expect(events()).toMatchObject([audit(height.id, clock)])

  const pageId = randomUUID()
  const data = (locale: Locale) => detail(locale, height.id, day.id)
  expect(
    await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', route: path, locale: 'en', sourceMode: 'TEMPLATE', initialData: data('en') }),
  ).toMatchObject({ data: { pageId, draftVersion: 1 } })
  const save = editor.autosaveDraft(ctx, { pageId, locale: 'zh-CN', expectedVersion: 1, pendingData: data('zh-CN') })
  expect(save).toMatchObject({ saved: true, page: { draftVersion: 2 } })
  const draft = editor.getPage(ctx, pageId)
  for (const locale of locales) expect(draft.locales[locale]).toEqual(data(locale))
  const publish = (status = 200) => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' }, status)
  expect(await publish(422)).toMatchObject({ error: { code: 'fact_unconfirmed' } })
  expect(await adapters.edgeKv.resolveHost(hostname)).toBeNull()

  // The offset receipt retains microseconds; the audit uses the server clock in UTC milliseconds.
  vi.setSystemTime(new Date('2026-12-13T16:31:07.654Z'))
  expect(await rpc('facts.confirm', { factId: day.id, confirmedAtIso: offsetStamp })).toMatchObject(receipt(day.id, date, offsetStamp))
  expect(csv()).toMatchObject([rangeRow, { ...dateRow, status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso: offsetStamp }])
  expect(events()).toMatchObject([audit(height.id, clock), audit(day.id, '2026-12-13T16:31:07.654Z')])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(editor.getPage(ctx, pageId)).toEqual(draft)
  expect(await adapters.edgeKv.resolveHost(hostname)).toBeNull()
  const published = await publish()
  const live = await adapters.edgeKv.resolveHost(hostname)
  if (!live) throw new Error('Expected a routed release')
  expect(live).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
  expect(published).toMatchObject({ data: { releaseId: live.releaseId, storagePrefix: live.storagePrefix, domainHostname: hostname } })

  async function get(route: string, contentType: string) {
    const response = await cluster.fetch(new Request('https://' + hostname + route))
    expect(response.status, route).toBe(200)
    expect(response.headers.get('content-type'), route).toContain(contentType)
    return response.text()
  }
  for (const locale of locales) {
    const copy = labels[locale]
    const availability = locale === 'en' ? 'Jan 6, 2027' : '2027年1月6日'
    const dimension = '326.25–545.75 mm'
    const html = await get(copy.route, 'text/html')
    expect(html).toContain('<html lang="' + locale + '"')
    const cells = [...html.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
    expect(cells.map(([, label, text]) => [label, text])).toEqual([
      [copy.height, dimension],
      [copy.day, availability],
    ])
    const index = await get('/search-index.' + locale + '.json', 'application/json')
    const docs = JSON.parse(index) as SearchIndexDocument[]
    const id = locale + ':' + pageId
    expect(docs.filter((doc) => doc.id === id || doc.route === copy.route)).toMatchObject([
      {
        id,
        locale,
        route: copy.route,
        title: copy.title,
        excerpt: [copy.height, dimension, copy.day, availability].join(' '),
      },
    ])
    for (const content of [html, index]) {
      for (const internal of [clock, offsetStamp, height.id, day.id, '$fact']) expect(content).not.toContain(internal)
    }
  }
  expect(outbound).not.toHaveBeenCalled()
})
