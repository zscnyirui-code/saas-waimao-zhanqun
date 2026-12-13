// B4-05, B2-03/12, C1-03, C6-02. The merchant binds two public product facts.
// This covers blocking an unpublished ladder, not automatic repricing, withdrawal or checkout.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'desk-pricing.sites.neutral-host.test'
const copy = {
  en: { submit: 'Request a quote', small: '100–499 pcs', bulk: '500+ pcs' },
  'zh-CN': { submit: '提交询价', small: '100–499 件', bulk: '500 件起' },
}
type Locale = keyof typeof copy
const routes = [
  ['/desk-a', 'en'],
  ['/en/desk-a', 'en'],
  ['/zh-CN/desk-a', 'zh-CN'],
] as const

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('单档到期或仅改英文时均保留双语询价页；补齐简中引用并发布后两档价格与询价入口一起可见', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn().mockRejectedValue(new Error('Local storefront only'))
  vi.stubGlobal('fetch', outbound)
  let now = '2026-12-31T23:59:59.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { tenancy, adapters, catalogFacts: ledger } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.82'
  const otp = await tenancy.requestLoginOtp({ email: 'lamp-pricing@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'fixture-pricing-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-pricing',
    idempotencyKey: 'register-fixture-pricing',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  const pageId = randomUUID()
  const reader = ledger.readerForTenant(tenantId)
  const product = ledger.upsertProduct({ tenantId, modelCode: 'Desk A', categoryCode: 'lighting', variants: [] })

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
  async function confirmPrice(attributeKey: string, text: string, validUntil: string, supersededFactId: string | null = null) {
    const value = { t: 'text', text } as const
    const draft = await ledger.createCandidateFact({
      tenantId,
      actor: { type: 'USER', id: userId },
      subjectType: 'PRODUCT',
      subjectId: product.id,
      sourceKind: 'MERCHANT_INPUT',
      attributeKey,
      value,
      validUntil,
    })
    const receipt = await rpc('facts.confirm', { factId: draft.id, confirmedAtIso: now })
    expect(receipt).toMatchObject({
      data: {
        supersededFactId,
        confirmed: { id: draft.id, subjectId: product.id, attributeKey, status: 'CONFIRMED', confirmedByUserId: userId, validUntil, value },
      },
    })
    return draft.id
  }

  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Expected a standard inquiry form')
  const initialData: PageData = {
    root: { props: { title: 'Desk A' } },
    content: [{ type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'ask', title: 'Desk A', submitLabel: copy.en.submit } }],
  }
  const created = await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', route: '/desk-a', locale: 'en', initialData })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  let version = 1
  async function edit(command: EditorCommand) {
    const result = await rpc('editor.applyCommand', { pageId, command, viewportMode: 'DESKTOP' })
    version += 1
    expect(result).toMatchObject({ data: { pageId, draftVersion: version } })
    return result
  }
  await edit({ kind: 'UPDATE_TEXT_FIELD', locale: 'zh-CN', blockId: 'ask', propKey: 'submitLabel', nextValue: copy['zh-CN'].submit })
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  const publish = (status = 200) => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' }, status)
  async function release() {
    const receipt = await publish()
    const live = await pointer()
    if (!live) throw new Error('Missing local release')
    expect(live).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
    expect(receipt).toMatchObject({ data: { releaseId: live.releaseId, storagePrefix: live.storagePrefix, domainHostname: hostname } })
    return live
  }
  async function buyers(priced: boolean) {
    const snapshots = []
    for (const [path, locale] of routes) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const bytes = Buffer.from(await response.arrayBuffer())
      const html = bytes.toString()
      const labels = copy[locale]
      expect(html).toContain('<html lang="' + locale + '"')
      expect(html.match(/<form method="post" action="\/_api\/inquiry"/g)).toHaveLength(1)
      expect(html).toContain('>' + labels.submit + '</button>')
      const tables = [...html.matchAll(/<table class="pricing-ladder">([\s\S]*?)<\/table>/g)]
      expect(tables, path).toHaveLength(priced ? 1 : 0)
      expect(html).not.toContain('USD 7.45')
      if (priced) {
        const rows = [...(tables[0]?.[1] ?? '').matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
        expect(
          rows.map(([, quantity, price]) => [quantity, price]),
          path,
        ).toStrictEqual([
          [labels.small, 'USD 9.85'],
          [labels.bulk, 'USD 8.15'],
        ])
      } else {
        expect(html).not.toContain('USD 9.85')
        expect(html).not.toContain('USD 8.15')
      }
      snapshots.push(bytes)
    }
    return snapshots
  }
  const first = await release()
  const baseline = await buyers(false)
  async function unchanged() {
    expect(await pointer()).toEqual(first)
    expect(await buyers(false)).toEqual(baseline)
  }

  const standard = await confirmPrice('price_100', 'USD 9.85', '2027-03-01')
  const expiring = await confirmPrice('price_500', 'USD 7.45', '2027-01-01')
  async function bind(locale: Locale, bulkId: string) {
    const labels = copy[locale]
    const rows = [
      { quantityLabel: labels.small, price: { $fact: standard } },
      { quantityLabel: labels.bulk, price: { $fact: bulkId } },
    ]
    const block = { type: 'Pricing', props: { id: 'ladder', _v: 1, plan: { kind: 'ladder', rows } } }
    const result = await edit({ kind: 'INSERT_BLOCK', locale, index: 0, block })
    expect(result).toMatchObject({ data: { locales: { [locale]: { content: [block, { type: 'InquiryForm' }] } } } })
  }
  await bind('en', expiring)
  await bind('zh-CN', expiring)
  // No sweep: the ledger still says CONFIRMED for both rows. Only the second validity day has arrived.
  now = '2027-01-01T00:00:00.000Z'
  const rows = await reader.getMany([standard, expiring])
  expect(rows.get(standard)).toMatchObject({ status: 'CONFIRMED', validUntil: '2027-03-01' })
  expect(rows.get(expiring)).toMatchObject({ status: 'CONFIRMED', validUntil: '2027-01-01' })
  expect(await publish(422)).toMatchObject({ error: { code: 'fact_unconfirmed' } })
  await unchanged()

  const replacement = await confirmPrice('price_500', 'USD 8.15', '2027-02-01', expiring)
  expect((await reader.getMany([expiring])).get(expiring)?.status).toBe('SUPERSEDED')
  expect((await reader.confirmedFor('PRODUCT', product.id)).map((f) => f.id).sort()).toEqual([standard, replacement].sort())
  async function replace(locale: Locale) {
    await edit({ kind: 'DELETE_BLOCK', locale, blockId: 'ladder' })
    await bind(locale, replacement)
  }
  await replace('en')
  // One stale secondary-language reference must block the whole candidate, not switch just English.
  expect(await publish(422)).toMatchObject({ error: { code: 'fact_unconfirmed' } })
  await unchanged()
  await replace('zh-CN')
  await unchanged()
  const second = await release()
  expect(second.releaseId).not.toBe(first.releaseId)
  await buyers(true)
  expect(outbound).not.toHaveBeenCalled()
})
