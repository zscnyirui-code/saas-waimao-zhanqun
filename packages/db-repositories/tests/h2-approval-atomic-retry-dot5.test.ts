// H2-01/03/05/06. A known rollback BEFORE commit, not an unknown outcome,
// a workflow-provider restart or a test of duplicate requests after commit.
import { randomUUID } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

// Read the complete visible state: filtering by the last returned IDs would
// hide a second attempt or an orphan request from a previous transaction.
async function readState(tx: Tx) {
  const runs = await tx.query('SELECT id, status, idempotency_key FROM workflow_run')
  const steps = await tx.query(`
    SELECT id, run_id, step_key, kind, status, attempt, idempotency_key, finished_at IS NOT NULL AS finished
    FROM workflow_step ORDER BY step_key, attempt
  `)
  const approvals = await tx.query(`
    SELECT id, run_id, subject_type, subject_id, requested_from, channel, status,
           expires_at, on_timeout, decided_by, decided_at FROM approval_request
  `)
  return { runs: runs.rows, steps: steps.rows, approvals: approvals.rows }
}

it('商户资料审批在提交前中断，已完成的校验保留，重连重试只挂起一次', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  try {
    if (!t.breakConnections) throw new Error('Local test bridge required')
    const tenantId = randomUUID()
    const userId = randomUUID()
    const batchId = randomUUID()
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','fixture-h2-intake','Fixture Lighting','灯具示例','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account (id,email,display_name) VALUES ('${userId}','intake@example.test','Intake Owner');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');
      RESET ROLE;
    `)
    const worker = () => createDb(t.appDriver, { entry: 'worker' })
    const readAsOwner = () => createDb(t.appDriver, { entry: 'admin' }).asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, readState)
    const start = {
      tenantId,
      workflowKey: 'W1_INTAKE',
      workflowVersion: '1.0.0',
      idempotencyKey: 'intake:' + batchId,
      budgetMicros: 100000,
      triggerInfo: { batchId },
    } as const
    const db = worker()
    const repo = createExtendedPgRepositories(db)
    const { run, deduplicated } = await repo.startWorkflowRunInDb(start)
    expect(deduplicated).toBe(false)
    const runId = run.id
    const prepared = await repo.recordWorkflowStepAndApprovalInDb({ tenantId, runId, stepKey: 'check_intake', kind: 'PROGRAM', stepStatus: 'SUCCEEDED' })
    expect(prepared.approvalId).toBeNull()
    const queued = { id: runId, status: 'QUEUED', idempotency_key: start.idempotencyKey }
    const checked = {
      id: prepared.stepId,
      run_id: runId,
      step_key: 'check_intake',
      kind: 'PROGRAM',
      status: 'SUCCEEDED',
      attempt: 1,
      idempotency_key: runId + ':check_intake',
      finished: true,
    }
    const baseline = { runs: [queued], steps: [checked], approvals: [] }
    expect(await readAsOwner()).toEqual(baseline)
    const review = {
      tenantId,
      runId,
      stepKey: 'review_batch',
      kind: 'HUMAN',
      stepStatus: 'PENDING',
      approval: {
        subjectType: 'FACT_BATCH',
        subjectId: batchId,
        requestedFromUserId: userId,
        channel: 'IN_APP',
        summaryZh: '请确认这批资料',
        expiresAtIso: '2035-01-01T10:00:00.000Z',
      },
    } as const
    function pending(stepId: string, approvalId: string) {
      return {
        runs: [{ ...queued, status: 'WAITING_APPROVAL' }],
        steps: [
          checked,
          {
            id: stepId,
            run_id: runId,
            step_key: 'review_batch',
            kind: 'HUMAN',
            status: 'PENDING',
            attempt: 1,
            idempotency_key: runId + ':review_batch',
            finished: false,
          },
        ],
        approvals: [
          {
            id: approvalId,
            run_id: runId,
            subject_type: 'FACT_BATCH',
            subject_id: batchId,
            requested_from: userId,
            channel: 'IN_APP',
            status: 'PENDING',
            expires_at: new Date(review.approval.expiresAtIso),
            on_timeout: 'REJECT',
            decided_by: null,
            decided_at: null,
          },
        ],
      }
    }
    // Use the real member transaction and run the repository callback unmodified.
    // Prove all three writes were visible here before forcing its rollback.
    const stop = new Error('synthetic W1 interruption before commit')
    const interrupted: Db = {
      ...db,
      asTenant(ctx, write) {
        return db.asTenant(ctx, async (tx) => {
          await write(tx)
          expect(await readState(tx)).toEqual(pending(expect.any(String), expect.any(String)))
          throw stop
        })
      },
    }
    const attempt = createExtendedPgRepositories(interrupted)
    await expect(attempt.recordWorkflowStepAndApprovalInDb(review)).rejects.toThrow(stop)
    expect(await readAsOwner()).toEqual(baseline)
    await t.breakConnections()
    const retry = createExtendedPgRepositories(worker())
    expect(await retry.startWorkflowRunInDb(start)).toEqual({ run, deduplicated: true })
    expect(await readAsOwner()).toEqual(baseline)
    const result = await retry.recordWorkflowStepAndApprovalInDb(review)
    if (!result.approvalId) throw new Error('No review request returned on retry')
    const expected = pending(result.stepId, result.approvalId)
    expect(await readAsOwner()).toEqual(expected)
    await t.breakConnections()
    const reopened = createExtendedPgRepositories(worker())
    expect(await reopened.startWorkflowRunInDb(start)).toEqual({ run: { ...run, status: 'WAITING_APPROVAL' }, deduplicated: true })
    expect(await readAsOwner()).toEqual(expected)
  } finally {
    await t.close()
  }
}, 120000)
