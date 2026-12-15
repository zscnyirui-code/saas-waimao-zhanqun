// H2-03/05/06 × D3-06. The caller explicitly submits A for review. Retrying a
// workflow start is not resubmitting its human step or approving either draft.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftContextInDb } from '@platform/db-repositories/own-manual-draft-context'
import { getLatestOwnManualDraftInDb, getOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-read'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('同一询盘另存 B 后重开：最近草稿恢复 B，待审批请求按原编号打开 A，重试启动不重复挂起', async () => {
  const fixture = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  try {
    const { appDriver, breakConnections } = fixture
    if (!breakConnections) throw new Error('Expected a local PGlite protocol bridge')
    const tenantId = randomUUID()
    const userId = randomUUID()
    const membership = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','review-lamps','Fixture Lighting','示例灯具','MY','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','sales@review.example.test','Sample Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES ('${membership}','${tenantId}','${userId}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenantId}',1,'${membership}');`)

    const worker = createEntryDb(appDriver, 'worker')
    const admin = createEntryDb(appDriver, 'admin')
    const message = 'Can you help me choose a pendant light?'
    const { inquiry } = await createPgDatabaseRepositories(worker).insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef: 'fixture-review-lamp',
      buyerEmail: 'buyer@example.test',
      buyerName: 'Sample Buyer',
      buyerCountry: 'SE',
      message,
    })
    const inquiryId = inquiry.id
    expect(await autoAssignInquiryInDb(worker, tenantId, inquiryId)).toBe(userId)
    const a = { language: 'en', subject: 'Pendant light', body: 'Which finish do you prefer?' }
    const b = { ...a, body: 'What is your ceiling height?' }
    const firstInput = { inquiryId, ...a, idempotencyKey: randomUUID() }
    const first = await saveOwnManualDraftInDb(admin, tenantId, userId, firstInput)
    expect(first.status).toBe('DRAFT')
    const reviewed = { id: first.id, ...a }
    expect(await getLatestOwnManualDraftInDb(admin, tenantId, userId, inquiryId)).toEqual(reviewed)

    // W4_INQUIRY is the SQL repository key, not the standard W4 publishing workflow.
    const start = {
      tenantId,
      workflowKey: 'W4_INQUIRY',
      workflowVersion: '1.0.0',
      budgetMicros: 1,
      idempotencyKey: 'review:' + first.id,
      triggerInfo: { inquiryId, draftId: first.id },
    } as const
    const repository = createExtendedPgRepositories(worker)
    const { run, deduplicated } = await repository.startWorkflowRunInDb(start)
    expect(deduplicated).toBe(false)
    expect(run).toMatchObject({ tenantId, status: 'QUEUED', costMicros: 0 })
    const waiting = await repository.recordWorkflowStepAndApprovalInDb({
      tenantId,
      runId: run.id,
      stepKey: 'review_reply',
      kind: 'HUMAN',
      stepStatus: 'PENDING',
      approval: {
        subjectType: 'REPLY_DRAFT',
        subjectId: first.id,
        requestedFromUserId: userId,
        channel: 'IN_APP',
        summaryZh: '核对询盘回复草稿',
        expiresAtIso: '2035-10-01T00:00:00.000Z',
      },
    })
    expect(waiting.approvalId).toEqual(expect.any(String))

    // Read the whole member-visible queue, not just the expected IDs. A duplicate,
    // an extra attempt or a retargeted request should each fail independently.
    async function readPending(db: Db) {
      return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const runs = await tx.query('SELECT id, status, trigger_info FROM workflow_run')
        expect(runs.rows).toEqual([{ id: run.id, status: 'WAITING_APPROVAL', trigger_info: start.triggerInfo }])
        const steps = await tx.query('SELECT id,run_id,step_key,kind,attempt,status FROM workflow_step')
        expect(steps.rows).toEqual([{ id: waiting.stepId, run_id: run.id, step_key: 'review_reply', kind: 'HUMAN', attempt: 1, status: 'PENDING' }])
        const approvals = await tx.query<{ subject_id: string }>(`
          SELECT id,run_id,subject_type,subject_id,requested_from,channel,status,decided_by,decided_at FROM approval_request`)
        expect(approvals.rows).toEqual([
          {
            id: waiting.approvalId,
            run_id: run.id,
            subject_type: 'REPLY_DRAFT',
            subject_id: first.id,
            requested_from: userId,
            channel: 'IN_APP',
            status: 'PENDING',
            decided_by: null,
            decided_at: null,
          },
        ])
        const [request] = approvals.rows
        if (!request) throw new Error('Missing pending approval')
        return request.subject_id
      })
    }
    expect(await readPending(admin)).toBe(first.id)
    const second = await saveOwnManualDraftInDb(admin, tenantId, userId, { inquiryId, ...b, idempotencyKey: randomUUID() })
    expect(second.status).toBe('DRAFT')
    expect(second.id).not.toBe(first.id)
    const latest = { id: second.id, ...b }

    await breakConnections()
    const reopened = createEntryDb(appDriver, 'admin')
    const target = await readPending(reopened)
    expect(await getLatestOwnManualDraftInDb(reopened, tenantId, userId, inquiryId)).toEqual(latest)
    expect(await getOwnManualDraftInDb(reopened, tenantId, userId, inquiryId, target)).toEqual(reviewed)
    expect(await saveOwnManualDraftInDb(reopened, tenantId, userId, firstInput)).toEqual(first)
    const resumed = createExtendedPgRepositories(createEntryDb(appDriver, 'worker'))
    expect(await resumed.startWorkflowRunInDb(start)).toEqual({ run: { ...run, status: 'WAITING_APPROVAL' }, deduplicated: true })
    await breakConnections()
    const finalReader = createEntryDb(appDriver, 'admin')
    const reviewId = await readPending(finalReader)
    expect(await getOwnManualDraftContextInDb(finalReader, tenantId, userId, inquiryId, reviewId)).toEqual({
      inquiry: { id: inquiryId, message },
      draft: reviewed,
    })
    expect(await getLatestOwnManualDraftInDb(finalReader, tenantId, userId, inquiryId)).toEqual(latest)
    await finalReader.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const drafts = await tx.query('SELECT id,inquiry_id,status,sent_by,sent_at,sent_via FROM reply_draft ORDER BY created_at,id')
      expect(drafts.rows).toEqual(
        [first, second].map(({ id }) => ({ id, inquiry_id: inquiryId, status: 'DRAFT', sent_by: null, sent_at: null, sent_via: null })),
      )
      expect((await tx.query('SELECT id,first_replied_at FROM inquiry')).rows).toEqual([{ id: inquiryId, first_replied_at: null }])
      expect((await tx.query('SELECT id FROM outbound_message')).rows).toEqual([])
    })
  } finally {
    await fixture.close()
  }
}, 120_000)
