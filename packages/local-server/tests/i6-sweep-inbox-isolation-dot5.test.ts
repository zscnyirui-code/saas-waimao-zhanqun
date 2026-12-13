// I6-02 / D1-07: run the local Ops procedure, not a manually fabricated synthetic submission.
import { type JobExecutionOutcome, SCHEDULED_JOB_KEYS } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function rpc<T = unknown>(cluster: LocalPlatformCluster, method: string, bearer: string, body: object) {
  const ops = method === 'ops.runSchedulerSweep'
  const response = await cluster.fetch(
    new Request(`https://${ops ? 'ops' : 'admin'}.platform.local/api/rpc/${method}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        ...(ops ? { 'x-ops-ticket-id': 'TICKET-106', 'x-ops-reason': 'routine-sweep' } : {}),
      },
      body: JSON.stringify(body),
    }),
  )
  expect(response.status, method).toBe(200)
  const envelope = (await response.json()) as { ok: boolean; data: T }
  expect(envelope.ok, method).toBe(true)
  return envelope.data
}

async function merchant(cluster: LocalPlatformCluster, slug: string) {
  const ip = '192.0.2.42'
  const otp = await cluster.runtime.tenancy.requestLoginOtp({ email: `owner@${slug}.example`, ip })
  const { tenant, owner } = await cluster.runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: `owner-${slug}`,
    tenantName: `Lighting ${slug}`,
    tenantSlug: slug,
    idempotencyKey: `register-${slug}`,
    ip,
  })
  const bearer = `synthetic-owner-${slug}`
  cluster.registerAdminBearerToken(bearer, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
  cluster.trackTenantForScheduler(tenant.id)
  const host = `${tenant.slug}.sites.neutral-host.test`
  return {
    id: tenant.id,
    inbox: () => rpc(cluster, 'inquiries.list', bearer, { includeSpam: true }),
    async publish() {
      await rpc(cluster, 'editor.createPage', bearer, {
        pageType: 'HOME',
        route: '/',
        locale: 'en',
        initialData: {
          root: { props: { title: slug } },
          content: [{ type: 'Hero', props: { id: 'lighting', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
        },
      })
      expect(await rpc(cluster, 'site.compileAndPublish', bearer, { domainHostname: host, industry: 'lighting' })).toMatchObject({ domainHostname: host })
      const home = await cluster.fetch(new Request(`https://${host}/`))
      expect(home.status).toBe(200)
      expect(await home.text()).toContain(slug)
    },
  }
}

it('Ops sweep probes each published tenant once without polluting either merchant inbox or overdue queue', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only in-process cluster requests are allowed')
  })
  vi.stubGlobal('fetch', outbound)
  let time = Date.parse('2026-12-01T09:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { adapters, crmInquiries, growthOps } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const a = await merchant(cluster, 'delta-lighting')
  const b = await merchant(cluster, 'meadow-lighting')
  expect(a.id).not.toBe(b.id)
  cluster.trackTenantForScheduler(a.id)
  const ops = 'synthetic-sweep-operator'
  cluster.registerOpsBearerToken(ops, { staffId: 'sweep-operator', staffRole: 'PLATFORM_ADMIN' })
  await a.publish()

  // Observers call through. An empty inbox alone could also mean no probes ran.
  const samples = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const intake = vi.spyOn(crmInquiries, 'submitInquiry')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const inquiryIds = new Set<string>()
  async function sweep(expected: readonly string[]) {
    samples.mockClear()
    intake.mockClear()
    const jobs = await rpc<readonly JobExecutionOutcome[]>(cluster, 'ops.runSchedulerSweep', ops, {})
    expect(jobs.map((j) => j.jobKey)).toEqual(SCHEDULED_JOB_KEYS)
    for (const job of jobs) expect(job.status, job.jobKey).toBe('SUCCEEDED')
    expect(jobs.find((j) => j.jobKey === 'SYNTHETIC_STOREFRONT_PROBE')?.summary).toMatchObject({
      checkedTenants: 2,
      probedTenants: expected.length,
      unhealthyTenants: 0,
    })
    expect(jobs.find((j) => j.jobKey === 'INQUIRY_SLA_AND_RETENTION')?.summary).toMatchObject({ checkedTenants: 2, overdueCount: 0, totalPurged: 0 })
    const observed = samples.mock.calls.map(([s]) => [s.tenantId, s.target, s.statusCode])
    expect(observed).toHaveLength(2 * expected.length)
    for (const id of expected) {
      expect(observed).toContainEqual([id, 'HOMEPAGE', 200])
      expect(observed).toContainEqual([id, 'INQUIRY_API', 200])
    }

    const submissions = await Promise.all(intake.mock.results.map((r) => r.value))
    expect(submissions.map((s) => s.inquiry.tenantId).sort()).toEqual([...expected].sort())
    for (const result of submissions) {
      expect(result).toMatchObject({
        merchantNotified: false,
        notificationChannel: 'NONE',
        deduplicated: false,
        inquiry: {
          syntheticProbe: true,
          quarantinedAsSpam: false,
          status: 'NEW',
          assignedToUserId: null,
          firstRespondedAtIso: null,
          createdAtIso: new Date(time).toISOString(),
        },
      })
      expect(inquiryIds.has(result.inquiry.id)).toBe(false)
      inquiryIds.add(result.inquiry.id)
    }
    for (const tenant of [a, b]) expect(await tenant.inbox()).toEqual([])
    expect(mail).not.toHaveBeenCalled()
  }

  await sweep([a.id])
  // Age A's unanswered NEW record past the 120-minute SLA. B must start sampling only after release.
  time += 121 * 60_000
  await b.publish()
  await sweep([a.id, b.id])
  expect(inquiryIds.size).toBe(3)
  time += 121 * 60_000
  for (const tenant of [a, b]) expect(crmInquiries.findOverdueUnrespondedInquiries(tenant.id)).toEqual([])
  expect(cluster.scheduler.listDeadLetters()).toEqual([])
  expect(outbound).not.toHaveBeenCalled()
})
