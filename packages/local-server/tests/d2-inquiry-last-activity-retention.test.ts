// D2-INQUIRY-LAST-ACTIVITY-RETENTION × I5-INQUIRY-LAST-ACTIVITY-INTAKE-DOT5 (R-056, D2-07/11):
// 本地合成三店对照：2027-05-10 23:56 UTC 甲乙各首询；次日 00:04 UTC 甲换键追问包装交期、丙首询（四次 201 非重放，甲同号双正文且不改 createdAtIso）。
// 中途重放与读取不续期；次年两个到期时点各前 1ms 与到点执行 ops.runSchedulerSweep，清理及审计为 0 / 1 / 0 / 2，三店收件箱 111 -> 101 -> 101 -> 000。
import { randomUUID } from 'node:crypto'
import type { JobExecutionOutcome } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const buyerEmail = 'procurement@industrial-lighting.example'
const RETENTION_JOB = 'INQUIRY_SLA_AND_RETENTION'

async function rpc<T = unknown>(cluster: LocalPlatformCluster, session: string, name: string, input: object = {}) {
  const ops = name === 'ops.runSchedulerSweep'
  const response = await cluster.fetch(
    new Request(`https://${ops ? 'ops' : 'admin'}.platform.local/api/rpc/${name}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session}`,
        ...(ops ? { 'x-ops-ticket-id': 'OPS-D2-RETENTION', 'x-ops-reason': 'Verify last buyer activity retention sweep' } : {}),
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
  const challenge = await tenancy.requestLoginOtp({ email: `owner@${slug}.example`, ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: slug,
    tenantSlug: slug,
    idempotencyKey: `open-${slug}`,
    ip,
  })
  const session = randomUUID()
  const tenantId = tenant.id
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  cluster.trackTenantForScheduler(tenantId)
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const domainHostname = `${slug}.sites.neutral-host.test`
  await rpc(cluster, session, 'editor.createPage', {
    pageType: 'HOME',
    route: '/',
    locale: 'en',
    initialData: {
      root: { props: { title: slug } },
      content: [{ type: 'Hero', props: { id: 'hero-1', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
    },
  })
  expect(await rpc(cluster, session, 'site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({
    domainHostname,
  })

  return {
    tenantId,
    async submit(idempotencyKey: string, message: string, replay = false) {
      const response = await cluster.fetch(
        new Request(`https://${domainHostname}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.55',
            'cf-ipcountry': 'DE',
          },
          body: JSON.stringify({
            idempotencyKey,
            message,
            entryKind: 'CONTACT_FORM',
            buyerEmail,
            buyerName: 'Industrial Buyer',
            turnstileVerified: true,
            hasValidMxRecord: true,
          }),
        }),
      )
      expect(response.status).toBe(replay ? 200 : 201)
      const receipt = (await response.json()) as { inquiryId: string; status: string; deduplicated: boolean }
      expect(receipt).toMatchObject({
        inquiryId: expect.any(String),
        status: 'NEW',
        deduplicated: replay,
      })
      return receipt.inquiryId
    },
    async listInbox() {
      return rpc<
        readonly {
          id: string
          createdAtIso: string
          message: string
          mergedSubmissionCount: number
          firstRespondedAtIso: string | null
        }[]
      >(cluster, session, 'inquiries.list', { includeSpam: true })
    },
  }
}

it('跨 UTC 日同会话新键补充顺延默认十二个月保留期：四轮巡检清理及审计为 0/1/0/2，三店收件箱 111→101→101→000', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only in-process local cluster calls are allowed')
  })
  vi.stubGlobal('fetch', outbound)

  const t0Iso = '2027-05-10T23:56:00.000Z'
  const t1Iso = '2027-05-11T00:04:00.000Z'
  const dueT0 = Date.parse('2028-05-10T23:56:00.000Z')
  const dueT1 = Date.parse('2028-05-11T00:04:00.000Z')

  let time = Date.parse(t0Iso)
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const {
    adapters,
    growthOps: { auditLedger },
  } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)

  const shopAlpha = await openStore(cluster, 'alpha-luminaires', '192.0.2.41')
  const shopBeta = await openStore(cluster, 'beta-luminaires', '192.0.2.42')
  const shopGamma = await openStore(cluster, 'gamma-luminaires', '192.0.2.43')

  const opsToken = randomUUID()
  cluster.registerOpsBearerToken(opsToken, { staffId: randomUUID(), staffRole: 'OPERATIONS' })

  const initialQuestion = 'Please quote 200 high-bay LED fixtures.'
  const followUpQuestion = 'Please also confirm export carton packaging and FOB lead time.'

  // 2027-05-10 23:56 UTC 甲、乙各首询（201 非重放）
  const idAlpha1 = await shopAlpha.submit('alpha-key-1', initialQuestion, false)
  const idBeta1 = await shopBeta.submit('beta-key-1', initialQuestion, false)

  // 2027-05-11 00:04 UTC 甲换新键追问包装交期（归并同号双正文，不改 createdAtIso），丙首询（201 非重放）
  time = Date.parse(t1Iso)
  const idAlpha2 = await shopAlpha.submit('alpha-key-2', followUpQuestion, false)
  const idGamma1 = await shopGamma.submit('gamma-key-1', initialQuestion, false)

  expect(idAlpha2).toBe(idAlpha1)
  expect(new Set([idAlpha1, idBeta1, idGamma1]).size).toBe(3)

  const alphaInboxAtT1 = await shopAlpha.listInbox()
  expect(alphaInboxAtT1).toMatchObject([
    {
      id: idAlpha1,
      createdAtIso: t0Iso,
      mergedSubmissionCount: 2,
      message: `${initialQuestion}\n\n---\n${followUpQuestion}`,
      firstRespondedAtIso: null,
    },
  ])

  // 半年后重放与读取不续期
  time = Date.parse('2027-11-15T12:00:00.000Z')
  expect(await shopBeta.submit('beta-key-1', initialQuestion, true)).toBe(idBeta1)
  expect(await shopAlpha.submit('alpha-key-2', followUpQuestion, true)).toBe(idAlpha1)
  expect((await shopAlpha.listInbox()).length).toBe(1)
  expect((await shopBeta.listInbox()).length).toBe(1)
  expect((await shopGamma.listInbox()).length).toBe(1)

  async function runSweepAndExpect(expectedDeletedNormal: number, expectedOverdue: number, expectedInboxes: [number, number, number]) {
    const jobs = await rpc<JobExecutionOutcome[]>(cluster, opsToken, 'ops.runSchedulerSweep')
    const summary = {
      checkedTenants: 3,
      overdueCount: expectedOverdue,
      deletedSpam: 0,
      deletedExpiredNormal: expectedDeletedNormal,
      totalPurged: expectedDeletedNormal,
    }
    expect(jobs.filter((job) => job.jobKey === RETENTION_JOB)).toMatchObject([{ status: 'SUCCEEDED', summary }])
    const audit = auditLedger.allRecordsReadonly().filter((row) => row.action === 'scheduler.job_succeeded' && row.targetId === RETENTION_JOB)
    expect(audit.at(-1)).toMatchObject({ tenantId: null, actorKind: 'SYSTEM', safeMetadata: { summary } })

    const counts: [number, number, number] = [(await shopAlpha.listInbox()).length, (await shopBeta.listInbox()).length, (await shopGamma.listInbox()).length]
    expect(counts).toEqual(expectedInboxes)
  }

  // 四轮巡检：dueT0 - 1ms (0, 111) -> dueT0 (1, 101) -> dueT1 - 1ms (0, 101) -> dueT1 (2, 000)
  time = dueT0 - 1
  await runSweepAndExpect(0, 3, [1, 1, 1])

  time = dueT0
  await runSweepAndExpect(1, 2, [1, 0, 1])

  time = dueT1 - 1
  await runSweepAndExpect(0, 2, [1, 0, 1])

  time = dueT1
  await runSweepAndExpect(2, 0, [0, 0, 0])

  expect(auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(cluster.scheduler.listDeadLetters()).toEqual([])
  expect(outbound).not.toHaveBeenCalled()
})
