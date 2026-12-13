// D2-01/03/04/05/07: local Worker intake and member RPC reads share the in-memory CRM.
// A rep explicitly reopens the lost lead via the service. A buyer POST alone does not do that.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps a reopened negotiation with its rep and original response time; the next buyer gets the next rep', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn((): never => {
    throw new Error('Unexpected external call')
  })
  vi.stubGlobal('fetch', outbound)
  const start = Date.parse('2031-05-13T10:00:00Z')
  const minute = 60_000
  const iso = (minutes: number) => new Date(start + minutes * minute).toISOString()
  let time = start
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, crmInquiries: crm, adapters, growthOps } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)

  const slug = 'reopened-inquiries'
  const ip = '192.0.2.11'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@lighting.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-owner',
    tenantName: 'Sample lighting',
    tenantSlug: slug,
    idempotencyKey: 'create-tenant',
    ip,
  })
  const tenantId = tenant.id
  const context = (userId: string) => tenancy.switchTenantContext({ targetTenantId: tenantId, userId, requestId: randomUUID() })
  type Inbox = ReturnType<typeof crm.listMerchantInquiries>
  function member(userId: string) {
    const session = randomUUID()
    cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
    async function rpc<T = unknown>(name: string, input: object) {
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
    return { userId, rpc, inbox: () => rpc<Inbox>('inquiries.list', { salesOwnOnly: true }) }
  }
  const merchant = member(owner.userId)
  const domainHostname = slug + '.sites.neutral-host.test'
  const initialData: PageData = {
    root: { props: { title: 'Sample lighting' } },
    content: [{ type: 'Hero', props: { id: 'fixture', _v: 1, headline: 'Desk lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await merchant.rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await merchant.rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })
  async function sales(userId: string) {
    const email = userId + '@lighting.example'
    const invite = await tenancy.inviteMember(context(owner.userId), { email, role: 'SALES' })
    const joined = await tenancy.acceptInvite({ inviteId: invite.id, userId, email })
    expect(joined).toMatchObject({ tenantId, userId, role: 'SALES', status: 'ACTIVE' })
    return member(userId)
  }
  const a = await sales('rep-a')
  const b = await sales('rep-b')
  crm.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [a.userId, b.userId] })

  const first = { buyerEmail: 'alex@studio.example', buyerName: 'Alex', idempotencyKey: 'desk', message: 'Please confirm the desk lamp finish.' }
  const more = { ...first, idempotencyKey: 'finish', message: 'We would also like a brushed sample.' }
  const other = { buyerEmail: 'kim@workshop.example', buyerName: 'Kim', idempotencyKey: 'shade', message: 'What shades are available?' }
  for (const { buyerEmail } of [first, other]) await adapters.mail.addSuppression(tenantId, buyerEmail)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  async function ask(input: typeof first, status: 'NEW' | 'NEGOTIATING', replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + domainHostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.64', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({ ...input, entryKind: 'CONTACT_FORM', turnstileVerified: true, hasValidMxRecord: true }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const reply = (await response.json()) as { inquiryId: string }
    expect(reply).toMatchObject({ inquiryId: expect.any(String), status, deduplicated: replay })
    return reply.inquiryId
  }

  const id = await ask(first, 'NEW')
  const [original] = await a.inbox()
  if (!original) throw new Error('First sales inbox is empty')
  expect(original).toMatchObject({
    id,
    assignedToUserId: a.userId,
    status: 'NEW',
    message: first.message,
    mergedSubmissionCount: 1,
    firstRespondedAtIso: null,
    createdAtIso: iso(0),
  })
  const transitions = [
    ['NEW', 'IN_PROGRESS'],
    ['IN_PROGRESS', 'LOST'],
    ['LOST', 'IN_PROGRESS'],
    ['IN_PROGRESS', 'NEGOTIATING'],
  ] as const
  const firstRespondedAtIso = iso(1)
  for (const [, status] of transitions) {
    time += minute
    const changed = await crm.transitionInquiryStatus(context(a.userId), id, status)
    expect(changed).toStrictEqual({ ...original, status, firstRespondedAtIso })
    expect(await a.inbox()).toStrictEqual([changed])
  }
  time = start + 5 * minute
  expect(await ask(more, 'NEGOTIATING')).toBe(id)
  const merged = await a.inbox()
  expect(merged).toMatchObject([
    {
      id,
      status: 'NEGOTIATING',
      assignedToUserId: a.userId,
      firstRespondedAtIso,
      createdAtIso: iso(0),
      contactId: original.contactId,
      mergedSubmissionCount: 2,
      message: first.message + '\n\n---\n' + more.message,
    },
  ])
  time += minute
  for (const request of [first, more]) expect(await ask(request, 'NEGOTIATING', true)).toBe(id)
  expect(await a.inbox()).toStrictEqual(merged)
  expect(await b.inbox()).toStrictEqual([])

  time = start + 7 * minute
  const nextId = await ask(other, 'NEW')
  expect(nextId).not.toBe(id)
  const pending = await b.inbox()
  expect(pending).toMatchObject([
    {
      id: nextId,
      status: 'NEW',
      assignedToUserId: b.userId,
      firstRespondedAtIso: null,
      createdAtIso: iso(7),
      mergedSubmissionCount: 1,
      message: other.message,
    },
  ])
  expect(await a.inbox()).toStrictEqual(merged)
  const all = await merchant.inbox()
  expect(all).toHaveLength(2)
  expect(all).toEqual(expect.arrayContaining([...merged, ...pending]))

  // Only the second buyer is still awaiting a first response at the default deadline.
  time += 120 * minute - 1
  expect(crm.findOverdueUnrespondedInquiries(tenantId)).toStrictEqual([])
  time += 1
  expect(crm.findOverdueUnrespondedInquiries(tenantId)).toStrictEqual(pending)
  const events = growthOps.auditLedger.queryForTenant(tenantId).filter((entry) => entry.targetType === 'inquiry')
  expect(events).toMatchObject([
    { action: 'inquiry.submitted', targetId: id, actorKind: 'BUYER' },
    ...transitions.map(([from, to], index) => ({
      action: 'inquiry.status_changed',
      targetId: id,
      actorId: a.userId,
      createdAtIso: iso(index + 1),
      safeMetadata: { from, to },
    })),
    { action: 'inquiry.submitted', targetId: nextId, actorKind: 'BUYER' },
  ])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  // Only the three fresh submissions attempt a sandbox receipt; all recipients are suppressed.
  expect(mail).toHaveBeenCalledTimes(3)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(outbound).not.toHaveBeenCalled()
})
