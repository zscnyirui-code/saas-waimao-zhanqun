// G3-02 / G4-01 / D1-05..07. Local Worker fixture only; read the CRM and digest independently.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const firstAt = '2026-12-13T23:59:30.000Z'
const article = 'fixture-desk-article'
const buyer = 'purchasing@fixture-office.test'
const colleague = 'engineering@fixture-office.test'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected network or model call')
  })
  vi.stubGlobal('fetch', offline)
  let clock = Date.parse(firstAt)
  const runtime = createPlatformBackendRuntime({ now: () => new Date(clock) })
  const { tenancy, adapters, crmInquiries: crm, growthOps } = runtime
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  expect(adapters.mail.sandbox).toBe(true)
  expect(adapters.edgeKv.impl).toBe('builtin')
  const worker = createStorefrontWorker({ runtime, nowMs: () => clock })

  async function shop(label: string) {
    const ip = '192.0.2.16'
    const otp = await tenancy.requestLoginOtp({ ip, email: `owner@${label}.test` })
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: label + '-owner',
      tenantName: label,
      tenantSlug: label,
      idempotencyKey: label + '-registration',
    })
    const tenantId = tenant.id
    const ctx = tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: label + '-inbox' })
    const hostname = label + '.example.test'
    await adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: label, storagePrefix: label + '/' })
    for (const address of [buyer, colleague]) await adapters.mail.addSuppression(tenantId, address)
    const post = (path: 'pageview' | 'inquiry', body: object) =>
      worker.fetch(
        new Request('https://' + hostname + '/_api/' + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', 'cf-connecting-ip': '198.51.100.84', 'cf-ipcountry': 'VN' },
          body: JSON.stringify(body),
        }),
      )
    async function visit(socialPostId?: string) {
      const response = await post('pageview', { pathname: '/', socialPostId })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ counted: true })
    }
    async function submit(
      idempotencyKey: string,
      {
        buyerEmail = buyer,
        message = 'Please quote our desk lamps.',
        sourceSocialPostId,
        syntheticProbe,
        replay = false,
        status = 'NEW',
      }: { buyerEmail?: string; message?: string; sourceSocialPostId?: string; syntheticProbe?: boolean; replay?: boolean; status?: 'NEW' | 'SPAM' } = {},
    ) {
      const response = await post('inquiry', {
        entryKind: 'CONTACT_FORM',
        idempotencyKey,
        buyerEmail,
        buyerName: 'Alex',
        message,
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceSocialPostId,
        syntheticProbe,
      })
      expect(response.status).toBe(replay ? 200 : 201)
      const receipt = (await response.json()) as { inquiryId: string }
      expect(receipt).toMatchObject({ inquiryId: expect.any(String), status, deduplicated: replay })
      return receipt.inquiryId
    }
    function digest(totalVisits: number, totalInquiries: number, socialAttributedVisits: number, socialAttributedInquiries: number, conversionRateBps: number) {
      expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
      expect(offline).not.toHaveBeenCalled()
      expect.soft(growthOps.buildWeeklyDigest(tenantId)).toMatchObject({
        tenantId,
        totalVisits,
        totalInquiries,
        socialAttributedVisits,
        socialAttributedInquiries,
        conversionRateBps,
      })
    }
    return { tenantId, visit, submit, digest, inbox: () => crm.listMerchantInquiries(ctx, { includeSpam: true }) }
  }
  return {
    shop,
    crm,
    at: (iso: string) => {
      clock = Date.parse(iso)
    },
  }
}

it('两家商户共用合成买家和提交键，直访与社媒各自计数，同一商户的第二条有效询盘另计', async () => {
  const { shop } = fixture()
  const a = await shop('fixture-north')
  const b = await shop('fixture-south')
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.visit(article)
  a.digest(1, 0, 1, 0, 0)
  const social = await a.submit('fixture-first', { sourceSocialPostId: article })
  expect(a.inbox()).toMatchObject([{ tenantId: a.tenantId, id: social, sourceSocialPostId: article, mergedSubmissionCount: 1 }])
  a.digest(1, 1, 1, 1, 10_000)
  expect(b.inbox()).toHaveLength(0)
  b.digest(0, 0, 0, 0, 0)

  await b.visit()
  const direct = await b.submit('fixture-first')
  expect(b.inbox()).toMatchObject([{ tenantId: b.tenantId, id: direct, sourceSocialPostId: null, mergedSubmissionCount: 1 }])
  b.digest(1, 1, 0, 0, 10_000)
  await a.visit()
  a.digest(2, 1, 1, 1, 5_000)
  const second = await a.submit('fixture-second', { buyerEmail: colleague, message: 'Which desk lamps are available in white?' })
  expect(second).not.toBe(social)
  expect(a.inbox()).toHaveLength(2)
  expect(a.inbox().find((row) => row.id === second)).toMatchObject({ tenantId: a.tenantId, sourceSocialPostId: null })
  a.digest(2, 2, 1, 1, 10_000)
  expect(b.inbox()).toHaveLength(1)
  b.digest(1, 1, 0, 0, 10_000)
})

it('跨 UTC 零点重放、补充均保留原帖和首日；第七个 UTC 日末仍计，下一秒滚出而收件箱保留', async () => {
  const { shop, at } = fixture()
  const a = await shop('fixture-calendar')
  await a.visit(article)
  const initial = { sourceSocialPostId: article }
  const id = await a.submit('fixture-quote', initial)
  const original = { id, status: 'NEW', createdAtIso: firstAt, sourceSocialPostId: article, syntheticProbe: false, quarantinedAsSpam: false }
  expect(a.inbox()).toMatchObject([{ ...original, mergedSubmissionCount: 1 }])
  a.digest(1, 1, 1, 1, 10_000)

  at('2026-12-14T00:00:15.000Z')
  expect(await a.submit('fixture-quote', { ...initial, replay: true })).toBe(id)
  expect(a.inbox()).toMatchObject([{ ...original, mergedSubmissionCount: 1 }])
  a.digest(1, 1, 1, 1, 10_000)
  at('2026-12-14T00:00:30.000Z')
  const more = { message: 'Please include the available finishes.', sourceSocialPostId: 'fixture-later-article' }
  expect(await a.submit('fixture-finishes', more)).toBe(id)
  expect(a.inbox()).toMatchObject([{ ...original, mergedSubmissionCount: 2 }])
  a.digest(1, 1, 1, 1, 10_000)
  expect(await a.submit('fixture-finishes', { ...more, replay: true })).toBe(id)
  expect(a.inbox()).toMatchObject([{ ...original, mergedSubmissionCount: 2 }])
  a.digest(1, 1, 1, 1, 10_000)

  at('2026-12-19T23:59:59.000Z')
  a.digest(1, 1, 1, 1, 10_000)
  at('2026-12-20T00:00:00.000Z')
  a.digest(0, 0, 0, 0, 0)
  expect(a.inbox()).toMatchObject([{ ...original, mergedSubmissionCount: 2 }])
})

it('合成探针和已隔离的 CRM 回执均不能产生有效询盘或社媒转化', async () => {
  const { shop, crm } = fixture()
  const a = await shop('fixture-excluded')
  await a.visit(article)
  const submissions = vi.spyOn(crm, 'submitInquiry')
  const probe = await a.submit('fixture-probe', { sourceSocialPostId: article, syntheticProbe: true })
  const saved = await submissions.mock.results[0]?.value
  if (!saved) throw new Error('Expected the local CRM probe receipt')
  expect(saved.inquiry).toMatchObject({ id: probe, syntheticProbe: true, quarantinedAsSpam: false, sourceSocialPostId: article })
  expect(a.inbox()).toHaveLength(0)
  a.digest(1, 0, 1, 0, 0)

  // Only this already-classified result is a stub. No spam scoring or filtering is tested here.
  const id = 'fixture-quarantine'
  submissions.mockResolvedValueOnce({
    ...saved,
    deduplicated: false,
    inquiry: { ...saved.inquiry, id, syntheticProbe: false, status: 'SPAM', quarantinedAsSpam: true },
  })
  expect(await a.submit('fixture-quarantine', { sourceSocialPostId: article, status: 'SPAM' })).toBe(id)
  a.digest(1, 0, 1, 0, 0)
})
