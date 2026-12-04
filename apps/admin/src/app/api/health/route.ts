// 健康检查：进程活着、数据库连得上、连接身份对。不带任何业务数据，不需要登录；对外只回 ok 与 db（B-017），身份细节只进服务端日志。
//
// 探针不依赖在册成员：商户后台入口（admin）开放 app_user 与 app_auth，其中 app_user 只接受带 userId 的成员会话
// （asTenant 要求 actor，admin 入口又不允许 SYSTEM / BUYER 程序会话），所以用认证角色 app_auth 开一个空事务探库；
// 只有买家角色的入口用 asPublic。成员与租户上下文都不碰。
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const PROBE_TENANT = '00000000-0000-4000-8000-000000000000'
const IDENTITY_SQL = 'SELECT session_user::text AS login, current_user::text AS role'

type Identity = { login: string; role: string }

export async function GET(): Promise<Response> {
  try {
    const db = await getDb()
    let identity: Identity | undefined
    let expected: string
    if (db.roles.includes('app_auth')) {
      expected = 'app_auth'
      identity = (await db.asAuth({}, (tx) => tx.query<Identity>(IDENTITY_SQL))).rows[0]
    } else if (db.roles.includes('app_public')) {
      expected = 'app_public'
      identity = (await db.asPublic({ tenantId: PROBE_TENANT }, (tx) => tx.query<Identity>(IDENTITY_SQL))).rows[0]
    } else {
      console.error('[health] this entry exposes neither app_auth nor app_public; cannot probe without a member session')
      return DOWN()
    }
    // 探到的角色不是本入口应有的角色或没有结果时按失败处理；误用库所有者连接由启动时的 assertAppIdentity 拦下（getDb 失败走 catch）。
    // 登录名与角色只进服务端日志，对外只回 ok 与 db（FIX-FRZ-09-HEALTH）
    if (!identity || identity.role !== expected) {
      console.error(
        '[health] unexpected connection identity:',
        identity ? `login=${identity.login} role=${identity.role}` : 'no row',
        `expected role=${expected}`,
      )
      return DOWN()
    }
    return Response.json({ ok: true, db: 'ok' })
  } catch (e) {
    // 细节只进服务端日志，不对外
    console.error('[health] database check failed:', e instanceof Error ? e.message : e)
    return DOWN()
  }
}

const DOWN = (): Response => Response.json({ ok: false, db: 'down' }, { status: 503 })
