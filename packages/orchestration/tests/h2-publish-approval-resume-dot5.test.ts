// H2-01/03/06/07: the stock W4 state machine and the I3 ledger run in process.
// Only observe the standard steps; no publishing implementation or CDN is attached.
import { createImmutableAuditLedger } from '@platform/growth-ops'
import { createWorkflowEngine, registerAllStandardWorkflows, type StepExecutionContext } from '@platform/workflows'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('同一站点两份候选：批准后中断只续跑原版本，另一份超时只补偿自己的准备步骤', async () => {
  const network = vi.fn(() => {
    throw new Error('Offline W4 acceptance only')
  })
  vi.stubGlobal('fetch', network)
  const tenantId = 'merchant-blue'
  const owner = 'owner-blue'
  const stage = 'stage_release_candidate_bundle'
  const approval = 'await_site_publish_approval'
  const promote = 'promote_release_to_cdn_edge'
  let clock = Date.parse('2026-12-13T09:00:00Z')
  const ledger = createImmutableAuditLedger({ now: () => new Date(clock) })
  const executed: StepExecutionContext[] = []
  const compensated: StepExecutionContext[] = []
  let interruptRun: string | undefined
  const engine = createWorkflowEngine({
    tenantProvider: () => tenantId,
    nowMs: () => clock,
    auditSink: ledger,
    onBeforeStep(runId, stepKey) {
      if (runId === interruptRun && stepKey === promote) {
        interruptRun = undefined
        throw new Error('Interrupted before approved step')
      }
    },
  })
  registerAllStandardWorkflows(engine, {
    onStepExecuted(ctx) {
      executed.push(ctx)
    },
    onStepCompensated(ctx) {
      compensated.push(ctx)
    },
  })
  const request = (releaseId: string) => ({
    workflowKey: 'W4_SITE_PUBLISH',
    input: { tenantId, siteId: 'site-blue', releaseId },
    idempotencyKey: `review:${releaseId}`,
  })
  const a = request('release-a')
  const b = request('release-b')
  const first = await engine.start(a)
  const second = await engine.start(b)
  expect(first.runId).not.toBe(second.runId)
  await engine.drainQueue()
  const approvals = engine.listApprovals(tenantId)
  expect(approvals).toHaveLength(2)
  const reviewA = approvals.find((r) => r.runId === first.runId)
  const reviewB = approvals.find((r) => r.runId === second.runId)
  if (!reviewA || !reviewB) throw new Error('Missing approval for a candidate')
  expect(reviewA.id).not.toBe(reviewB.id)
  for (const review of approvals) {
    expect(review).toMatchObject({ status: 'PENDING', stepKey: approval, onTimeout: 'REJECT', dueAtMs: clock + 86_400_000 })
    expect((await engine.resumeRun(review.runId)).status).toBe('WAITING_APPROVAL')
  }
  expect(executed.filter((ctx) => ctx.stepKey === promote)).toHaveLength(0)

  clock += 60_000
  interruptRun = first.runId
  await expect(engine.resolveApproval({ approvalId: reviewA.id, decision: 'APPROVE', actorId: owner })).rejects.toThrow('Interrupted before approved step')
  const decision = { approved: true, decidedBy: owner }
  const approved = { ...reviewA, status: 'APPROVED', decidedBy: owner }
  expect(engine.listApprovals(tenantId)).toEqual(expect.arrayContaining([approved, reviewB]))
  const promotionKey = `wf:${first.runId}:${promote}`
  const interrupted = engine.getRun(tenantId, first.runId)
  expect(interrupted).toMatchObject({
    payload: a.input,
    steps: [
      { stepKey: stage, status: 'COMPLETED', attempts: 1 },
      { stepKey: approval, status: 'COMPLETED', attempts: 1, output: decision },
      { stepKey: promote, status: 'PENDING', attempts: 0, stepIdempotencyKey: promotionKey },
    ],
  })
  expect(executed.filter((ctx) => ctx.stepKey === promote)).toHaveLength(0)
  expect(await engine.start(a)).toEqual({ runId: first.runId, created: false })
  const finished = await engine.resumeRun(first.runId)
  expect(finished.status).toBe('COMPLETED')
  expect(finished.steps.map((s) => [s.stepKey, s.status, s.attempts])).toEqual([
    [stage, 'COMPLETED', 1],
    [approval, 'COMPLETED', 1],
    [promote, 'COMPLETED', 1],
  ])
  expect(finished.steps[2]?.output).toEqual({ stepKey: promote, idempotencyKey: promotionKey, status: 'ok' })
  expect(engine.getRun(tenantId, second.runId)?.status).toBe('WAITING_APPROVAL')

  clock = reviewB.dueAtMs - 1
  expect(await engine.processApprovalTimeouts(clock)).toEqual([])
  clock++
  const expired = await engine.processApprovalTimeouts(clock)
  expect(expired).toMatchObject([
    {
      runId: second.runId,
      payload: b.input,
      status: 'COMPENSATED',
      steps: [
        { stepKey: stage, status: 'COMPENSATED', attempts: 1 },
        { stepKey: approval, status: 'FAILED', error: 'approval_timed_out', attempts: 1 },
        { stepKey: promote, status: 'PENDING', attempts: 0 },
      ],
    },
  ])

  // Retrying the request, resuming settled runs and scanning again must all be inert.
  expect(await engine.start(a)).toEqual({ runId: first.runId, created: false })
  await engine.drainQueue()
  expect(await engine.resumeRun(first.runId)).toEqual(finished)
  expect(await engine.resumeRun(second.runId)).toEqual(expired[0])
  expect(await engine.processApprovalTimeouts(clock)).toEqual([])
  const decisions = engine.listApprovals(tenantId)
  expect(decisions).toHaveLength(2)
  expect(decisions).toEqual(expect.arrayContaining([approved, { ...reviewB, status: 'TIMED_OUT' }]))
  expect(executed.filter((c) => c.runId === first.runId).map((c) => c.stepKey)).toEqual([stage, approval, promote])
  expect(executed.filter((c) => c.runId === second.runId).map((c) => c.stepKey)).toEqual([stage, approval])
  expect(executed.filter((c) => c.stepKey === promote)).toMatchObject([
    {
      runId: first.runId,
      payload: a.input,
      stepIdempotencyKey: promotionKey,
      stepOutputs: { [stage]: { idempotencyKey: `wf:${first.runId}:${stage}` }, [approval]: decision },
    },
  ])
  expect(compensated).toMatchObject([{ runId: second.runId, stepKey: stage, payload: b.input }])

  const history = (runId: string) => ledger.queryForTenant(tenantId).filter((row) => row.targetId === runId)
  const common = ['workflow.started', 'workflow.step_completed', 'workflow.approval_requested']
  const firstAudit = history(first.runId)
  expect(firstAudit.map((row) => row.action)).toEqual([...common, 'workflow.approval_approved', 'workflow.step_completed', 'workflow.completed'])
  expect(firstAudit[3]).toMatchObject({ actorKind: 'USER', actorId: owner, safeMetadata: { approvalId: reviewA.id, stepKey: approval } })
  expect(firstAudit[4]?.safeMetadata.stepKey).toBe(promote)
  const secondAudit = history(second.runId)
  expect(secondAudit.map((row) => row.action)).toEqual([...common, 'workflow.approval_timed_out', 'workflow.step_compensated', 'workflow.compensated'])
  expect(secondAudit[3]?.safeMetadata).toMatchObject({ approvalId: reviewB.id, stepKey: approval, onTimeout: 'REJECT' })
  expect(ledger.verifyChainIntegrity()).toEqual({ intact: true, totalRecords: 12, brokenAtSeq: null })
  expect(network).not.toHaveBeenCalled()
})
