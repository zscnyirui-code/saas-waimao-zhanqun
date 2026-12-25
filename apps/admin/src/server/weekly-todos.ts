// G4-02: 经营周报的待办。每一项只在成员有对应查看权时给数，没有权限的项目不出现。
import { getDb } from '@/server/db'
import { visibleInquirySql } from '@/server/own-inquiry-sql'
import type { AdminSession } from '@/server/session'

export const WEEKLY_TODO_KEYS = ['unanswered', 'facts', 'certificates', 'domains', 'balance'] as const
export type WeeklyTodoKey = (typeof WEEKLY_TODO_KEYS)[number]
export type WeeklyTodo = { readonly key: WeeklyTodoKey; readonly count: number }

const TODOS: Record<WeeklyTodoKey, { readonly permission: string; readonly sql: string }> = {
  unanswered: {
    permission: 'inquiry.view',
    sql: `SELECT count(*)::int AS n FROM inquiry i WHERE tenant_id = $1::uuid AND first_replied_at IS NULL AND NOT is_test AND status IN ('NEW', 'IN_PROGRESS')
            AND ${visibleInquirySql('i')}`,
  },
  facts: { permission: 'fact.manage', sql: `SELECT count(*)::int AS n FROM fact WHERE tenant_id = $1::uuid AND status = 'DRAFT'` },
  certificates: {
    permission: 'fact.manage',
    sql: `SELECT count(*)::int AS n FROM certificate WHERE tenant_id = $1::uuid AND valid_until IS NOT NULL AND valid_until <= current_date + 60`,
  },
  domains: {
    permission: 'domain.manage',
    sql: `SELECT count(*)::int AS n FROM site_domain WHERE tenant_id = $1::uuid AND status IN ('PENDING_DNS', 'VERIFYING', 'FAILED')`,
  },
  balance: {
    permission: 'wallet.manage',
    sql: `SELECT count(*)::int AS n FROM wallet w JOIN balance_gate b ON b.tenant_id = w.tenant_id
           WHERE w.tenant_id = $1::uuid AND w.low_balance_threshold_micros > 0 AND b.available_micros <= w.low_balance_threshold_micros`,
  },
}

export async function readWeeklyTodos(session: AdminSession): Promise<WeeklyTodo[]> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const todos: WeeklyTodo[] = []
    for (const key of WEEKLY_TODO_KEYS) {
      const { permission, sql } = TODOS[key]
      const can = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, $2, 'read') AS ok`, [session.tenantId, permission])
      if (can.rows[0]?.ok !== true) continue
      const res = await tx.query<{ n: number }>(sql, [session.tenantId])
      todos.push({ key, count: res.rows[0]?.n ?? 0 })
    }
    return todos
  })
}
