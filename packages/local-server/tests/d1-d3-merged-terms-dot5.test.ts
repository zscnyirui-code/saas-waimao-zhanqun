// D1-01/06 → D2-07 → D3-01/02. Real in-process Worker and merchant RPC;
// product selections use JSON, the intervening contact note uses standard multipart.
// Not a browser, persistent draft editor, live captcha or outbound sales channel.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the first model’s terms through a contact note, then asks for confirmation when another model joins the same inquiry', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn((): never => {
    throw new Error('Offline fixture only')
  })
  vi.stubGlobal('fetch', external)
  let time = Date.parse('2026-12-14T09:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { adapters, tenancy, siteEngine, catalogFacts, crmInquiries, growthOps, modelGateway } = cluster.runtime
  expect(adapters.mail.sandbox && adapters.turnstile.sandbox).toBe(true)
  const model = vi.spyOn(modelGateway, 'invoke').mockRejectedValue(new Error('No model call expected'))
  const ip = '192.0.2.74'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@fixture-lamps.example.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-sample-shop',
    tenantName: 'Sample shop',
    tenantSlug: 'sample-terms',
    idempotencyKey: 'register-fixture-sample-shop',
  })
  const tenantId = tenant.id
  const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
  await siteEngine.publishStaticRelease({
    tenantId,
    releaseId: 'fixture-terms',
    trustLevel: 'T0',
    files: { 'index.html': { content: 'Sample shop', contentType: 'text/html' } },
  })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  async function rpc<T>(name: string, input: unknown = {}) {
    const res = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    expect(res.status, name).toBe(200)
    const envelope = (await res.json()) as { ok: boolean; data: T }
    expect(envelope.ok, name).toBe(true)
    return envelope.data
  }

  // Prices and lead times are genuine, but none of the two products has the other one's terms.
  async function item(modelCode: string, price: number, days: number) {
    const { id } = catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] })
    async function fact(attributeKey: string, n: number, unit: string) {
      const row = await catalogFacts.createCandidateFact({
        tenantId,
        actor: { type: 'USER', id: owner.userId },
        subjectType: 'PRODUCT',
        subjectId: id,
        attributeKey,
        value: { t: 'number', n, unit },
        sourceKind: 'MERCHANT_INPUT',
      })
      expect(
        await rpc('facts.confirm', { factId: row.id, confirmedAtIso: new Date(time).toISOString(), evidence: { evidenceFileId: 'fixture-' + modelCode } }),
      ).toMatchObject({ confirmed: { id: row.id, subjectId: id, attributeKey, status: 'CONFIRMED' } })
      return { id: row.id, line: '- ' + attributeKey + ': ' + n + ' ' + unit }
    }
    return { id, price: await fact('unit_price', price, 'USD'), lead: await fact('lead_time_days', days, 'days') }
  }
  const desk = await item('DESK-A', 18, 12)
  const clip = await item('CLIP-B', 25, 20)
  expect(desk.id).not.toBe(clip.id)
  const first = { buyerName: 'Casey', buyerEmail: 'casey@buyers.example.test' }
  const other = { buyerName: 'Robin', buyerEmail: 'robin@buyers.example.test' }
  for (const buyer of [first, other]) await adapters.mail.addSuppression(tenantId, buyer.buyerEmail)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const deskRequest = 'Can you confirm price and lead time for DESK-A?'
  const note = 'We are planning a showroom refit.'
  const addClip = 'Please include CLIP-B as well.'
  const clipRequest = 'Could you quote CLIP-B?'
  async function submit(body: FormData | string, replay = false) {
    time += 30000
    const headers = new Headers({ 'cf-connecting-ip': '198.51.100.52', 'cf-ipcountry': 'SE' })
    if (typeof body === 'string') headers.set('content-type', 'application/json')
    const res = await cluster.fetch(new Request('https://' + host + '/_api/inquiry', { method: 'POST', headers, body }))
    expect(res.status).toBe(replay ? 200 : 201)
    const receipt = (await res.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: replay, status: 'NEW' })
    return receipt.inquiryId
  }
  const product = (buyer: typeof first, idempotencyKey: string, message: string, id: string) =>
    JSON.stringify({
      ...buyer,
      idempotencyKey,
      message,
      entryKind: 'QUOTE_FORM',
      productIds: [id],
      turnstileVerified: true,
      hasValidMxRecord: true,
    })
  function contact() {
    const form = new FormData()
    form.set('name', first.buyerName)
    form.set('email', first.buyerEmail)
    form.set('message', note)
    form.set('consent', 'on')
    form.set('idempotencyKey', 'contact-note')
    form.set('cf-turnstile-response', 'test-turnstile-pass')
    return form
  }

  const inbox = () => rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list')
  const inquiryId = await submit(product(first, 'initial-desk', deskRequest, desk.id))
  const controlId = await submit(product(other, 'only-clip', clipRequest, clip.id))
  expect(controlId).not.toBe(inquiryId)
  async function checkInbox(messages: string[], productIds: string[]) {
    const rows = await inbox()
    expect(rows).toHaveLength(2)
    const pending = { status: 'NEW', firstRespondedAtIso: null }
    expect(rows.find((row) => row.id === inquiryId)).toMatchObject({
      ...first,
      ...pending,
      message: messages.join('\n\n---\n'),
      mergedSubmissionCount: messages.length,
      productIds,
    })
    expect(rows.find((row) => row.id === controlId)).toMatchObject({
      ...other,
      ...pending,
      message: clipRequest,
      mergedSubmissionCount: 1,
      productIds: [clip.id],
    })
    return rows
  }

  const audits = () => growthOps.auditLedger.queryForTenant(tenantId).filter((entry) => entry.action === 'inquiry.reply_drafted')
  async function draft(id: string, buyer: string, text: string, facts: (typeof desk.price)[], expected = text) {
    const before = await inbox()
    const sent = mail.mock.calls.length
    const logs = audits().length
    const referencedFactIds = facts.map((f) => f.id)
    const data = await rpc('inquiries.draftReply', { inquiryId: id, templateBody: text, referencedFactIds })
    // The verified-facts section stays separate. It does not support a joint commercial promise.
    expect(data).toStrictEqual({
      draftText: [
        'Dear ' + buyer + ',',
        '',
        expected,
        '',
        'Verified product & company facts:',
        ...facts.map((f) => f.line),
        '',
        'Best regards,',
        'Sales Team',
      ].join('\n'),
    })
    expect(audits().slice(logs)).toMatchObject([{ actorId: owner.userId, targetType: 'inquiry', targetId: id, safeMetadata: { referencedFactIds } }])
    expect(await inbox()).toStrictEqual(before)
    expect(mail.mock.calls).toHaveLength(sent)
  }
  const deskTerms = 'The unit price is USD 18 and lead time is 12 days.'
  const deskFacts = [desk.price, desk.lead]
  await checkInbox([deskRequest], [desk.id])
  await draft(inquiryId, first.buyerName, deskTerms, deskFacts)
  expect(await submit(contact())).toBe(inquiryId)
  const single = await checkInbox([deskRequest, note], [desk.id])
  expect(await submit(contact(), true)).toBe(inquiryId)
  expect(await inbox()).toStrictEqual(single)
  await draft(inquiryId, first.buyerName, deskTerms, deskFacts)

  const supplement = product(first, 'add-clip', addClip, clip.id)
  expect(await submit(supplement)).toBe(inquiryId)
  const mixed = await checkInbox([deskRequest, note, addClip], [desk.id, clip.id])
  const pendingTerms = 'The unit price is [PRICE] and lead time is [LEAD_TIME].'
  await draft(inquiryId, first.buyerName, deskTerms, deskFacts, pendingTerms)
  expect(await submit(supplement, true)).toBe(inquiryId)
  expect(await inbox()).toStrictEqual(mixed)
  await draft(inquiryId, first.buyerName, 'The unit price is USD 18 and lead time is 20 days.', [desk.price, clip.lead], pendingTerms)
  await draft(controlId, other.buyerName, 'The unit price is USD 25 and lead time is 20 days.', [clip.price, clip.lead])
  expect(audits()).toHaveLength(5)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(mail).toHaveBeenCalledTimes(4)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(model).not.toHaveBeenCalled()
  expect(external).not.toHaveBeenCalled()
})
