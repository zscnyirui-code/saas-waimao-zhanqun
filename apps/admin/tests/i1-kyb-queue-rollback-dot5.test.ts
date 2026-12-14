// I1-02 × A4-08 × I3-02/05. The synthetic ops transaction is explicit, not an automatic dispatcher.
// Only inert placeholders are used. No documents, external screening, approval or notification.
import { randomUUID } from 'node:crypto'
import type { Tx } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/kyb/status/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const shop = () => ({ tenantId: randomUUID(), userId: randomUUID(), caseId: randomUUID(), queueId: randomUUID() })
type Shop = ReturnType<typeof shop>

async function observe(tx: Tx, s: Shop) {
  const cases = await tx.query('SELECT id,status,decided_by,decided_at,xmin::text AS revision FROM kyb_case WHERE tenant_id=$1', [s.tenantId])
  const queue = await tx.query(
    "SELECT id,kyb_case_id,status,assignee_id,xmin::text AS revision FROM ops_queue_item WHERE tenant_id=$1 AND queue='KYB_EXCEPTION'",
    [s.tenantId],
  )
  const audit = await tx.query<{ id: string; action: string; actor_type: string }>(
    `SELECT id,action,target_id,actor_type,actor_id,staff_id,access_reason,metadata FROM audit_log
     WHERE tenant_id=$1 AND target_type='ops_queue_item' ORDER BY created_at DESC,id ASC`,
    [s.tenantId],
  )
  return { cases: cases.rows, queue: queue.rows, audit: audit.rows }
}

it('企业验证例外待办：提交中断不留下补件状态或审计；另一人接手后，店主只读到已提交的变更', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = shop()
    const b = shop()
    const first = randomUUID()
    const second = randomUUID()
    const admin = createEntryDb(db.appDriver, 'admin')
    const ops = createEntryDb(db.appDriver, 'ops')
    getDb.mockResolvedValue(admin)
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'early@example.test','Early'),($2,'late@example.test','Late')", [
        first,
        second,
      ])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'REVIEWER'),($2,'REVIEWER')", [first, second])
      for (const s of [a, b]) {
        await tx.query(
          `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
           VALUES ($1,$2,'Demo','示例','MY','lighting','1.0','ACTIVE')`,
          [s.tenantId, 'review-' + s.tenantId.slice(0, 8)],
        )
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [s.userId, s.userId + '@example.test'])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [s.tenantId, s.userId])
        await tx.query(
          `INSERT INTO kyb_case(id,tenant_id,status,registration_country,registration_no,legal_name,legal_representative,registered_address,submitted_at)
           VALUES ($1,$2,'IN_REVIEW','MY','-','-','-','-',now())`,
          [s.caseId, s.tenantId],
        )
      }
    })

    const intake = '登记企业验证例外'
    const reason = '跟进企业补件进度'
    for (const s of [a, b]) {
      await ops.asPlatform({ staffId: first, tenantId: s.tenantId, reason: intake }, async (tx) => {
        await tx.query("INSERT INTO ops_queue_item(id,queue,tenant_id,kyb_case_id,title) VALUES ($1,'KYB_EXCEPTION',$2,$3,'待核对')", [
          s.queueId,
          s.tenantId,
          s.caseId,
        ])
      })
    }

    function receipt(s: Shop, reviewer?: string) {
      const staffId = reviewer ?? first
      return {
        id: expect.any(String),
        target_id: s.queueId,
        actor_type: 'STAFF',
        actor_id: staffId,
        staff_id: staffId,
        action: reviewer ? 'ops_queue_item.status' : 'ops_queue_item.insert',
        access_reason: reviewer ? reason : intake,
        metadata: reviewer ? { from: 'OPEN', to: 'WAITING' } : { status: 'OPEN' },
      }
    }

    async function read(s: Shop, changed = false) {
      const committed = await ops.asPlatform({ staffId: second, tenantId: s.tenantId, reason: '核对企业待办' }, (tx) => observe(tx, s))
      const status = changed ? 'NEEDS_INFO' : 'IN_REVIEW'
      expect(committed.cases).toMatchObject([{ id: s.caseId, status, decided_by: changed ? second : null, decided_at: changed ? expect.any(Date) : null }])
      expect(committed.queue).toMatchObject([
        { id: s.queueId, kyb_case_id: s.caseId, status: changed ? 'WAITING' : 'OPEN', assignee_id: changed ? second : null },
      ])
      expect(committed.audit).toHaveLength(changed ? 2 : 1)
      expect(committed.audit).toContainEqual(receipt(s))
      if (changed) expect(committed.audit).toContainEqual(receipt(s, second))

      currentSession.mockResolvedValue({ tenantId: s.tenantId, userId: s.userId })
      const response = await GET(new Request('https://merchant.example.test/api/merchant/kyb/status'))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(await response.json()).toStrictEqual({ case: { status, reviewRound: 1, appealUsed: false, nextReviewAt: null } })
      const history = await createPgDatabaseRepositories(admin).listTenantAuditLogsFromDb(s.tenantId, s.userId)
      expect(history).toStrictEqual(committed.audit.map((row) => ({ id: row.id, action: row.action, actorType: 'STAFF' })))
      return committed
    }
    const original = await read(a)
    const control = await read(b)
    const interruption = new Error('synthetic interruption after writes, before commit')
    const requestInfo = (staffId: string, interrupt: boolean) =>
      ops.asPlatform({ staffId, tenantId: a.tenantId, reason }, async (tx) => {
        const decision = await tx.query(
          `UPDATE kyb_case SET status='NEEDS_INFO',decided_by=$3,decision_reason='补件示例'
           WHERE tenant_id=$1 AND id=$2 AND status='IN_REVIEW'`,
          [a.tenantId, a.caseId, staffId],
        )
        const change = await tx.query(
          `UPDATE ops_queue_item SET status='WAITING',assignee_id=$4
           WHERE tenant_id=$1 AND kyb_case_id=$2 AND id=$3 AND status='OPEN'`,
          [a.tenantId, a.caseId, a.queueId, staffId],
        )
        expect([decision.rowCount, change.rowCount]).toEqual([1, 1])
        // Verify all three writes inside the transaction before simulating the interruption.
        const pending = await observe(tx, a)
        expect(pending.cases).toMatchObject([{ status: 'NEEDS_INFO', decided_by: staffId, decided_at: expect.any(Date) }])
        expect(pending.queue).toMatchObject([{ status: 'WAITING', assignee_id: staffId }])
        expect(pending.audit).toHaveLength(2)
        expect(pending.audit).toContainEqual(receipt(a, staffId))
        if (interrupt) throw interruption
        return pending
      })

    await expect(requestInfo(first, true)).rejects.toBe(interruption)
    expect(await read(a)).toStrictEqual(original)
    expect(await read(b)).toStrictEqual(control)
    const retry = await requestInfo(second, false)
    expect(retry.audit).toEqual(expect.arrayContaining(original.audit))
    expect(await read(a, true)).toStrictEqual(retry)
    expect(await read(b)).toStrictEqual(control)
    expect(await read(a, true)).toStrictEqual(retry)
  } finally {
    await db.close()
  }
}, 120_000)
