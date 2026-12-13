// H2-03/08: stock W5/W15 scheduling and I3 audit, not a report sender or AI worker.
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createImmutableAuditLedger } from '@platform/growth-ops'
import { createWorkflowEngine, registerAllStandardWorkflows, type StepExecutionContext } from '@platform/workflows'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

const report = ['aggregate_privacy_funnel_metrics', 'synthesize_three_actionable_insights', 'deliver_weekly_digest_notification']
const inquiry = ['screen_spam_and_deduplicate', 'classify_buyer_intent_and_route', 'prepare_ai_reply_draft']

it.each(['amber', 'indigo'])('先释放 %s 的周报：新询盘排在下一份周报前，另一商户仍独立占用一个槽', async (first) => {
  const outbound = vi.fn(() => {
    throw new Error('Offline workflow acceptance only')
  })
  vi.stubGlobal('fetch', outbound)
  const tenants = ['amber', 'indigo']
  const release = new Map<string, () => void>()
  const observed: StepExecutionContext[] = []
  const ledger = createImmutableAuditLedger()
  let active = ''
  const engine = createWorkflowEngine({
    tenantProvider: () => active,
    maxConcurrentPerTenant: 1,
    maxTotalConcurrent: 2,
    auditSink: ledger,
  })
  registerAllStandardWorkflows(engine, {
    async onStepExecuted(ctx) {
      observed.push(ctx)
      if (ctx.payload.reportId === 'week-a' && ctx.stepKey === report[0]) {
        await new Promise<void>((resolve) => release.set(ctx.tenantId, resolve))
      }
    },
  })

  // The merchants use identical object keys. One tenant's replay must not consume another's run.
  const submit = (tenantId: string, key: 'week-a' | 'week-b' | 'buyer') => {
    active = tenantId
    return engine.start({
      workflowKey: key === 'buyer' ? 'W5_INQUIRY_PROCESS' : 'W15_WEEKLY_REPORT',
      input: key === 'buyer' ? { tenantId, inquiryId: key } : { tenantId, reportId: key },
      idempotencyKey: key,
    })
  }
  for (const tenantId of tenants) {
    await submit(tenantId, 'week-a')
    await submit(tenantId, 'week-b')
  }
  const draining = engine.drainQueue()
  const jobs = []
  try {
    // The local template and ledger use only microtasks. Yield once, not a wall-clock sleep.
    await nextTurn()
    expect([...release.keys()].sort()).toEqual(tenants)
    for (const tenantId of tenants) {
      const current = await submit(tenantId, 'week-a')
      const queued = await submit(tenantId, 'week-b')
      expect(current.created).toBe(false)
      expect(queued.created).toBe(false)
      const buyer = await submit(tenantId, 'buyer')
      expect(buyer.created).toBe(true)
      expect(await submit(tenantId, 'buyer')).toEqual({ runId: buyer.runId, created: false })
      jobs.push({ tenantId, runs: [current.runId, buyer.runId, queued.runId] })
    }
    expect(new Set(jobs.flatMap((j) => j.runs)).size).toBe(6)
    const statuses = (tenantId: string, runs: string[]) => runs.map((id) => engine.getRun(tenantId, id)?.status)
    for (const { tenantId, runs } of jobs) expect(statuses(tenantId, runs)).toEqual(['RUNNING', 'PENDING', 'PENDING'])
    release.get(first)?.()
    await nextTurn()
    for (const { tenantId, runs } of jobs) {
      if (tenantId === first) expect(statuses(tenantId, runs)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED'])
      else {
        expect(statuses(tenantId, runs)).toEqual(['RUNNING', 'PENDING', 'PENDING'])
        expect(observed.filter((c) => c.tenantId === tenantId)).toMatchObject([{ runId: runs[0], stepKey: report[0] }])
      }
    }
  } finally {
    for (const resume of release.values()) resume()
    await draining
  }

  for (const { tenantId, runs } of jobs) {
    expect(await submit(tenantId, 'buyer')).toEqual({ runId: runs[1], created: false })
  }
  await engine.drainQueue()
  for (const { tenantId, runs } of jobs) {
    const expected = runs.flatMap((runId, i) => (i === 1 ? inquiry : report).map((stepKey) => [runId, stepKey]))
    const actual = observed.filter((c) => c.tenantId === tenantId)
    expect(actual.map((c) => [c.runId, c.stepKey])).toEqual(expected)
    const entries = ledger.queryForTenant(tenantId)
    expect(entries.filter((e) => e.action === 'workflow.step_completed').map((e) => [e.targetId, e.safeMetadata.stepKey])).toEqual(expected)
    expect(entries.filter((e) => e.action === 'workflow.completed').map((e) => e.targetId)).toEqual(runs)
    for (const [index, runId] of runs.entries()) {
      expect(engine.getRun(tenantId, runId)).toMatchObject({
        tenantId,
        status: 'COMPLETED',
        priority: index === 1 ? 'INTERACTIVE' : 'BATCH',
        steps: (index === 1 ? inquiry : report).map((stepKey) => ({ stepKey, status: 'COMPLETED', attempts: 1 })),
      })
    }
  }
  expect(ledger.verifyChainIntegrity()).toEqual({ intact: true, totalRecords: 30, brokenAtSeq: null })
  expect(outbound).not.toHaveBeenCalled()
})
