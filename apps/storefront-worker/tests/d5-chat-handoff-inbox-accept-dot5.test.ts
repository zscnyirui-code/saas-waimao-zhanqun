// D5-02 → D1-04/06 → D2-01 / D4-01. The buyer deliberately submits a second request.
// This is not automatic extraction from chat: the inquiry API has no chat-session binding.
import type { TenantContext } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const email = 'purchasing@fixture-buyer.test'
const question = '請問這款燈具的報價？'
const order = { buyerName: 'Fixture buyer', buyerEmail: email, requestedQuantity: 300, entryKind: 'AI_CHAT_HANDOFF', idempotencyKey: 'buyer-confirmed' }

afterEach(() => {
  vi.unstubAllEnvs()
})

function createLocalDesks() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const runtime = createPlatformBackendRuntime()
  const { mail, edgeKv } = runtime.adapters
  expect(mail.sandbox).toBe(true)
  const worker = createStorefrontWorker({ runtime })

  async function desk(label: string, tenantId: string) {
    // Seed only the local host mapping; all chat and inquiry traffic goes through Worker.fetch.
    const hostname = label + '.example.test'
    await edgeKv.putRoute({ hostname, tenantId, releaseId: label, storagePrefix: label + '/' })
    const owner: TenantContext = {
      tenantId,
      userId: 'owner-' + label,
      membershipId: 'member-' + label,
      role: 'OWNER',
      grants: [],
      trustLevel: 'T0',
      locale: 'zh-CN',
      timeZone: 'Asia/Shanghai',
      requestId: 'read-' + label,
      ip: '192.0.2.28',
      country: 'CN',
    }
    const message = question + ' 300 units, model ' + label
    const post = (path: 'chat' | 'inquiry', body: object) =>
      worker.fetch(
        new Request('https://' + hostname + '/_api/' + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-ipcountry': 'TW' },
          body: JSON.stringify(body),
        }),
      )
    const inbox = () => runtime.crmInquiries.listMerchantInquiries(owner, { includeSpam: true })
    const contacts = () => runtime.crmInquiries.listContacts(tenantId)
    const audit = () => runtime.growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.targetType === 'inquiry')
    const receipts = () => mail.listInboxForTenant(tenantId)
    function expectEmpty() {
      expect(inbox()).toStrictEqual([])
      expect(contacts()).toStrictEqual([])
      expect(audit()).toStrictEqual([])
      expect(receipts()).toStrictEqual([])
    }

    async function ask() {
      const response = await post('chat', { sessionId: 'fixture-chat', visitorMessage: question })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ aiDisclosureIncluded: true, mode: 'LEAD_CAPTURE_PROMPT' })
      expectEmpty()
    }

    const confirm = (turnstileVerified: boolean) => post('inquiry', { ...order, message, turnstileVerified })
    async function submit() {
      const response = await confirm(true)
      expect(response.status).toBe(201)
      const body = (await response.json()) as { inquiryId: string }
      expect(body).toMatchObject({ inquiryId: expect.any(String), deduplicated: false, status: 'NEW' })
      return body.inquiryId
    }

    function expectOne(id: string) {
      const rows = runtime.crmInquiries.listMerchantInquiries(owner)
      expect(rows).toMatchObject([{ id, tenantId, buyerEmail: email, message, mergedSubmissionCount: 1, status: 'NEW', firstRespondedAtIso: null }])
      expect(inbox()).toHaveLength(1)
      expect(rows[0]?.contactId).toEqual(expect.any(String))
      expect(contacts()).toMatchObject([{ id: rows[0]?.contactId, tenantId, email, inquiryCount: 1 }])
      expect(audit()).toMatchObject([{ actorKind: 'BUYER', targetId: id, action: 'inquiry.submitted', safeMetadata: { entryKind: 'AI_CHAT_HANDOFF' } }])
      expect(JSON.stringify(audit())).not.toContain(email)
      expect(JSON.stringify(audit())).not.toContain(message)
      expect(receipts()).toMatchObject([{ tenantId, sandbox: true, to: email }])
      return rows[0]?.contactId
    }
    return { ask, confirm, submit, expectEmpty, expectOne }
  }
  return desk
}

it('keeps a chat prompt and a failed verification out of the inbox; explicit retry creates one traceable lead', async () => {
  const createDesk = createLocalDesks()
  const desk = await createDesk('alpha', 'd5020000-0000-4000-8000-000000000001')
  await desk.ask()
  expect((await desk.confirm(false)).status).toBe(403)
  desk.expectEmpty()
  const id = await desk.submit()
  const contact = desk.expectOne(id)
  const replay = await desk.confirm(true)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ inquiryId: id, deduplicated: true })
  expect(desk.expectOne(id)).toBe(contact)
})

it('separates explicit handoffs on two storefronts with the same chat session name, email and submission key', async () => {
  const desk = createLocalDesks()
  const a = await desk('alpha', 'd5020000-0000-4000-8000-000000000001')
  const b = await desk('beta', 'd5020000-0000-4000-8000-000000000002')
  await a.ask()
  await b.ask()
  const first = await a.submit()
  b.expectEmpty()
  const second = await b.submit()
  expect(first).not.toBe(second)
  expect(a.expectOne(first)).not.toBe(b.expectOne(second))
})
