// C7-09 + D1-01/06 + I1-03. In-process cluster only. A buyer has the ordinary contact
// form open when the shop is paused. This does not simulate dual review or email delivery.
import { randomUUID } from 'node:crypto'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('站点暂停后，已打开的联系表单明确失败；已收询盘保留，另一商户正常收件', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn((): never => {
    throw new Error('Only in-process requests are expected')
  })
  vi.stubGlobal('fetch', network)
  let now = Date.parse('2026-12-13T10:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { adapters, tenancy, growthOps, crmInquiries } = cluster.runtime
  const { mail } = adapters
  expect(adapters.profile).toBe('local')
  expect(mail.sandbox).toBe(true)
  const firstEmail = 'purchases@lamps.example'
  const waitingEmail = 'project@fittings.example'
  const otherEmail = 'orders@studio.example'

  async function shop(slug: string, headline: string) {
    const ip = '192.0.2.21'
    const challenge = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly ?? '',
      ip,
      userId: 'owner-' + slug,
      tenantName: headline,
      tenantSlug: slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
    async function rpc<T = unknown>(name: string, input: unknown = {}) {
      const response = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/' + name, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      )
      expect(response.status, name).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: T }
      expect(result.ok, name).toBe(true)
      return result.data
    }
    const form = coreRegistry.get('InquiryForm')
    if (!form) throw new Error('Expected the standard contact form')
    const initialData: PageData = {
      root: { props: { title: headline } },
      content: [
        { type: 'Hero', props: { id: 'hero', _v: 1, headline, media: { kind: 'none' }, align: 'start' } },
        { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
      ],
    }
    const domainHostname = slug + '.sites.neutral-host.test'
    const home = 'https://' + domainHostname + '/'
    await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
    expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })
    const view = () => cluster.fetch(new Request(home))
    async function openForm(buyerEmail: string, message: string) {
      const page = await view()
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('<h1>' + headline + '</h1>')
      const action = [...html.matchAll(/<form\b[^>]*\baction="([^"]+)"/g)].map((m) => m[1]).find((url) => url === '/_api/inquiry')
      if (!action) throw new Error('Expected a rendered inquiry form')
      await mail.addSuppression(tenantId, buyerEmail)
      const request = new Request(new URL(action, home), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.32', 'cf-ipcountry': 'DE', origin: new URL(home).origin },
        body: JSON.stringify({
          entryKind: 'CONTACT_FORM',
          idempotencyKey: randomUUID(),
          buyerName: 'Sample Buyer',
          buyerEmail,
          message,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      })
      return () => cluster.fetch(request)
    }
    const inbox = () => rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list')
    const contacts = () => crmInquiries.listContacts(tenantId)
    const audit = (action: string) => growthOps.auditLedger.queryForTenant(tenantId).filter((row) => row.action === action)
    async function accept(buyerEmail: string, message: string) {
      const submit = await openForm(buyerEmail, message)
      const response = await submit()
      expect(response.status).toBe(201)
      const { inquiryId, status, deduplicated } = (await response.json()) as { inquiryId: string; status: string; deduplicated: boolean }
      expect({ inquiryId, status, deduplicated }).toStrictEqual({ inquiryId: expect.any(String), status: 'NEW', deduplicated: false })
      const items = await inbox()
      expect(items).toMatchObject([
        { tenantId, id: inquiryId, buyerEmail, message, status: 'NEW', mergedSubmissionCount: 1, createdAtIso: new Date(now).toISOString() },
      ])
      expect(audit('inquiry.submitted')).toMatchObject([{ tenantId, actorKind: 'BUYER', targetId: inquiryId }])
      return items
    }
    return { tenantId, view, openForm, inbox, contacts, audit, accept }
  }

  const a = await shop('fixture-harbor', 'Harbor lamps')
  const b = await shop('fixture-studio', 'Studio lights')
  const receipts = vi.spyOn(mail, 'sendMail')
  const before = await a.accept(firstEmail, 'Could you quote fifty amber lamps?')
  const originalContacts = structuredClone(a.contacts())
  expect(originalContacts).toMatchObject([{ email: firstEmail, inquiryCount: 1 }])
  expect(await b.inbox()).toEqual([])
  const pending = await a.openForm(waitingEmail, 'Are brass fittings available?')
  expect(receipts).toHaveBeenCalledTimes(1)

  now += 60_000
  const staffId = 'fixture-operator'
  const operator = randomUUID()
  cluster.registerOpsBearerToken(operator, { staffId, staffRole: 'PLATFORM_ADMIN' })
  const ticketId = 'TICKET-FIXTURE-104'
  const reason = 'Approved local pause fixture'
  const result = await cluster.fetch(
    new Request('https://ops.platform.local/api/rpc/ops.emergencyFreezeTenant', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json', 'x-ops-ticket-id': ticketId, 'x-ops-reason': reason },
      body: JSON.stringify({ tenantId: a.tenantId, ticketId, reason }),
    }),
  )
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ ok: true, data: { siteFrozen: true } })
  const paused = await a.view()
  const declined = await pending()
  for (const response of [paused, declined]) {
    expect(response.status).toBe(451)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-robots-tag')).toContain('noindex')
  }
  const html = await paused.text()
  expect(html).toContain('This site is currently unavailable')
  for (const text of ['<form', ticketId, reason, 'Harbor lamps']) expect(html).not.toContain(text)
  expect(await declined.json()).toStrictEqual({ code: 'forbidden', message: 'Storefront is currently unavailable' })
  expect(receipts).toHaveBeenCalledTimes(1)
  expect(await a.inbox()).toStrictEqual(before)

  now += 60_000
  await b.accept(otherEmail, 'Can you provide a sample of the studio light?')
  expect(await a.inbox()).toStrictEqual(before)
  expect(a.contacts()).toStrictEqual(originalContacts)
  expect(a.audit('inquiry.submitted')).toHaveLength(1)
  expect(a.audit('tenant.emergency_freeze')).toMatchObject([
    { tenantId: a.tenantId, actorKind: 'STAFF', actorId: staffId, targetType: 'TENANT', targetId: a.tenantId },
  ])
  expect(b.audit('tenant.emergency_freeze')).toEqual([])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(receipts.mock.calls.map(([request]) => request.to)).toEqual([firstEmail, otherEmail])
  expect(receipts.mock.settledResults).toMatchObject([firstEmail, otherEmail].map(() => ({ type: 'rejected', value: { code: 'gate_blocked' } })))
  for (const shop of [a, b]) expect(mail.listInboxForTenant(shop.tenantId)).toEqual([])
  expect(network).not.toHaveBeenCalled()
})
