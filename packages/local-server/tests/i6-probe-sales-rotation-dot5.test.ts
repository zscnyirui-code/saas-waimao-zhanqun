// I6-02 × D1-07 × D2-04/10. The local scheduler writes probes to the in-memory CRM.
// Only the ordinary requests go through the buyer Worker. No SQL, real MFA or delivery.
import { randomUUID } from 'node:crypto'
import type { JobExecutionOutcome } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function rpc<T = unknown>(cluster: LocalPlatformCluster, session: string, name: string, data: object = {}) {
  const ops = name === 'ops.runSchedulerSweep'
  const response = await cluster.fetch(
    new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + name, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + session,
        'content-type': 'application/json',
        ...(ops ? { 'x-ops-ticket-id': 'OPS-I6-405', 'x-ops-reason': 'Check routine sample during normal sales intake' } : {}),
      },
      body: JSON.stringify(data),
    }),
  )
  expect(response.status, name).toBe(200)
  const result = (await response.json()) as { ok: boolean; data: T }
  expect(result.ok, name).toBe(true)
  return result.data
}

async function publishStore(cluster: LocalPlatformCluster) {
  const { tenancy, crmInquiries } = cluster.runtime
  const slug = 'probe-rotation-lamps'
  const ip = '192.0.2.86'
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@lamps.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: 'Rotation lights',
    tenantSlug: slug,
    idempotencyKey: 'create-' + slug,
    ip,
  })
  const tenantId = tenant.id
  cluster.trackTenantForScheduler(tenantId)
  function session(userId: string) {
    const key = randomUUID()
    cluster.registerAdminBearerToken(key, { tenantId, userId, locale: 'en' })
    return key
  }
  const key = session(owner.userId)
  const host = slug + '.sites.neutral-host.test'
  await rpc(cluster, key, 'editor.createPage', {
    pageType: 'HOME',
    route: '/',
    locale: 'en',
    initialData: {
      root: { props: { title: slug } },
      content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline: 'Workshop lights', media: { kind: 'none' }, align: 'start' } }],
    },
  })
  expect(await rpc(cluster, key, 'site.compileAndPublish', { domainHostname: host, industry: 'lighting' })).toMatchObject({ domainHostname: host })
  const ownerContext = () => tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: randomUUID() })
  async function invite(userId: string) {
    const email = userId + '@lamps.example'
    const invitation = await tenancy.inviteMember(ownerContext(), { email, role: 'SALES' })
    const membership = await tenancy.acceptInvite({ inviteId: invitation.id, userId, email })
    expect(membership).toMatchObject({ tenantId, userId, role: 'SALES', status: 'ACTIVE' })
    return { userId, key: session(userId) }
  }
  const a = await invite('sales-a')
  const b = await invite('sales-b')
  crmInquiries.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [a.userId, b.userId] })
  return { tenantId, host, key, owner, ownerContext, a, b }
}

it('keeps both Ops samples in the audit trail without taking a sales turn, creating a contact or adding a CSV row', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('In-process requests only')
  })
  vi.stubGlobal('fetch', outbound)
  let time = Date.parse('2026-12-13T10:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { adapters, tenancy, crmInquiries, growthOps } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const { tenantId, host, key, owner, ownerContext, a, b } = await publishStore(cluster)
  const staff = randomUUID()
  cluster.registerOpsBearerToken(staff, { staffId: randomUUID(), staffRole: 'OPERATIONS' })
  const audit = () => growthOps.auditLedger.queryForTenant(tenantId)
  const list = (member = key) =>
    rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>(cluster, member, 'inquiries.list', { includeSpam: true, salesOwnOnly: member !== key })
  // Observe the real calls, without manufacturing a successful probe response.
  const record = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const intake = vi.spyOn(crmInquiries, 'submitInquiry')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  async function submit(product: string, assignedToUserId: string) {
    const buyerEmail = product + '@buyer.example'
    await adapters.mail.addSuppression(tenantId, buyerEmail)
    const response = await cluster.fetch(
      new Request('https://' + host + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.45', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({
          entryKind: 'CONTACT_FORM',
          idempotencyKey: 'buyer-' + product,
          buyerEmail,
          buyerName: 'Buyer ' + product,
          message: 'Please quote 120 ' + product + ' lights.',
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(201)
    const body = (await response.json()) as { inquiryId: string }
    expect(body).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: false })
    return { id: body.inquiryId, buyerEmail, assignedToUserId }
  }

  async function sweep() {
    time += 5 * 60_000
    const before = await list()
    const contacts = crmInquiries.listContacts(tenantId)
    const sent = mail.mock.calls.length
    intake.mockClear()
    record.mockClear()
    const jobs = await rpc<readonly JobExecutionOutcome[]>(cluster, staff, 'ops.runSchedulerSweep')
    expect(jobs.find((j) => j.jobKey === 'SYNTHETIC_STOREFRONT_PROBE')).toMatchObject({
      status: 'SUCCEEDED',
      summary: { checkedTenants: 1, probedTenants: 1, unhealthyTenants: 0 },
    })
    expect(record.mock.calls.map(([s]) => [s.tenantId, s.target, s.statusCode])).toEqual([
      [tenantId, 'HOMEPAGE', 200],
      [tenantId, 'INQUIRY_API', 200],
    ])
    expect(intake).toHaveBeenCalledTimes(1)
    const result = intake.mock.results[0]
    if (result?.type !== 'return') throw new Error('Expected a sample submission')
    const probe = await result.value
    expect(probe).toMatchObject({
      deduplicated: false,
      merchantNotified: false,
      notificationChannel: 'NONE',
      inquiry: { id: expect.any(String), tenantId, syntheticProbe: true, quarantinedAsSpam: false, assignedToUserId: null },
    })
    expect(await list()).toEqual(before)
    expect(crmInquiries.listContacts(tenantId)).toEqual(contacts)
    expect(mail).toHaveBeenCalledTimes(sent)
    return probe.inquiry.id
  }

  const first = await submit('ceiling', a.userId)
  const probe1 = await sweep()
  const second = await submit('desk', b.userId)
  const probe2 = await sweep()
  const third = await submit('wall', a.userId)
  const expected = [first, second, third]
  expect(new Set([probe1, probe2, ...expected.map((row) => row.id)]).size).toBe(5)
  const inbox = await list()
  expect(inbox).toHaveLength(3)
  for (const row of expected) expect(inbox).toContainEqual(expect.objectContaining(row))
  expect((await list(a.key)).map((row) => row.id).sort()).toEqual([first.id, third.id].sort())
  expect((await list(b.key)).map((row) => row.id)).toEqual([second.id])
  const contacts = crmInquiries.listContacts(tenantId)
  expect(contacts).toHaveLength(3)
  for (const row of inbox) {
    expect(contacts.find((c) => c.id === row.contactId)).toMatchObject({ tenantId, email: row.buyerEmail, inquiryCount: 1 })
  }
  expect(
    audit()
      .filter((e) => e.action === 'inquiry.submitted')
      .map((e) => [e.actorKind, e.targetId, e.safeMetadata.syntheticProbe]),
  ).toEqual([
    ['BUYER', first.id, false],
    ['SYSTEM', probe1, true],
    ['BUYER', second.id, false],
    ['SYSTEM', probe2, true],
    ['BUYER', third.id, false],
  ])

  // Record local step-up explicitly. The CSV fixture fields contain no quotes, commas or newlines.
  await tenancy.recordStepUpAuth(ownerContext())
  const csv = await rpc<string>(cluster, key, 'inquiries.exportCsv')
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw new Error('Missing CSV header')
  const fields = header.split(',')
  const exported = lines.map((line) => {
    const cells = line.split(',')
    expect(cells).toHaveLength(fields.length)
    return { id: cells[fields.indexOf('id')], buyerEmail: cells[fields.indexOf('buyerEmail')], assignedToUserId: cells[fields.indexOf('assignedToUserId')] }
  })
  expect(exported).toHaveLength(3)
  expect(exported).toEqual(expect.arrayContaining(expected))
  expect(audit().filter((e) => e.action === 'inquiry.export_csv')).toMatchObject([{ actorId: owner.userId, safeMetadata: { exportedCount: 3 } }])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(cluster.scheduler.listDeadLetters()).toEqual([])
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(outbound).not.toHaveBeenCalled()
})
