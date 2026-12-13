// H7-02/03/05 + C6-02/04. The caller supplies the latest report's repair hints;
// the assistant does not fetch a QA report, confirm facts, or release this site.
import { randomUUID } from 'node:crypto'
import { type QaReport, REQUIRED_LEGAL_DOCS, runSiteReleaseQa } from '@platform/guards'
import { coreRegistry } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const home = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
function candidate(weightId: string, fluxId: string) {
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  const settings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en'],
    header: { logo: null, nav: [], languageSwitcher: false, inquiryButton: { enabled: true, label: { en: 'Inquiry' } } },
    footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Fixture Lighting' }, social: [], aiNotice: false },
    contact: { email: 'contact@fixture.example' },
    seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Lighting' } },
    analytics: {},
  }
  const rows = [
    { label: 'Weight', value: { $fact: weightId } },
    { label: 'Flux', value: { $fact: fluxId } },
  ]
  const table = { type: 'SpecTable', props: { id: 'specs', _v: 1, striped: true, source: { kind: 'rows', rows } } }
  const page = (id: string, type: string, route: string, content: unknown[] = []) => ({
    id,
    type,
    route,
    document: { schemaVersion: 1, locales: { en: { root: { props: { title: type } }, content } } },
  })
  const pages = [
    page(home, 'HOME', '/', [table]),
    page(randomUUID(), 'CONTACT', '/contact'),
    page(privacyPageId, 'PRIVACY', '/privacy'),
    page(termsPageId, 'TERMS', '/terms'),
    page(randomUUID(), 'NOT_FOUND', '/404'),
  ]
  return { settings, pages }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('explains only the current draft spec rows over the local assistant RPC as the merchant confirms each one', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('In-process calls only')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T12:00:00Z')
  const cluster = createLocalPlatformCluster({ now })
  const { catalogFacts, tenancy } = cluster.runtime
  expect(cluster.runtime.adapters.profile).toBe('local')
  const model = vi.spyOn(cluster.runtime.modelGateway, 'invoke')
  const release = vi.spyOn(cluster.runtime.siteEngine, 'publishStaticRelease')
  const action = vi.spyOn(cluster.runtime.orchestration, 'confirmAssistantActionCard')
  const ip = '192.0.2.47'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture.example', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected local merchant fixture')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: 'qa-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'qa-lighting',
    idempotencyKey: 'register-qa-lighting',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  const actor = { type: 'USER', id: owner.userId } as const
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk', categoryCode: 'lighting', variants: [] })
  const source = { tenantId, actor, subjectType: 'PRODUCT', subjectId: product.id, sourceKind: 'MERCHANT_INPUT' } as const
  const weight = await catalogFacts.createCandidateFact({ ...source, attributeKey: 'weight', value: { t: 'number', n: 0.45, unit: 'kg' } })
  const flux = await catalogFacts.createCandidateFact({ ...source, attributeKey: 'luminous_flux', value: { t: 'number', n: 1250, unit: 'lm' } })
  const site = candidate(weight.id, flux.id)
  const ids = [weight.id, flux.id]
  const reader = catalogFacts.readerForTenant(tenantId)
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now().toISOString() })
  async function check() {
    const records = await reader.getMany(ids)
    const facts = new Map([...records].map(([id, f]) => [id, { status: f.status, valid_until: f.validUntil, value: f.value }] as const))
    return runSiteReleaseQa({
      site,
      today: '2026-12-13',
      blockRegistry: coreRegistry,
      facts,
      allowedDomains: ['fixture.example'],
      acceptedLegalDocs: new Set(REQUIRED_LEGAL_DOCS),
      formDeliveryProbeOk: true,
    })
  }
  async function explain(utterance: string, report: QaReport) {
    const snapshot = structuredClone(await reader.getMany(ids))
    const interceptionReasons = report.blockers.map(({ code, pointer, fixHint }) => [code, pointer, fixHint].join(' | '))
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/assistant.chatTurn', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify({ utterance, interceptionReasons }),
      }),
    )
    expect(response.status).toBe(200)
    const turn = (await response.json()) as { data: { answerText: string } }
    expect(turn).toMatchObject({
      ok: true,
      data: {
        intent: 'EXPLAIN_INTERCEPTION',
        mode: 'DIRECT_READONLY_ANSWER',
        confirmationCard: null,
        dataPayload: { reasons: interceptionReasons },
      },
    })
    const text = turn.data.answerText
    for (const reason of interceptionReasons) expect(text).toContain(reason)
    expect(text).toContain('人工确认')
    expect(await reader.getMany(ids)).toStrictEqual(snapshot)
    return text
  }

  function pending(id: string, row: number) {
    return {
      severity: 'blocker',
      code: 'unconfirmed_fact_ref',
      pointer: '/pages/' + home + '/document/locales/en/content/0/props/source/rows/' + row + '/value',
      message: expect.stringContaining(id + ' has status DRAFT'),
      fixHint: expect.stringContaining('Confirm the fact in the fact ledger'),
    }
  }
  const weightRow = pending(weight.id, 0)
  const fluxRow = pending(flux.id, 1)
  const referencedFactIds = [...ids].sort()
  const first = await check()
  expect(first).toMatchObject({ passed: false, referencedFactIds, blockers: [weightRow, fluxRow] })
  await explain('为什么我的网站发布质检被拦截了？', first)

  await confirm(weight.id)
  const second = await check()
  expect(second).toMatchObject({ passed: false, referencedFactIds, blockers: [fluxRow] })
  const answer = await explain('Why was my website release blocked by the QA gate?', second)
  expect(answer).not.toContain(weightRow.pointer)

  await confirm(flux.id)
  expect(await check()).toMatchObject({ passed: true, referencedFactIds, blockers: [], warnings: [] })
  expect((await reader.confirmedFor('PRODUCT', product.id)).map((f) => f.id).sort()).toEqual(referencedFactIds)
  for (const sideEffect of [model, release, action, network]) expect(sideEffect).not.toHaveBeenCalled()
})
