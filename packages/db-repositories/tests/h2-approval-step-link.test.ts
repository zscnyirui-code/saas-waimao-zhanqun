// H2-APPROVAL-STEP-LINK (Dot2, H2-05/06):
// 0201+ migrations add approval_request.step_id with FK to workflow_step(tenant_id, id).
// Verify recordWorkflowStepAndApprovalInDb persists the exact stepId in the same transaction,
// preserves nullable step_id for out-of-workflow / historical rows without backfilling,
// rolls back atomically on failure, and stays compatible with 0001-0006 baseline schemas.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, loadTestMigrations } from '@platform/db/testing'
import { describe, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

describe('H2-APPROVAL-STEP-LINK — 审批请求持久化所挂的人工步骤编号', () => {
  it('全迁移库（0201+）：同事务持久化 step_id，重连后可按审批请求精确关联原人工步骤且不猜补历史空值', async () => {
    const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
    try {
      if (!t.breakConnections) throw new Error('Local test bridge required')
      const tenantId = randomUUID()
      const userId = randomUUID()
      const subjectId = randomUUID()
      const standaloneSubjectId = randomUUID()
      const legacySubjectId = randomUUID()

      await t.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${tenantId}', 'fixture-h2-step-link', 'Step Link Fixture', '步骤关联示例', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name)
          VALUES ('${userId}', 'step-link@example.test', 'Step Link Owner');
        INSERT INTO membership (tenant_id, user_id, role)
          VALUES ('${tenantId}', '${userId}', 'OWNER');
        RESET ROLE;
      `)

      const worker = () => createDb(t.appDriver, { entry: 'worker' })
      const reader = () => createDb(t.appDriver, { entry: 'admin' })
      const repo = createExtendedPgRepositories(worker())

      const { run } = await repo.startWorkflowRunInDb({
        tenantId,
        workflowKey: 'W2_SITE_BUILD',
        workflowVersion: '1.0.0',
        budgetMicros: 500_000,
        idempotencyKey: `step-link:${subjectId}`,
        triggerInfo: { subjectId },
      })

      // 先记录一个前置程序步骤，确保审批请求关联的是本次人工步骤而非同运行的其他步骤
      const prepStep = await repo.recordWorkflowStepAndApprovalInDb({
        tenantId,
        runId: run.id,
        stepKey: 'prepare_spec',
        kind: 'PROGRAM',
        stepStatus: 'SUCCEEDED',
      })
      expect(prepStep.approvalId).toBeNull()

      const waiting = await repo.recordWorkflowStepAndApprovalInDb({
        tenantId,
        runId: run.id,
        stepKey: 'owner_review',
        kind: 'HUMAN',
        stepStatus: 'PENDING',
        approval: {
          subjectType: 'SPEC_VERSION',
          subjectId,
          requestedFromUserId: userId,
          channel: 'IN_APP',
          summaryZh: '请确认建站规格',
          expiresAtIso: '2035-06-01T00:00:00.000Z',
        },
      })
      expect(waiting.approvalId).toEqual(expect.any(String))
      expect(waiting.stepId).not.toBe(prepStep.stepId)

      // 一步只允许挂一条审批请求：底层唯一索引 approval_request_one_per_step 必须生效
      await expect(
        worker().asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
          tx.query(
            `INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'SPEC_VERSION', $4::uuid, $5::uuid, 'IN_APP', '重复审批', 'PENDING', '2035-06-01T00:00:00.000Z'::timestamptz)`,
            [tenantId, run.id, waiting.stepId, subjectId, userId],
          ),
        ),
      ).rejects.toThrow()

      // 不存在的人工步骤编号必须被外键 approval_request_step_fk 拒绝
      await expect(
        worker().asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
          tx.query(
            `INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'SPEC_VERSION', $4::uuid, $5::uuid, 'IN_APP', '悬空步骤审批', 'PENDING', '2035-06-01T00:00:00.000Z'::timestamptz)`,
            [tenantId, run.id, randomUUID(), subjectId, userId],
          ),
        ),
      ).rejects.toThrow()

      // 工作流外独立审批请求（run_id 与 step_id 均为空）与历史无 step_id 记录（run_id 存在但 step_id 为空）
      const standaloneInsert = await worker().asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
           VALUES ($1::uuid, NULL, NULL, 'FACT_BATCH', $2::uuid, $3::uuid, 'EMAIL', '工作流外独立审批', 'PENDING', '2035-06-01T00:00:00.000Z'::timestamptz)
           RETURNING id`,
          [tenantId, standaloneSubjectId, userId],
        ),
      )
      const standaloneId = standaloneInsert.rows[0]?.id
      expect(standaloneId).toEqual(expect.any(String))

      const legacyInsert = await worker().asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
           VALUES ($1::uuid, $2::uuid, NULL, 'SPEC_VERSION', $3::uuid, $4::uuid, 'IN_APP', '历史无步骤审批', 'PENDING', '2035-06-01T00:00:00.000Z'::timestamptz)
           RETURNING id`,
          [tenantId, run.id, legacySubjectId, userId],
        ),
      )
      const legacyId = legacyInsert.rows[0]?.id
      expect(legacyId).toEqual(expect.any(String))

      // 断开连接并重连：直接通过真实数据库外键关联验证持久化结果
      await t.breakConnections()
      await reader().asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const linked = await tx.query<{
          approval_id: string
          step_id: string | null
          run_id: string | null
          step_key: string | null
          kind: string | null
          step_status: string | null
          idempotency_key: string | null
        }>(
          `SELECT a.id AS approval_id,
                  a.step_id,
                  a.run_id,
                  s.step_key,
                  s.kind,
                  s.status AS step_status,
                  s.idempotency_key
             FROM approval_request a
             LEFT JOIN workflow_step s
               ON s.tenant_id = a.tenant_id AND s.id = a.step_id
            WHERE a.id = $1::uuid`,
          [waiting.approvalId],
        )
        expect(linked.rows).toEqual([
          {
            approval_id: waiting.approvalId,
            step_id: waiting.stepId,
            run_id: run.id,
            step_key: 'owner_review',
            kind: 'HUMAN',
            step_status: 'PENDING',
            idempotency_key: `${run.id}:owner_review`,
          },
        ])

        const nullableRows = await tx.query<{ id: string; run_id: string | null; step_id: string | null }>(
          `SELECT id, run_id, step_id
             FROM approval_request
            WHERE id = ANY($1::uuid[])
            ORDER BY summary_zh`,
          [[standaloneId, legacyId]],
        )
        expect(nullableRows.rows).toEqual([
          { id: legacyId, run_id: run.id, step_id: null },
          { id: standaloneId, run_id: null, step_id: null },
        ])
      })
    } finally {
      await t.close()
    }
  }, 120_000)

  it('全迁移库：事务失败或审批写入失败时整笔回滚，不留孤儿步骤或孤儿审批', async () => {
    const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
    try {
      if (!t.breakConnections) throw new Error('Local test bridge required')
      const tenantId = randomUUID()
      const userId = randomUUID()
      const subjectId = randomUUID()

      await t.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${tenantId}', 'fixture-h2-rollback', 'Rollback Fixture', '回滚示例', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name)
          VALUES ('${userId}', 'rollback@example.test', 'Rollback Owner');
        INSERT INTO membership (tenant_id, user_id, role)
          VALUES ('${tenantId}', '${userId}', 'OWNER');
        RESET ROLE;
      `)

      const db = createDb(t.appDriver, { entry: 'worker' })
      const repo = createExtendedPgRepositories(db)
      const { run } = await repo.startWorkflowRunInDb({
        tenantId,
        workflowKey: 'W1_INTAKE',
        workflowVersion: '1.0.0',
        budgetMicros: 200_000,
        idempotencyKey: `rollback:${subjectId}`,
      })

      // 场景 1：审批表写入因无效用户外键失败时，同事务先写入的 workflow_step 必须一并回滚
      await expect(
        repo.recordWorkflowStepAndApprovalInDb({
          tenantId,
          runId: run.id,
          stepKey: 'broken_approval_step',
          kind: 'HUMAN',
          stepStatus: 'PENDING',
          approval: {
            subjectType: 'FACT_BATCH',
            subjectId,
            requestedFromUserId: randomUUID(),
            channel: 'IN_APP',
            summaryZh: '触发外键失败',
            expiresAtIso: '2035-06-01T00:00:00.000Z',
          },
        }),
      ).rejects.toThrow()

      // 场景 2：三表均已写入且 step_id 正确关联后提交前中断，必须全部回滚
      const abort = new Error('forced rollback after step_id write')
      const interrupted: Db = {
        ...db,
        asTenant(ctx, fn) {
          return db.asTenant(ctx, async (tx) => {
            await fn(tx)
            const inside = await tx.query<{ step_id: string | null; joined_id: string | null }>(
              `SELECT a.step_id, s.id AS joined_id
                 FROM approval_request a
                 JOIN workflow_step s ON s.tenant_id = a.tenant_id AND s.id = a.step_id`,
            )
            expect(inside.rows).toHaveLength(1)
            expect(inside.rows[0]?.step_id).toBe(inside.rows[0]?.joined_id)
            throw abort
          })
        },
      }
      await expect(
        createExtendedPgRepositories(interrupted).recordWorkflowStepAndApprovalInDb({
          tenantId,
          runId: run.id,
          stepKey: 'aborted_approval_step',
          kind: 'HUMAN',
          stepStatus: 'PENDING',
          approval: {
            subjectType: 'FACT_BATCH',
            subjectId,
            requestedFromUserId: userId,
            channel: 'IN_APP',
            summaryZh: '提交前中断',
            expiresAtIso: '2035-06-01T00:00:00.000Z',
          },
        }),
      ).rejects.toThrow(abort)

      await t.breakConnections()
      await createDb(t.appDriver, { entry: 'admin' }).asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const runs = await tx.query<{ status: string }>('SELECT status FROM workflow_run WHERE id = $1::uuid', [run.id])
        const steps = await tx.query('SELECT id FROM workflow_step')
        const approvals = await tx.query('SELECT id FROM approval_request')
        expect(runs.rows).toEqual([{ status: 'QUEUED' }])
        expect(steps.rows).toEqual([])
        expect(approvals.rows).toEqual([])
      })
    } finally {
      await t.close()
    }
  }, 120_000)

  it('0001–0006 基础迁移兼容：无 step_id 列时 recordWorkflowStepAndApprovalInDb 正常成功', async () => {
    const baselineFiles = loadTestMigrations().filter((f) => Number(f.name.slice(0, 4)) <= 6)
    const t = await createTestDb({ engine: 'pglite', files: baselineFiles, cache: false })
    try {
      const tenantId = randomUUID()
      const userId = randomUUID()
      const subjectId = randomUUID()

      await t.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${tenantId}', 'fixture-baseline-h2', 'Baseline Fixture', '基线示例', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name)
          VALUES ('${userId}', 'baseline@example.test', 'Baseline Owner');
        INSERT INTO membership (tenant_id, user_id, role)
          VALUES ('${tenantId}', '${userId}', 'OWNER');
        RESET ROLE;
      `)

      const repo = createExtendedPgRepositories(t.db)
      const { run } = await repo.startWorkflowRunInDb({
        tenantId,
        workflowKey: 'W2_SITE_BUILD',
        workflowVersion: '1.0.0',
        budgetMicros: 300_000,
        idempotencyKey: `baseline:${subjectId}`,
      })

      const waiting = await repo.recordWorkflowStepAndApprovalInDb({
        tenantId,
        runId: run.id,
        stepKey: 'baseline_review',
        kind: 'HUMAN',
        stepStatus: 'PENDING',
        approval: {
          subjectType: 'SITE_RELEASE',
          subjectId,
          requestedFromUserId: userId,
          channel: 'WECHAT',
          summaryZh: '基线迁移下创建审批',
          expiresAtIso: '2035-06-01T00:00:00.000Z',
        },
      })
      expect(waiting.stepId).toEqual(expect.any(String))
      expect(waiting.approvalId).toEqual(expect.any(String))

      await t.db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const hasCol = await tx.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM pg_catalog.pg_attribute
             WHERE attrelid = 'approval_request'::regclass
               AND attname = 'step_id'
               AND attnum > 0
               AND NOT attisdropped
           ) AS exists`,
        )
        expect(hasCol.rows[0]?.exists).toBe(false)

        const runs = await tx.query<{ status: string }>('SELECT status FROM workflow_run WHERE id = $1::uuid', [run.id])
        const approvals = await tx.query<{ id: string; run_id: string }>('SELECT id, run_id FROM approval_request WHERE id = $1::uuid', [waiting.approvalId])
        expect(runs.rows).toEqual([{ status: 'WAITING_APPROVAL' }])
        expect(approvals.rows).toEqual([{ id: waiting.approvalId, run_id: run.id }])
      })
    } finally {
      await t.close()
    }
  }, 60_000)
})
