// B1-15 / B6-01 / A3-16 / B2-03 / C1-03: structured spreadsheet rows, not file upload.
// The page contains references, never the model strings. Only the wizard receives those strings.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('保留经商户确认的不同文本型号，在默认和英文买家路径按商品绑定原值', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in the model fixture')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T07:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(confirmedAtIso) })
  const { adapters, tenancy, catalogFacts: ledger, orchestration: wizard } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.54'
  const otp = await tenancy.requestLoginOtp({ email: 'models@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-model-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-models',
    idempotencyKey: 'register-fixture-models',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-models' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  const reader = ledger.readerForTenant(tenantId)
  const product = (modelCode: string) => ledger.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] }).id
  const desk = product('Desk')
  const wall = product('Wall')
  const pendant = product('Pendant')

  wizard.startOrResumeOnboarding(ctx, 'lighting')
  wizard.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const source = 'lighting-models.csv'
  const entry = (subjectId: string, rawValue: string) => ({ subjectType: 'PRODUCT' as const, subjectId, attributeKey: 'model_number', rawValue })
  const imported = await wizard.importExternalMaterialsInWizard(ctx, {
    tenantId,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: source,
    ownershipAttested: true,
    rawEntries: [entry(pendant, '00012345678901234567'), entry(desk, '00123'), entry(wall, '123')],
  })
  expect(imported.importedCandidateCount).toBe(3)

  // Use only the ID column for discovery. Read by product, not spreadsheet, export or display order.
  const ids = ledger
    .exportFactsCsv(tenantId)
    .trimEnd()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.slice(0, line.indexOf(',')))
  const drafts = [...(await reader.getMany(ids)).values()]
  expect(drafts).toHaveLength(3)
  for (const subjectId of [desk, wall, pendant]) expect(await reader.confirmedFor('PRODUCT', subjectId)).toHaveLength(0)
  async function confirm(subjectId: string, text: string) {
    const draft = drafts.find((fact) => fact.subjectId === subjectId)
    if (!draft) throw new Error('No model draft for ' + subjectId)
    const value = { t: 'text', text }
    expect(draft).toMatchObject({ subjectType: 'PRODUCT', attributeKey: 'model_number', status: 'DRAFT' })
    expect(draft.value).toStrictEqual(value)
    const { confirmed } = await ledger.confirmFact({ tenantId, factId: draft.id, actor: { type: 'USER', id: userId }, confirmedAtIso })
    expect(confirmed).toMatchObject({
      id: draft.id,
      subjectId,
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: source,
      status: 'CONFIRMED',
      confirmedByUserId: userId,
      confirmedAtIso,
      value,
    })
    return { $fact: confirmed.id }
  }
  const wallRef = await confirm(wall, '123')
  const pendantRef = await confirm(pendant, '00012345678901234567')
  const deskRef = await confirm(desk, '00123')
  const rows = [
    { label: 'Desk model', value: deskRef },
    { label: 'Wall model', value: wallRef },
    { label: 'Pendant model', value: pendantRef },
  ]

  async function rpc(procedure: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    expect(response.status, procedure).toBe(200)
    return response.json()
  }
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Expected the standard home page blocks')
  const initialData: PageData = {
    root: { props: { title: 'Fixture lighting' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: 'Workshop lighting' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
  const pageId = randomUUID()
  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
  expect(created).toMatchObject({ ok: true, data: { pageId, draftVersion: 1 } })
  const command: EditorCommand = {
    kind: 'INSERT_BLOCK',
    locale: 'en',
    index: 1,
    block: { type: 'SpecTable', props: { id: 'model-numbers', _v: 1, striped: true, source: { kind: 'rows', rows } } },
  }
  const edited = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
  expect(edited).toMatchObject({ ok: true, data: { pageId, draftVersion: 2 } })

  const hostname = 'models-fixture.sites.neutral-host.test'
  const published = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const live = await adapters.edgeKv.resolveHost(hostname)
  if (!live) throw new Error('Expected a mapped local release')
  expect(live).toMatchObject({ tenantId, hostname, releaseId: expect.any(String), storagePrefix: expect.any(String) })
  expect(published).toMatchObject({ ok: true, data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
  for (const path of ['/', '/en']) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    const cells = [...html.matchAll(/<th scope="row">([^<]*)<\/th><td>([^<]*)<\/td>/g)]
    expect(
      cells.map(([, label, text]) => [label, text]),
      path,
    ).toStrictEqual([
      ['Desk model', '00123'],
      ['Wall model', '123'],
      ['Pendant model', '00012345678901234567'],
    ])
  }
  expect(network).not.toHaveBeenCalled()
})
