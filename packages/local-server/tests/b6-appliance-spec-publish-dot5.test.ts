// B6-01/03, B2-03/05, C1-03. Synthetic spreadsheet entries and an evidence receipt, not file upload or OCR.
// The merchant selects confirmed references for each language. Confirmation alone must never replace a release.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'appliance-specs.sites.neutral-host.test'
const locales = ['en', 'zh-CN'] as const
const labels = {
  weight: { en: 'Net weight', 'zh-CN': '净重' },
  rated_power: { en: 'Rated power', 'zh-CN': '额定功率' },
  rated_voltage_frequency: { en: 'Rated voltage and frequency', 'zh-CN': '额定电压与频率' },
}
type Key = keyof typeof labels
const order: Key[] = ['weight', 'rated_power', 'rated_voltage_frequency']

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('家电分级确认：补证后原来两行规格仍在线，商户重新绑定并发布后中英文才同时展示电压与频率', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Unexpected request outside the appliance fixture')
  })
  vi.stubGlobal('fetch', outbound)
  let time = '2026-12-13T09:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, catalogFacts: ledger, orchestration: wizard, adapters } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.64'
  const otp = await tenancy.requestLoginOtp({ email: 'appliance@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    tenantName: 'Fixture Appliances',
    tenantSlug: 'fixture-appliance',
    userId: 'fixture-appliance-owner',
    idempotencyKey: 'register-fixture-appliance',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-appliance' })
  const token = randomUUID()
  cluster.registerAdminBearerToken(token, { tenantId, userId, locale: 'en' })
  async function rpc(name: string, input: unknown, status = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result = await response.json()
    expect(response.status, name).toBe(status)
    expect(result, name).toMatchObject({ ok: status === 200 })
    return result
  }

  const subjectId = ledger.upsertProduct({ tenantId, modelCode: 'Fixture-Kettle', categoryCode: 'kitchen_appliance', variants: [] }).id
  wizard.startOrResumeOnboarding(ctx, 'appliance')
  wizard.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const source = 'fixture-kettle.csv'
  function entry(attributeKey: Key, rawValue: string) {
    return { subjectType: 'PRODUCT' as const, subjectId, attributeKey, rawValue }
  }
  const imported = await wizard.importExternalMaterialsInWizard(ctx, {
    tenantId,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: source,
    ownershipAttested: true,
    rawEntries: [entry('rated_voltage_frequency', '220 V / 50 Hz'), entry('weight', '1.25kg'), entry('rated_power', '750W')],
  })
  expect(imported.importedCandidateCount).toBe(3)
  const reader = ledger.readerForTenant(tenantId)
  const confirmed = () => reader.confirmedFor('PRODUCT', subjectId)
  expect(await confirmed()).toHaveLength(0)
  // FactReader returns a projection. Use the merchant export for provenance and confirmation metadata.
  const exportRows = () => ledger.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/).slice(1)
  const rowsBeforeReview = exportRows()
  const ids = rowsBeforeReview.map((line) => line.slice(0, line.indexOf(',')))
  const drafts = [...(await reader.getMany(ids)).values()]
  expect(drafts).toHaveLength(3)
  function draftId(attributeKey: Key, riskLevel: string, value: unknown) {
    const draft = drafts.find((item) => item.attributeKey === attributeKey)
    if (!draft) throw new Error('No draft for ' + attributeKey)
    expect(draft).toMatchObject({ subjectType: 'PRODUCT', subjectId, status: 'DRAFT', riskLevel, value })
    expect(rowsBeforeReview.find((line) => line.startsWith(draft.id + ','))).toContain(',DRAFT,' + riskLevel + ',FILE_EXTRACTED,' + source + ',')
    return draft.id
  }
  const weight = draftId('weight', 'LOW', { t: 'number', n: 1.25, unit: 'kg' })
  const power = draftId('rated_power', 'MEDIUM', { t: 'number', n: 750, unit: 'W' })
  const voltage = draftId('rated_voltage_frequency', 'HIGH', { t: 'text', text: '220 V / 50 Hz' })
  for (const factId of [power, weight]) {
    const result = await rpc('facts.confirm', { factId, confirmedAtIso: time })
    expect(result).toMatchObject({
      data: { confirmed: { id: factId, status: 'CONFIRMED', sourceKind: 'FILE_EXTRACTED', sourceFileId: source, confirmedByUserId: userId, evidence: null } },
    })
  }
  expect(await rpc('facts.confirm', { factId: voltage, confirmedAtIso: time }, 412)).toMatchObject({ error: { code: 'precondition_failed' } })
  expect((await reader.getMany([voltage])).get(voltage)).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const voltageRow = exportRows().find((line) => line.startsWith(voltage + ','))
  expect(voltageRow).toEqual(rowsBeforeReview.find((line) => line.startsWith(voltage + ',')))
  expect(voltageRow?.endsWith(',DRAFT,HIGH,FILE_EXTRACTED,' + source + ',,,,,')).toBe(true)

  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing standard home page blocks')
  const initialData: PageData = {
    root: { props: { title: 'Fixture Appliances' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: 'Electric kettle' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
  const pageId = randomUUID()
  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  let draftVersion = 1
  async function edit(command: EditorCommand) {
    const result = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    draftVersion += 1
    expect(result).toMatchObject({ data: { pageId, draftVersion } })
  }
  await edit({ kind: 'UPDATE_TEXT_FIELD', locale: 'zh-CN', blockId: 'hero', propKey: 'headline', nextValue: '电水壶' })
  async function selectConfirmed(replace: boolean) {
    const available = await confirmed()
    expect(available.map((f) => f.id).sort()).toEqual((replace ? [weight, power, voltage] : [weight, power]).sort())
    const byKey = new Map(available.map((f) => [f.attributeKey, f.id]))
    for (const locale of locales) {
      const rows = order.flatMap((key) => {
        const id = byKey.get(key)
        return id ? [{ label: labels[key][locale], value: { $fact: id } }] : []
      })
      if (replace) await edit({ kind: 'DELETE_BLOCK', locale, blockId: 'specs' })
      await edit({
        kind: 'INSERT_BLOCK',
        locale,
        index: 1,
        block: { type: 'SpecTable', props: { id: 'specs', _v: 1, striped: true, source: { kind: 'rows', rows } } },
      })
    }
  }
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  async function publish() {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'small_appliance' })
    const live = await pointer()
    if (!live) throw new Error('Missing local release')
    expect(live).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
    return live
  }
  async function buyerPages(includeVoltage: boolean) {
    const pages = new Map<string, Buffer>()
    for (const [path, locale] of [
      ['/', 'en'],
      ['/en', 'en'],
      ['/zh-CN', 'zh-CN'],
    ] as const) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const bytes = Buffer.from(await response.arrayBuffer())
      const html = bytes.toString()
      expect(html, path).toContain('<html lang="' + locale + '"')
      const tables = [...html.matchAll(/<table class="spec-table[^"]*">([\s\S]*?)<\/table>/g)]
      expect(tables, path).toHaveLength(1)
      const cells = [...(tables[0]?.[1] ?? '').matchAll(/<th scope="row">([^<]*)<\/th><td>([^<]*)<\/td>/g)]
      const expected = [
        [labels.weight[locale], '1.25 kg'],
        [labels.rated_power[locale], '750 W'],
      ]
      if (includeVoltage) expected.push([labels.rated_voltage_frequency[locale], '220 V / 50 Hz'])
      else expect(html, path).not.toContain('220 V / 50 Hz')
      expect(
        cells.map(([, label, text]) => [label, text]),
        path,
      ).toStrictEqual(expected)
      pages.set(path, bytes)
    }
    return pages
  }

  await selectConfirmed(false)
  const first = await publish()
  const original = await buyerPages(false)
  time = '2026-12-13T09:01:00.000Z'
  const evidence = { evidenceFileId: 'fixture-electrical-report', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
  const reviewed = await rpc('facts.confirm', { factId: voltage, confirmedAtIso: time, evidence })
  expect(reviewed).toMatchObject({
    data: {
      confirmed: {
        id: voltage,
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: source,
        confirmedByUserId: userId,
        evidence,
      },
    },
  })
  expect(await pointer()).toEqual(first)
  expect(await buyerPages(false)).toEqual(original)
  await selectConfirmed(true)
  expect(await pointer()).toEqual(first)
  expect(await buyerPages(false)).toEqual(original)
  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  await buyerPages(true)
  expect(outbound).not.toHaveBeenCalled()
})
