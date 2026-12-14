// D1-06/12, D2-02/07. The optional company belongs to an inquiry, not to the shared contact.
// Local verified-contact fixture only; no browser, live form verification, external mail or PostgreSQL.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('同一采购联系人分两次询价：各自补填公司名后只更新对应会话，逆序重放不串单', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn((): never => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)

  let now = Date.parse('2026-12-14T08:00:00.000Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { adapters, tenancy, siteEngine, crmInquiries } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.47'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@catalog.example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'catalog-owner',
    tenantName: 'Catalog Studio',
    tenantSlug: 'catalog-studio',
    idempotencyKey: 'register-catalog-studio',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
  await siteEngine.publishStaticRelease({
    tenantId,
    releaseId: 'catalog-fixture',
    trustLevel: 'T1',
    files: { 'index.html': { content: '<!doctype html><html lang="en"><body>Catalog</body></html>', contentType: 'text/html' } },
  })
  const buyerEmail = 'purchasing@group.example.test'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const receipts = vi.spyOn(adapters.mail, 'sendMail')
  type Submission = { idempotencyKey: string; message: string; companyName?: string }
  async function submit(input: Submission, replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + host + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.57', 'cf-ipcountry': 'BE' },
        body: JSON.stringify({ entryKind: 'CONTACT_FORM', buyerEmail, buyerName: 'Sam', turnstileVerified: true, hasValidMxRecord: true, ...input }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toEqual({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay, intentTier: expect.any(String) })
    return receipt.inquiryId
  }
  async function inbox() {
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
    return result.data
  }

  const projects = [
    { project: 'pier', question: 'Are the pier lamps available in green?', detail: 'We need the outdoor range.', companyName: 'Harbor West BV' },
    { project: 'gallery', question: 'Can we see the gallery pendant catalogue?', detail: 'Please include the glass range.', companyName: 'Arc & Light GmbH' },
  ]
  const history: { submission: Submission; id: string }[] = []
  type Row = Awaited<ReturnType<typeof inbox>>[number]
  const completed: Row[] = []
  let contactId: string | undefined
  for (const { project, question, detail, companyName } of projects) {
    const createdAtIso = new Date(now).toISOString()
    const initial = { idempotencyKey: project + '-start', message: question }
    const id = await submit(initial)
    expect(completed.map((row) => row.id)).not.toContain(id)
    const before = await inbox()
    expect(before).toHaveLength(completed.length + 1)
    const blank = before.find((row) => row.id === id)
    if (!blank) throw new Error('Missing initial inquiry')
    contactId ??= blank.contactId
    const same = { id, createdAtIso, buyerEmail, contactId, inferredCompanyDomain: 'group.example.test' }
    expect(blank).toMatchObject({ ...same, message: question, mergedSubmissionCount: 1 })
    expect(blank).not.toHaveProperty('companyName')
    expect(blank.intentReasons).not.toContain('company_name_provided')
    for (const old of completed) expect(before.find((row) => row.id === old.id)).toStrictEqual(old)

    now += 60_000
    const supplement = { idempotencyKey: project + '-followup', message: detail, companyName }
    expect(await submit(supplement)).toBe(id)
    const after = await inbox()
    expect(after).toHaveLength(before.length)
    const filled = after.find((row) => row.id === id)
    if (!filled) throw new Error('Missing supplemented inquiry')
    expect(filled).toMatchObject({ ...same, companyName, mergedSubmissionCount: 2 })
    expect(filled.message.split(question)).toHaveLength(2)
    expect(filled.message.split(detail)).toHaveLength(2)
    expect(filled.message.indexOf(question)).toBeLessThan(filled.message.indexOf(detail))
    expect(filled.intentReasons.filter((reason) => reason === 'company_name_provided')).toHaveLength(1)
    for (const old of completed) expect(after.find((row) => row.id === old.id)).toStrictEqual(old)
    completed.push(filled)
    history.push({ submission: initial, id }, { submission: supplement, id })
    expect(crmInquiries.listContacts(tenantId)).toMatchObject([{ id: contactId, email: buyerEmail, inquiryCount: completed.length }])
    now += 86_400_000
  }

  expect(completed).toHaveLength(2)
  const originalRows = await inbox()
  for (const { submission, id } of history.reverse()) expect(await submit(submission, true)).toBe(id)
  expect(await inbox()).toStrictEqual(originalRows)
  expect(crmInquiries.listContacts(tenantId)).toMatchObject([{ id: contactId, email: buyerEmail, inquiryCount: 2 }])
  expect(receipts).toHaveBeenCalledTimes(4)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(network).not.toHaveBeenCalled()
})
