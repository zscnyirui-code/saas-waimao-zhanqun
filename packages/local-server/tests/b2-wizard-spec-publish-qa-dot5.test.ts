// B2-02/03/12, C1-03, C6-02. The wizard takes structured rows, not CSV bytes.
// A published fact itself becomes obsolete; neither a pending correction nor a rejected build can replace the live site.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'moq-fixture.sites.neutral-host.test'
const routes = ['/', '/en']

function home(): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Expected the standard home page blocks')
  return {
    root: { props: { title: 'Fixture lighting' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: 'Workshop lights' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('keeps both published MOQs when A is superseded, then switches only A after the editor rebinds its row', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in the local catalogue fixture')
  })
  vi.stubGlobal('fetch', network)
  let time = '2026-12-13T09:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, adapters, orchestration: wizard, catalogFacts: ledger } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.89'
  const otp = await tenancy.requestLoginOtp({ email: 'moq@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-moq-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-moq',
    idempotencyKey: 'register-fixture-moq',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-moq' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  const reader = ledger.readerForTenant(tenantId)
  const product = (modelCode: string) => ledger.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] }).id
  const modelA = product('Model A')
  const modelB = product('Model B')

  async function importSheet(source: string, rows: [string, number][]) {
    const result = await wizard.importExternalMaterialsInWizard(ctx, {
      tenantId,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: source,
      ownershipAttested: true,
      rawEntries: rows.map(([subjectId, moq]) => ({ subjectType: 'PRODUCT', subjectId, attributeKey: 'moq', rawValue: String(moq) })),
    })
    expect(result.importedCandidateCount).toBe(rows.length)
    // Only enumerate the ID column. Resolve each draft by product identity, never by export order.
    const ids = ledger
      .exportFactsCsv(tenantId)
      .trimEnd()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.slice(0, line.indexOf(',')))
    const drafts = [...(await reader.getMany(ids)).values()].filter((fact) => fact.status === 'DRAFT')
    expect(drafts).toHaveLength(rows.length)
    const byProduct = new Map<string, string>()
    for (const [subjectId, n] of rows) {
      const draft = drafts.find((fact) => fact.subjectId === subjectId)
      if (!draft) throw new Error('No draft for ' + subjectId)
      expect(draft).toMatchObject({ subjectType: 'PRODUCT', attributeKey: 'moq', value: { t: 'number', n } })
      byProduct.set(subjectId, draft.id)
    }
    return async (subjectId: string, supersededFactId: string | null = null) => {
      const factId = byProduct.get(subjectId)
      if (!factId) throw new Error('Not in this import')
      const confirmation = await ledger.confirmFact({ tenantId, factId, actor: { type: 'USER', id: userId }, confirmedAtIso: time })
      expect(confirmation).toMatchObject({
        supersededFactId,
        confirmed: { id: factId, subjectId, sourceFileId: source, status: 'CONFIRMED', confirmedByUserId: userId },
      })
      return factId
    }
  }

  const pageId = randomUUID()
  function rpc(procedure: string, input: unknown) {
    return cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
  }
  async function edit(command: EditorCommand, draftVersion: number) {
    const response = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, data: { pageId, draftVersion } })
  }
  function bind(a: string, b: string, version: number) {
    const rows = [
      { label: 'Model A MOQ', value: { $fact: a } },
      { label: 'Model B MOQ', value: { $fact: b } },
    ]
    return edit(
      {
        kind: 'INSERT_BLOCK',
        locale: 'en',
        index: 1,
        block: { type: 'SpecTable', props: { id: 'order-minimums', _v: 1, striped: true, source: { kind: 'rows', rows } } },
      },
      version,
    )
  }
  const publish = () => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  async function publishSuccessfully() {
    const response = await publish()
    expect(response.status).toBe(200)
    const live = await pointer()
    if (!live) throw new Error('No release routed to buyer')
    expect(live).toMatchObject({ hostname, tenantId, releaseId: expect.any(String), storagePrefix: expect.any(String) })
    expect(await response.json()).toMatchObject({ ok: true, data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
    return live
  }
  async function readBuyer(path: string, expectedA: number) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const bytes = Buffer.from(await response.arrayBuffer())
    const cells = [...bytes.toString().matchAll(/<th scope="row">(Model [AB] MOQ)<\/th><td>(\d+)<\/td>/g)]
    expect(
      cells.map(([, label, value]) => [label, value]),
      path,
    ).toEqual([
      ['Model A MOQ', String(expectedA)],
      ['Model B MOQ', '750'],
    ])
    return bytes
  }

  wizard.startOrResumeOnboarding(ctx, 'lighting')
  wizard.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const confirmInitial = await importSheet('catalogue.csv', [
    [modelB, 750],
    [modelA, 500],
  ])
  const oldA = await confirmInitial(modelA)
  const keptB = await confirmInitial(modelB)
  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData: home() })
  expect(created.status).toBe(200)
  expect(await created.json()).toMatchObject({ ok: true, data: { pageId, draftVersion: 1 } })
  await bind(oldA, keptB, 2)
  const first = await publishSuccessfully()
  const original = new Map<string, Buffer>()
  for (const route of routes) original.set(route, await readBuyer(route, 500))
  async function expectUnchanged() {
    expect(await pointer()).toEqual(first)
    for (const [route, bytes] of original) expect((await readBuyer(route, 500)).equals(bytes), route).toBe(true)
  }

  time = '2026-12-13T09:01:00.000Z'
  const confirmCorrection = await importSheet('revised.csv', [[modelA, 200]])
  expect((await reader.confirmedFor('PRODUCT', modelA)).map((fact) => fact.id)).toEqual([oldA])
  await expectUnchanged()
  const newA = await confirmCorrection(modelA, oldA)
  expect((await reader.getMany([oldA])).get(oldA)?.status).toBe('SUPERSEDED')
  expect((await reader.confirmedFor('PRODUCT', modelA)).map((fact) => fact.id)).toEqual([newA])
  expect((await reader.confirmedFor('PRODUCT', modelB)).map((fact) => fact.id)).toEqual([keptB])
  const rejected = await publish()
  expect(rejected.status).toBe(422)
  expect(await rejected.json()).toMatchObject({ ok: false, error: { code: 'fact_unconfirmed' } })
  await expectUnchanged()

  await edit({ kind: 'DELETE_BLOCK', locale: 'en', blockId: 'order-minimums' }, 3)
  await bind(newA, keptB, 4)
  await expectUnchanged()
  const second = await publishSuccessfully()
  expect(second.releaseId).not.toBe(first.releaseId)
  for (const route of routes) await readBuyer(route, 200)
  expect(network).not.toHaveBeenCalled()
})
