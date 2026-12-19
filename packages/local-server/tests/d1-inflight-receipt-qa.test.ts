// D1-06 / D2-01,02: an explicit JSON Worker request, in-memory CRM and the owner's inbox RPC.
// This is not a browser retry policy, a real verification provider, mail delivery or durable storage.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function latch() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, wait }
}

it.each(['after', 'during'] as const)('counts identical retries once %s the initial acknowledgement, independently per merchant', async (when) => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn((): never => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-14T08:30:00Z') })
  const { tenancy, siteEngine, adapters, crmInquiries } = cluster.runtime
  const { mail } = adapters
  expect(mail.sandbox).toBe(true)
  const buyerEmail = 'buyer@lighting.example.test'

  async function shop(slug: string, message: string) {
    const ip = '192.0.2.14'
    const challenge = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const { owner, tenant } = await tenancy.registerWithOtp({
      ip,
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly ?? '',
      userId: 'owner-' + slug,
      tenantSlug: slug,
      tenantName: slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
    const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
    await siteEngine.publishStaticRelease({
      tenantId,
      releaseId: 'release-' + slug,
      trustLevel: 'T0',
      files: { 'index.html': { content: slug, contentType: 'text/html' } },
    })
    await mail.addSuppression(tenantId, buyerEmail)
    const body = JSON.stringify({
      idempotencyKey: 'one-buyer-request',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Sam',
      buyerEmail,
      message,
      turnstileVerified: true,
      hasValidMxRecord: true,
    })
    async function submit() {
      const result = await cluster.fetch(
        new Request('https://' + host + '/_api/inquiry', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.16' },
          body,
        }),
      )
      const { inquiryId, deduplicated, status } = (await result.json()) as { inquiryId: string; deduplicated: boolean; status: string }
      expect(inquiryId).toMatch(/\S/)
      expect(status).toBe('NEW')
      return { http: result.status, inquiryId, deduplicated }
    }
    async function checkInbox(id: string) {
      const response = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/inquiries.list', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
          body: '{}',
        }),
      )
      expect(response.status).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: ReturnType<typeof crmInquiries.listMerchantInquiries> }
      expect(result.ok).toBe(true)
      expect.soft(result.data).toMatchObject([{ id, tenantId, message, buyerEmail, mergedSubmissionCount: 1 }])
      expect(mail.listInboxForTenant(tenantId)).toHaveLength(0)
    }
    return { submit, checkInbox }
  }

  const a = await shop('lamp-desk', 'Please quote the adjustable desk lamp.')
  const b = await shop('lamp-wall', 'Please quote the square wall lamp.')
  // Delay only the first sandbox adapter call. Never substitute the intake, HTTP reply or merchant read.
  const entered = latch()
  const resume = latch()
  const suppressed = mail.sendMail.bind(mail)
  const attempts = vi.spyOn(mail, 'sendMail').mockImplementationOnce(async (input) => {
    entered.open()
    await resume.wait
    return suppressed(input)
  })

  const original = a.submit()
  async function retryAndControl() {
    try {
      if (when === 'after') {
        resume.open()
        await original
      } else {
        await Promise.race([entered.wait, original])
        expect(attempts).toHaveBeenCalledTimes(1)
      }
      // Keep the first request in flight through an independent merchant's round trip.
      return await Promise.all([a.submit(), b.submit().finally(resume.open)])
    } finally {
      resume.open()
    }
  }

  const [first, [replay, control]] = await Promise.all([original, retryAndControl()])
  expect(first).toMatchObject({ http: 201, deduplicated: false })
  expect(control).toMatchObject({ http: 201, deduplicated: false })
  expect(control.inquiryId).not.toBe(first.inquiryId)
  expect.soft(replay).toEqual({ http: 200, deduplicated: true, inquiryId: first.inquiryId })
  await a.checkInbox(first.inquiryId)
  await b.checkInbox(control.inquiryId)
  expect(external).not.toHaveBeenCalled()
})
