// A6-02：供成员在设置里辨认自己的推送设备；无需取出或解密订阅地址与密钥。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const pageSize = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Device = { id: string; label: string | null; status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const after = new URL(request.url).searchParams.get('after')
    if (after !== null && !uuid.test(after)) return failure('invalid_input')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<Device>(
        `SELECT id, device_label AS label, status FROM push_subscription
          WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND ($3::uuid IS NULL OR id > $3::uuid)
          ORDER BY id LIMIT $4::int`,
        [session.tenantId, session.userId, after, pageSize + 1],
      ),
    )
    const items = rows.slice(0, pageSize)
    return Response.json({ items, nextCursor: rows.length > pageSize ? items.at(-1)?.id : null }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
