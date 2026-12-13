// D4-01/05 + D2-02/07: the Worker and the merchant's company view use one in-memory CRM.
// Only the local host mapping and buyer submissions are fixtures. No contact import or real mail.
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('企业预录联系人首次询盘沿用原分级；同事独立建档，补充署名更新联系人但保留原询盘署名', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected network or model call')
  })
  vi.stubGlobal('fetch', offline)
  let clock = Date.parse('2026-12-13T10:00:00Z')
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, crmInquiries: crm, growthOps, catalogFacts, adapters, wallet } = runtime
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  expect(adapters.mail.sandbox).toBe(true)
  expect(adapters.edgeKv.impl).toBe('builtin')
  const ip = '192.0.2.16'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@merchant-fixture.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-office-owner',
    tenantSlug: 'fixture-office',
    tenantName: 'Fixture Office',
    idempotencyKey: 'fixture-office-register',
  })
  const tenantId = tenant.id
  const merchant = tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: 'fixture-contacts' })
  const hub = createNotificationsAndCrmProHub({
    crm,
    now,
    mail: adapters.mail,
    audit: growthOps.auditLedger,
    factsForTenant: (id) => catalogFacts.readerForTenant(id),
    walletForTenant: (id) => wallet.gateForTenant(id),
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })
  const gate = wallet.gateForTenant(tenantId)
  expect((await gate.available())?.availableMicros ?? 0).toBe(0)
  const charge = vi.spyOn(gate, 'charge')
  const hostname = 'fixture-office.example.test'
  await adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'fixture-contact', storagePrefix: 'fixture-contact/' })
  const worker = createStorefrontWorker({ runtime, nowMs: () => clock })
  const companyDomain = 'fixture-design.example'
  const purchasing = 'purchasing@' + companyDomain
  const engineering = 'engineering@' + companyDomain
  for (const address of [purchasing, engineering]) await adapters.mail.addSuppression(tenantId, address)
  const inbox = () => crm.listMerchantInquiries(merchant)
  const company = (totalInquiries: number) => {
    const groups = hub.listCompanyAccountsByDomain(merchant)
    expect(groups).toMatchObject([{ tenantId, companyDomain, totalInquiries }])
    const account = groups[0]
    if (!account) throw new Error('Company missing from the merchant account')
    return account.contacts
  }
  const submit = async (buyerEmail: string, buyerName: string, message: string, idempotencyKey: string, replay = false) => {
    clock += 30_000
    const response = await worker.fetch(
      new Request('https://' + hostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.84', 'cf-ipcountry': 'VN' },
        body: JSON.stringify({ entryKind: 'CONTACT_FORM', idempotencyKey, buyerEmail, buyerName, message, turnstileVerified: true, hasValidMxRecord: true }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
    return receipt.inquiryId
  }
  const profile = { jobTitle: 'Purchasing lead', tierTag: 'VIP' } as const
  await hub.enrichAndTagContact(merchant, { email: purchasing, name: 'Procurement desk', ...profile })
  const seed = company(0)
  expect(seed).toMatchObject([{ email: purchasing, name: 'Procurement desk', ...profile, inquiryCount: 0 }])
  const existing = seed[0]?.contactId
  if (!existing) throw new Error('Expected a saved pre-inquiry contact')
  expect(inbox()).toStrictEqual([])

  const question = 'Which desk lamps are available in white?'
  const first = await submit(purchasing.toUpperCase(), 'Alex', question, 'fixture-colour')
  const lead = { ...profile, contactId: existing, email: purchasing, name: 'Alex', inquiryCount: 1 }
  expect(company(1)).toStrictEqual([lead])
  expect(inbox()).toMatchObject([{ id: first, buyerName: 'Alex', buyerEmail: purchasing, contactId: existing, message: question, mergedSubmissionCount: 1 }])
  const other = await submit(engineering, 'Jo', 'Do you have a drawing for the mounting bracket?', 'fixture-bracket')
  expect(other).not.toBe(first)
  const colleague = inbox().find((row) => row.id === other)
  if (!colleague) throw new Error('Missing second inquiry')
  expect(colleague.contactId).not.toBe(existing)
  const second = { contactId: colleague.contactId, email: engineering, name: 'Jo', jobTitle: null, tierTag: 'NORMAL', inquiryCount: 1 }
  expect(company(2)).toHaveLength(2)
  expect(company(2)).toEqual(expect.arrayContaining([lead, second]))

  const more = 'Please include available finishes for the same desk lamps.'
  const supplement = (replay = false) => submit(purchasing, 'Alex Chen', more, 'fixture-finishes', replay)
  expect(await supplement()).toBe(first)
  const snapshot = () => {
    const people = company(2)
    expect(people).toHaveLength(2)
    expect(people).toEqual(expect.arrayContaining([{ ...lead, name: 'Alex Chen' }, second]))
    const rows = inbox()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.id === other)).toStrictEqual(colleague)
    const original = rows.find((row) => row.id === first)
    expect(original).toMatchObject({ contactId: existing, buyerName: 'Alex', buyerEmail: purchasing, mergedSubmissionCount: 2, firstRespondedAtIso: null })
    expect(original?.message.split('\n\n---\n')).toStrictEqual([question, more])
    const contacts = crm.listContacts(tenantId)
    expect(contacts).toHaveLength(2)
    expect(contacts.find((row) => row.id === existing)).toMatchObject({ name: 'Alex Chen', inquiryCount: 1, companyDomain })
    return { rows, people, contacts }
  }
  const saved = snapshot()
  expect(await supplement(true)).toBe(first)
  expect(snapshot()).toStrictEqual(saved)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(charge).not.toHaveBeenCalled()
  expect(offline).not.toHaveBeenCalled()
})
