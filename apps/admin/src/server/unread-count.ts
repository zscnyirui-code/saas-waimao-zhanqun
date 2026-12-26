// A6-01: the number on the bell, read from the stored notifications while the shell renders.
import { hasConfiguredDatabaseUrl } from './api-http'
import { getDb } from './db'
import { currentSession } from './session'

/** null when it cannot be read: the bell then shows no number, never an invented one. */
export async function unreadNotificationCount(): Promise<number | null> {
  try {
    if (!hasConfiguredDatabaseUrl()) return null
    const session = await currentSession()
    if (!session) return null
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM notification
          WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND channel = 'IN_APP' AND read_at IS NULL`,
        [session.tenantId, session.userId],
      ),
    )
    return rows[0]?.count ?? null
  } catch {
    return null
  }
}
