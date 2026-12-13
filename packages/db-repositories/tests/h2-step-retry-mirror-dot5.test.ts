// H2-03/05/06: re-open the SQL repository after committed work. This checks the
// stored run, attempts and pending decision, not execution by a workflow provider.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

it('preserves a retried site build and its pending owner decision independently for two merchants after reconnect', async () => {
  // Use the full schema even under this package’s baseline-only test script.
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  try {
    if (!t.breakConnections) throw new Error('This test requires the in-memory PostgreSQL bridge')
    const repository = () => createExtendedPgRepositories(createDb(t.appDriver, { entry: 'worker' }))
    const request = {
      workflowKey: 'W2_SITE_BUILD',
      workflowVersion: '1.0.0',
      idempotencyKey: 'build-first-catalog',
      budgetMicros: 800_000,
    } as const
    const first = repository()
    const attempts = []
    for (const label of ['amber', 'indigo']) {
      const tenantId = randomUUID()
      const userId = randomUUID()
      await t.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
          VALUES ('${tenantId}','h2-${label}','Fixture ${label}','示例 ${label}','MY','lighting','1.0','ACTIVE');
        INSERT INTO user_account (id,email,display_name) VALUES ('${userId}','${label}@example.test','Owner ${label}');
        INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');
        RESET ROLE;
      `)
      const start = { ...request, tenantId }
      const { run, deduplicated } = await first.startWorkflowRunInDb(start)
      expect(deduplicated).toBe(false)
      expect(run).toMatchObject({ tenantId, status: 'QUEUED', idempotencyKey: request.idempotencyKey })
      const render = { tenantId, runId: run.id, stepKey: 'render', kind: 'PROGRAM' } as const
      const failed = await first.recordWorkflowStepAndApprovalInDb({ ...render, stepStatus: 'FAILED' })
      expect(failed.approvalId).toBeNull()
      attempts.push({ start, run, render, userId, failed })
    }
    expect(new Set(attempts.map(({ run }) => run.id)).size).toBe(2)

    await t.breakConnections()
    const retry = repository()
    const pending = []
    for (const attempt of attempts) {
      const { start, run, render, userId } = attempt
      const existing = await retry.startWorkflowRunInDb(start)
      expect(existing.deduplicated).toBe(true)
      expect(existing.run.id).toBe(run.id)
      const succeeded = await retry.recordWorkflowStepAndApprovalInDb({ ...render, stepStatus: 'SUCCEEDED' })
      expect(succeeded.approvalId).toBeNull()
      expect(succeeded.stepId).not.toBe(attempt.failed.stepId)
      const subjectId = randomUUID()
      const waiting = await retry.recordWorkflowStepAndApprovalInDb({
        tenantId: start.tenantId,
        runId: run.id,
        stepKey: 'review',
        kind: 'HUMAN',
        stepStatus: 'PENDING',
        approval: {
          subjectType: 'SPEC_VERSION',
          subjectId,
          requestedFromUserId: userId,
          channel: 'IN_APP',
          summaryZh: '请确认建站预览',
          expiresAtIso: '2035-01-01T00:00:00.000Z',
        },
      })
      expect(waiting.approvalId).toBeTruthy()
      pending.push({ ...attempt, succeeded, waiting, subjectId })
    }

    await t.breakConnections()
    const reopened = repository()
    const reader = createDb(t.appDriver, { entry: 'admin' })
    for (const { start, run, userId, failed, succeeded, waiting, subjectId } of pending) {
      const { tenantId } = start
      expect(await reopened.startWorkflowRunInDb(start)).toEqual({ deduplicated: true, run: { ...run, status: 'WAITING_APPROVAL' } })

      // Deliberately read the whole visible set, not just the returned IDs.
      // An extra run, attempt or request would be visible to the owner.
      await reader.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const runs = await tx.query('SELECT id, status FROM workflow_run')
        expect(runs.rows).toEqual([{ id: run.id, status: 'WAITING_APPROVAL' }])
        const steps = await tx.query(`
          SELECT id, run_id, step_key, status, attempt, idempotency_key,
                 started_at IS NOT NULL AS started, finished_at IS NOT NULL AS finished
          FROM workflow_step ORDER BY step_key, attempt
        `)
        const render = { run_id: run.id, step_key: 'render', idempotency_key: `${run.id}:render`, started: true, finished: true }
        expect(steps.rows).toEqual([
          { ...render, id: failed.stepId, status: 'FAILED', attempt: 1 },
          { ...render, id: succeeded.stepId, status: 'SUCCEEDED', attempt: 2 },
          {
            id: waiting.stepId,
            run_id: run.id,
            step_key: 'review',
            status: 'PENDING',
            attempt: 1,
            idempotency_key: `${run.id}:review`,
            started: true,
            finished: false,
          },
        ])
        const approvals = await tx.query('SELECT id, run_id, requested_from, subject_id, status, channel FROM approval_request')
        expect(approvals.rows).toEqual([
          { id: waiting.approvalId, run_id: run.id, requested_from: userId, subject_id: subjectId, status: 'PENDING', channel: 'IN_APP' },
        ])
      })
    }
  } finally {
    await t.close()
  }
}, 120_000)
