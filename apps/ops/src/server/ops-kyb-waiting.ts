// A verification decision that waits for a second staff member, for the queues that list cases.

import type { Db } from '../../../../packages/db/src/index.ts'

/** SQL: a decision on this row's current version is waiting. `c` is the kyb_case table or its alias. */
export const kybAwaitingSecondSql = (c: string) =>
  `EXISTS (SELECT 1 FROM staff_action a
            WHERE a.action_type = 'KYB_DECISION' AND a.target_type = 'kyb_case' AND a.target_ref = ${c}.id::text
              AND a.status = 'PENDING_REVIEW' AND a.review_mode = 'SECOND_PERSON' AND (a.params->>'expectedVersion')::int = ${c}.version)`

export async function listKybCasesAwaitingSecond(db: Db, staffId: string): Promise<readonly string[]> {
  return db.asPlatform({ staffId, reason: '运营台读取等待第二人复核的企业验证案件' }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`SELECT c.id::text AS id FROM kyb_case c WHERE ${kybAwaitingSecondSql('c')}`)
    return rows.map((r) => r.id)
  })
}
