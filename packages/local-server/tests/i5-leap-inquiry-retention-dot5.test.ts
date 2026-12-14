// I5-08 × D2-11 × D1-06. Single-touch inquiries only: creation is the last activity
// (R-056). Local CRM uses UTC month addition, clamping the day and retaining milliseconds.
// This is not the SQL date field, contact/attachment erasure, or an individual deletion log.
import { randomUUID } from 'node:crypto'
import type { JobExecutionOutcome } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const buyerEmail = 'orders@buyer.example'
const orderKey = 'fixture-lighting-request'
const question = 'Please quote 120 lighting fixtures.'
const retention = 'INQUIRY_SLA_AND_RETENTION'

async function rpc<T = unknown>(cluster: LocalPlatformCluster, session: string, name: string, input: object = {}) {
  const ops = name === 'ops.runSchedulerSweep'
  const response = await cluster.fetch(
    new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + name, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + session,
        ...(ops ? { 'x-ops-ticket-id': 'OPS-508', 'x-ops-reason': 'Check scheduled retention totals' } : {}),
      },
      body: JSON.stringify(input),
    }),
  )
  expect(response.status, name).toBe(200)
  const result = (await response.json()) as { ok: boolean; data: T }
  expect(result.ok, name).toBe(true)
  return result.data
}

async function openStore(cluster: LocalPlatformCluster, slug: string, ip: string) {
  const { tenancy, adapters } = cluster.runtime
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@' + slug + '.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: slug,
    tenantSlug: slug,
    idempotencyKey: 'open-' + slug,
    ip,
  })
  const session = randomUUID()
  const tenantId = tenant.id
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  cluster.trackTenantForScheduler(tenantId)
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const domainHostname = slug + '.sites.neutral-host.test'
  await rpc(cluster, session, 'editor.createPage', {
    pageType: 'HOME',
    route: '/',
    locale: 'en',
    initialData: {
      root: { props: { title: slug } },
      content: [{ type: 'Hero', props: { id: 'lights', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
    },
  })
  expect(await rpc(cluster, session, 'site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })
  return {
    tenantId,
    async submit(idempotencyKey: string, message: string, replay = false) {
      const response = await cluster.fetch(
        new Request('https://' + domainHostname + '/_api/inquiry', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.48', 'cf-ipcountry': 'SE' },
          body: JSON.stringify({
            idempotencyKey,
            message,
            entryKind: 'CONTACT_FORM',
            buyerEmail,
            buyerName: 'Fixture Buyer',
            turnstileVerified: true,
            hasValidMxRecord: true,
          }),
        }),
      )
      expect(response.status).toBe(replay ? 200 : 201)
      const receipt = (await response.json()) as { inquiryId: string }
      expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
      return receipt.inquiryId
    },
    async check(expected: { id: string; createdAtIso: string; message: string } | null) {
      const inbox = await rpc(cluster, session, 'inquiries.list', { includeSpam: true })
      expect(inbox).toMatchObject(expected ? [{ ...expected, tenantId, buyerEmail, status: 'NEW', mergedSubmissionCount: 1 }] : [])
      const ctx = tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: randomUUID() })
      await tenancy.recordStepUpAuth(ctx)
      const csv = await rpc<string>(cluster, session, 'inquiries.exportCsv')
      // The fixture has no CSV delimiters, quotes or line breaks in its exported values.
      const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
      if (!header) throw new Error('Missing CSV header')
      const fields = header.split(',')
      const exported = lines.map((line) => {
        const cells = line.split(',')
        expect(cells).toHaveLength(fields.length)
        return { id: cells[fields.indexOf('id')], createdAtIso: cells[fields.indexOf('createdAtIso')], buyerEmail: cells[fields.indexOf('buyerEmail')] }
      })
      expect(exported).toEqual(expected ? [{ id: expected.id, createdAtIso: expected.createdAtIso, buyerEmail }] : [])
    },
  }
}

it('闰日单次询盘满十二个月时只清理到期店铺一条，运营计数、商户收件箱与 CSV 一致，次日店铺仍可去重', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only the in-process cluster is allowed')
  })
  vi.stubGlobal('fetch', outbound)
  const receivedA = '2028-02-29T13:24:35.789Z'
  const receivedB = '2028-03-01T13:24:35.789Z'
  const dueA = Date.parse('2029-02-28T13:24:35.789Z')
  let time = Date.parse(receivedA)
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const {
    adapters,
    growthOps: { auditLedger },
  } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const a = await openStore(cluster, 'leap-lamps', '192.0.2.35')
  const b = await openStore(cluster, 'march-lamps', '192.0.2.36')
  const ops = randomUUID()
  cluster.registerOpsBearerToken(ops, { staffId: randomUUID(), staffRole: 'OPERATIONS' })
  const first = { id: await a.submit(orderKey, question), createdAtIso: receivedA, message: question }
  time = Date.parse(receivedB)
  const peer = { id: await b.submit(orderKey, question), createdAtIso: receivedB, message: question }
  expect(peer.id).not.toBe(first.id)

  async function inspect(deleted: number, overdueCount: number) {
    const jobs = await rpc<JobExecutionOutcome[]>(cluster, ops, 'ops.runSchedulerSweep')
    const summary = { checkedTenants: 2, overdueCount, deletedSpam: 0, deletedExpiredNormal: deleted, totalPurged: deleted }
    expect(jobs.filter((job) => job.jobKey === retention)).toMatchObject([{ status: 'SUCCEEDED', summary }])
    const audit = auditLedger.allRecordsReadonly().filter((row) => row.action === 'scheduler.job_succeeded' && row.targetId === retention)
    expect(audit.at(-1)).toMatchObject({ tenantId: null, actorKind: 'SYSTEM', safeMetadata: { summary } })
  }

  time = dueA - 1
  await inspect(0, 2)
  await a.check(first)
  await b.check(peer)
  time = dueA
  await inspect(1, 1)
  await a.check(null)
  await b.check(peer)
  await inspect(0, 1)
  await a.check(null)
  expect(await b.submit(orderKey, question, true)).toBe(peer.id)
  await b.check(peer)

  time += 1
  const message = 'Please quote 300 desk lamps.'
  const current = { id: await a.submit('fixture-desk-request', message), message, createdAtIso: new Date(time).toISOString() }
  expect(current.id).not.toBe(first.id)
  await a.check(current)
  await b.check(peer)
  const counts = auditLedger.allRecordsReadonly().filter((row) => row.action === 'scheduler.job_succeeded' && row.targetId === retention)
  expect(counts).toHaveLength(3)
  for (const [shop, expected] of [
    [a, [1, 0, 0, 1]],
    [b, [1, 1, 1, 1]],
  ] as const) {
    const logs = auditLedger.queryForTenant(shop.tenantId).filter((row) => row.action === 'inquiry.export_csv')
    expect(logs.map((row) => row.safeMetadata.exportedCount)).toEqual(expected)
    expect(adapters.mail.listInboxForTenant(shop.tenantId)).toHaveLength(0)
  }
  expect(auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(cluster.scheduler.listDeadLetters()).toEqual([])
  expect(outbound).not.toHaveBeenCalled()
})
