// 健康检查：进程活着、数据库连得上、连接身份对。不带任何业务数据，不需要登录。
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const PROBE_TENANT = '00000000-0000-4000-8000-000000000000'

export async function GET(): Promise<Response> {
  try {
    const db = await getDb()
    const role = db.roles.includes('app_user') ? 'app_user' : db.roles[0]
    const row =
      role === 'app_user'
        ? await db.asTenant({ tenantId: PROBE_TENANT }, (tx) => tx.query<{ login: string; role: string }>('SELECT session_user::text AS login, current_user::text AS role'))
        : await db.asPublic({ tenantId: PROBE_TENANT }, (tx) => tx.query<{ login: string; role: string }>('SELECT session_user::text AS login, current_user::text AS role'))
    return Response.json({ ok: true, db: 'ok', login: row.rows[0]?.login, role: row.rows[0]?.role, roles: db.roles, profile: process.env.APP_PROFILE ?? 'local' })
  } catch (e) {
    // 细节只进服务端日志，不对外
    console.error('[health] database check failed:', e instanceof Error ? e.message : e)
    return Response.json({ ok: false, db: 'down' }, { status: 503 })
  }
}
