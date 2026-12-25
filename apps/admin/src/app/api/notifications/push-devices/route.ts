// A6-02：供成员在设置里辨认、登记与停用自己的推送设备；无需向前端取出或解密订阅地址与密钥。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { registerPushDeviceInPg, revokePushDeviceInPg } from '@/server/push-device-register'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const pageSize = 50
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Device = { id: string; label: string | null; status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' }

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  statusOverride?: number,
): Response {
  return Response.json({ code }, { status: statusOverride ?? ERROR_CODES[code], headers })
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

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')

    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
    if (mediaType !== 'application/json') return failure('invalid_input', 415)

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return failure('invalid_input')
    }

    const result = await registerPushDeviceInPg(await getDb(), session, body, request.headers.get('user-agent'))
    if (!result.ok) {
      return failure(result.code)
    }

    return Response.json({ item: result.item }, { status: 201, headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    const pgCode = (error as { code?: unknown } | null)?.code
    if (pgCode === '42501') return failure('forbidden')
    if (pgCode === '23505') return failure('conflict')
    return failure('external_unavailable')
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')

    const queryId = url.searchParams.get('id')
    let bodyRecord: Record<string, unknown> = {}
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
    if (mediaType === 'application/json') {
      const parsed = (await request.json().catch(() => null)) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        bodyRecord = parsed as Record<string, unknown>
      }
    }

    const deviceId = queryId ?? (typeof bodyRecord.id === 'string' ? bodyRecord.id : null)
    const endpoint = typeof bodyRecord.endpoint === 'string' ? bodyRecord.endpoint : null
    const result = await revokePushDeviceInPg(await getDb(), session, { deviceId, endpoint })
    if (!result.ok) {
      return failure(result.code)
    }

    return Response.json({ ok: true, revokedId: result.revokedId }, { status: 200, headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    const pgCode = (error as { code?: unknown } | null)?.code
    if (pgCode === '42501') return failure('forbidden')
    return failure('external_unavailable')
  }
}
