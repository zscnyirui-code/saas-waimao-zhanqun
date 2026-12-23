// A6-02：停用本人已登记的浏览器。保留订阅行及送达历史；不读取推送地址、密钥或设备标签。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function DELETE(request: Request, context: { params: Promise<{ deviceId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (request.headers.get('origin') !== publicUrl(request).origin) return failure('forbidden')
    const { deviceId } = await context.params
    if (!uuid.test(deviceId)) return failure('invalid_input')

    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `WITH revoked AS (
           UPDATE push_subscription SET status = 'REVOKED'
            WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND id = $3::uuid AND status <> 'REVOKED'
           RETURNING id
         )
         INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
         SELECT $1::uuid, 'USER', $2::uuid, 'push_subscription.revoke', 'push_subscription', id FROM revoked`,
        [session.tenantId, session.userId, deviceId],
      ),
    )
    // 找不到、不属于本人和已撤销的订阅同样无须处理；不对调用方透露别人的设备是否存在。
    return new Response(null, { status: 204, headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
