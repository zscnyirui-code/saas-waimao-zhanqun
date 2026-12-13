// J3 × D1-06 / D2-05,07. Local Worker → Ops sweep → CRM follow-up. No live escalation or outbound delivery.
import type { JobExecutionOutcome } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const buyer = 'purchasing@fixture.example'
const firstKey = 'fixture-contact-1'
const extraKey = 'fixture-contact-2'
const question = 'Please quote the outdoor lights for our warehouse.'
const extra = 'Could you also include the installation drawings?'
const minute = 60_000
const iso = (ms: number) => new Date(ms).toISOString()

async function rpc<T = unknown>(cluster: LocalPlatformCluster, session: string, method: string, payload: object = {}) {
  const ops = method === 'ops.runSchedulerSweep'
  const response = await cluster.fetch(
    new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + method, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + session,
        ...(ops ? { 'x-ops-ticket-id': 'TICKET-305', 'x-ops-reason': 'routine-sweep' } : {}),
      },
      body: JSON.stringify(payload),
    }),
  )
  expect(response.status, method).toBe(200)
  const result = (await response.json()) as { ok: boolean; data: T }
  expect(result.ok, method).toBe(true)
  return result.data
}

async function publishShop(cluster: LocalPlatformCluster, slug: string, ip: string) {
  const { tenancy, crmInquiries } = cluster.runtime
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@' + slug + '.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId: 'owner-' + slug,
    tenantName: slug,
    tenantSlug: slug,
    idempotencyKey: 'register-' + slug,
  })
  const session = 'fixture-owner-' + slug
  cluster.registerAdminBearerToken(session, { tenantId: tenant.id, userId: owner.userId, locale: 'en' })
  cluster.trackTenantForScheduler(tenant.id)
  const host = slug + '.sites.neutral-host.test'
  await rpc(cluster, session, 'editor.createPage', {
    pageType: 'HOME',
    locale: 'en',
    route: '/',
    initialData: {
      root: { props: { title: slug } },
      content: [{ type: 'Hero', props: { id: 'lights', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
    },
  })
  expect(await rpc(cluster, session, 'site.compileAndPublish', { domainHostname: host, industry: 'lighting' })).toMatchObject({ domainHostname: host })

  return {
    id: tenant.id,
    userId: owner.userId,
    inbox: () => rpc(cluster, session, 'inquiries.list', { includeSpam: true }),
    overdue: () => crmInquiries.findOverdueUnrespondedInquiries(tenant.id).map((row) => row.id),
    async submit(key: string, message: string, replay = false) {
      const response = await cluster.fetch(
        new Request('https://' + host + '/_api/inquiry', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.45', 'cf-ipcountry': 'SE' },
          body: JSON.stringify({
            idempotencyKey: key,
            message,
            entryKind: 'CONTACT_FORM',
            buyerName: 'Fixture Buyer',
            buyerEmail: buyer,
            hasValidMxRecord: true,
            turnstileVerified: true,
          }),
        }),
      )
      expect(response.status).toBe(replay ? 200 : 201)
      const receipt = (await response.json()) as { inquiryId: string }
      expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: replay })
      return receipt.inquiryId
    },
    followUp(id: string) {
      const ctx = tenancy.switchTenantContext({ targetTenantId: tenant.id, userId: owner.userId, requestId: 'start-follow-up' })
      return crmInquiries.transitionInquiryStatus(ctx, id, 'IN_PROGRESS')
    },
  }
}

it('补充及重放不延后首响截止；运营巡检只移除已跟进的那一条', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only the local cluster is allowed')
  })
  vi.stubGlobal('fetch', outbound)
  const start = Date.parse('2026-12-01T23:00:00Z')
  const peerStart = start + 4 * minute
  let now = start
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const {
    adapters,
    growthOps: { auditLedger },
  } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const a = await publishShop(cluster, 'amber-lights', '192.0.2.25')
  const b = await publishShop(cluster, 'blue-lights', '192.0.2.26')
  const ops = 'fixture-operator'
  cluster.registerOpsBearerToken(ops, { staffId: 'operator', staffRole: 'OPERATIONS' })
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const id = await a.submit(firstKey, question)
  now = peerStart
  const peerId = await b.submit(firstKey, question)
  expect(peerId).not.toBe(id)
  now = start + 9 * minute
  expect(await a.submit(extraKey, extra)).toBe(id)
  const pending = { id, tenantId: a.id, createdAtIso: iso(start), mergedSubmissionCount: 2, status: 'NEW', firstRespondedAtIso: null }
  const peer = { ...pending, id: peerId, tenantId: b.id, createdAtIso: iso(peerStart), mergedSubmissionCount: 1 }
  expect(await a.inbox()).toMatchObject([pending])
  expect(await b.inbox()).toMatchObject([peer])

  async function sweep(expectedA: string[], expectedB: string[]) {
    const jobs = await rpc<JobExecutionOutcome[]>(cluster, ops, 'ops.runSchedulerSweep')
    expect(jobs.find((j) => j.jobKey === 'INQUIRY_SLA_AND_RETENTION')).toMatchObject({
      status: 'SUCCEEDED',
      summary: { checkedTenants: 2, overdueCount: expectedA.length + expectedB.length, totalPurged: 0 },
    })
    expect(a.overdue()).toEqual(expectedA)
    expect(b.overdue()).toEqual(expectedB)
  }

  now = start + 120 * minute - 1
  expect(await a.submit(extraKey, extra, true)).toBe(id)
  await sweep([], [])
  now += 1
  await sweep([id], [])
  now = peerStart + 120 * minute
  await sweep([id], [peerId])
  expect(await a.inbox()).toMatchObject([pending])
  expect(await b.inbox()).toMatchObject([peer])

  now += 1000
  const firstRespondedAtIso = iso(now)
  const handled = await a.followUp(id)
  expect(handled).toMatchObject({ ...pending, status: 'IN_PROGRESS', firstRespondedAtIso })
  await sweep([], [peerId])
  // Replay after even the supplemental message would be two hours old.
  now = start + 130 * minute
  expect(await a.submit(firstKey, question, true)).toBe(id)
  await sweep([], [peerId])
  expect(await a.inbox()).toEqual([handled])
  expect(await b.inbox()).toMatchObject([peer])
  expect(mail).toHaveBeenCalledTimes(3)
  expect(adapters.mail.listInboxForTenant(a.id).filter((m) => m.to === buyer)).toHaveLength(2)
  expect(adapters.mail.listInboxForTenant(b.id).filter((m) => m.to === buyer)).toHaveLength(1)

  const records = auditLedger.allRecordsReadonly()
  expect(records.filter((row) => row.action === 'inquiry.status_changed')).toMatchObject([
    {
      tenantId: a.id,
      targetId: id,
      actorId: a.userId,
      createdAtIso: firstRespondedAtIso,
      safeMetadata: { from: 'NEW', to: 'IN_PROGRESS' },
    },
  ])
  expect(records.filter((row) => row.action === 'scheduler.job_succeeded' && row.targetId === 'INQUIRY_SLA_AND_RETENTION')).toMatchObject(
    [0, 1, 2, 1, 1].map((overdueCount) => ({ safeMetadata: { summary: { overdueCount, totalPurged: 0 } } })),
  )
  expect(auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(cluster.scheduler.listDeadLetters()).toEqual([])
  expect(outbound).not.toHaveBeenCalled()
})
