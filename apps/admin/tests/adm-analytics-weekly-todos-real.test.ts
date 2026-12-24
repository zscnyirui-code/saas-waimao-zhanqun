// G4-02：周报待办只数本工作区的记录，每一项按成员的查看权给出；别的工作区读不到。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))

import { readWeeklyTodos } from '@/server/weekly-todos'

const A = 'b2510000-0000-4000-8000-000000000001'
const B = 'b2510000-0000-4000-8000-000000000002'
const user = (n: number) => `b2520000-0000-4000-8000-00000000000${n}`
const session = (tenantId: string, userId: string) => ({ tenantId, userId }) as Parameters<typeof readWeeklyTodos>[0]
const counts = async (tenantId: string, userId: string) =>
  Object.fromEntries((await readWeeklyTodos(session(tenantId, userId))).map((todo) => [todo.key, todo.count]))
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(db.db)
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, tenantId] of [A, B].entries()) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [tenantId, `todo-${i}`],
      )
    }
    for (const [n, tenantId, role] of [
      [1, A, 'OWNER'],
      [2, A, 'SALES'],
      [3, B, 'OWNER'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'U')", [user(n), `todo${n}@example.test`])
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [tenantId, user(n), role])
    }
    for (const [status, test, replied] of [
      ['NEW', false, false],
      ['IN_PROGRESS', false, true],
      ['NEW', true, false],
      ['SPAM', false, false],
    ] as const) {
      await tx.query(
        "INSERT INTO inquiry(tenant_id,channel,message,status,is_test,first_replied_at) VALUES ($1,'WEB_FORM','hello',$2,$3, CASE WHEN $4 THEN now() END)",
        [A, status, test, replied],
      )
    }
    for (const [number, days] of [
      ['C-1', 30],
      ['C-2', 400],
    ] as const) {
      await tx.query("INSERT INTO certificate(tenant_id,scheme_code,cert_number,holder_name,valid_until) VALUES ($1,'CE',$2,'M',current_date + $3::int)", [
        A,
        number,
        days,
      ])
    }
  })
}, 120_000)
afterAll(async () => {
  await db?.close()
})

describe('weekly report to-dos', () => {
  it('counts unanswered inquiries and soon-expiring certificates of this workspace', async () => {
    expect(await counts(A, user(1))).toEqual({ unanswered: 1, facts: 0, certificates: 1, domains: 0, balance: 0 })
    expect(await counts(B, user(3))).toEqual({ unanswered: 0, facts: 0, certificates: 0, domains: 0, balance: 0 })
  })

  it('leaves out what a role cannot see and refuses another workspace', async () => {
    expect(await counts(A, user(2))).toEqual({ unanswered: 1 })
    await expect(readWeeklyTodos(session(A, user(3)))).rejects.toThrow()
  })
})
