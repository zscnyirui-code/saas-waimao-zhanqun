import { publicUrl } from '@platform/access-gate'
import { isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const ALLOWED_PUBLISH_MODES = new Set(['ONE_CLICK_CONFIRM', 'FULL_AUTO'])

type PublishMode = 'ONE_CLICK_CONFIRM' | 'FULL_AUTO'

function jsonError(status: number, code: string) {
  return Response.json({ error: code, code }, { status, headers: NO_STORE_HEADERS })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return jsonError(401, 'unauthenticated')
    if (new URL(request.url).search) return jsonError(400, 'invalid_input')

    const db = await getDb()
    const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const [policyRes, canRes] = await Promise.all([
        tx.query<{ publish_mode: string; monthly_cap: number; standing_grant_active: boolean }>(
          'SELECT publish_mode, monthly_cap, standing_grant_active FROM content_hub_policy WHERE tenant_id = $1::uuid LIMIT 1',
          [session.tenantId],
        ),
        tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'site.publish', 'write') AS allowed`, [session.tenantId]),
      ])
      const row = policyRes.rows[0]
      const publishMode: PublishMode = row?.publish_mode === 'FULL_AUTO' ? 'FULL_AUTO' : 'ONE_CLICK_CONFIRM'
      const monthlyCap = typeof row?.monthly_cap === 'number' ? row.monthly_cap : 4
      const standingGrantActive = Boolean(row?.standing_grant_active)
      return {
        publishMode,
        monthlyCap,
        standingGrantActive,
        canWrite: canRes.rows[0]?.allowed === true,
      }
    })

    return Response.json(payload, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    if (isAppError(error)) return jsonError(error.status, error.code)
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return jsonError(403, 'forbidden')
    return jsonError(503, 'external_unavailable')
  }
}

async function handleUpsert(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return jsonError(401, 'unauthenticated')

    const originHeader = request.headers.get('origin')
    if (!originHeader || originHeader !== publicUrl(request).origin) {
      return jsonError(403, 'forbidden_origin')
    }
    if (new URL(request.url).search) return jsonError(400, 'invalid_input')

    const rawBody: unknown = await request.json().catch(() => null)
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return jsonError(400, 'invalid_input')
    }
    const rec = rawBody as Record<string, unknown>

    const rawMode =
      rec.publishMode === undefined || rec.publishMode === null
        ? 'ONE_CLICK_CONFIRM'
        : typeof rec.publishMode === 'string'
          ? rec.publishMode.trim().toUpperCase()
          : ''
    if (!ALLOWED_PUBLISH_MODES.has(rawMode)) {
      return jsonError(400, 'invalid_publish_mode')
    }
    const publishMode = rawMode as PublishMode

    const rawCapValue = rec.monthlyCap === undefined || rec.monthlyCap === null ? 4 : rec.monthlyCap
    const parsedCap =
      typeof rawCapValue === 'number' ? rawCapValue : typeof rawCapValue === 'string' && rawCapValue.trim() !== '' ? Number(rawCapValue.trim()) : Number.NaN
    if (!Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 20) {
      return jsonError(400, 'invalid_monthly_cap')
    }

    const standingGrantActive = publishMode === 'FULL_AUTO' ? Boolean(rec.standingGrantActive) : false

    const db = await getDb()
    let forbiddenRole = false

    const savedPolicy = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const canRes = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'site.publish', 'write') AS allowed`, [session.tenantId])
      if (canRes.rows[0]?.allowed !== true) {
        forbiddenRole = true
        return null
      }

      const upserted = await tx.query<{
        id: string
        publish_mode: string
        monthly_cap: number
        standing_grant_active: boolean
      }>(
        `INSERT INTO content_hub_policy (tenant_id, publish_mode, monthly_cap, standing_grant_active, updated_by, updated_at)
         VALUES ($1::uuid, $2, $3, $4, $5::uuid, now())
         ON CONFLICT (tenant_id) DO UPDATE
           SET publish_mode = EXCLUDED.publish_mode,
               monthly_cap = EXCLUDED.monthly_cap,
               standing_grant_active = EXCLUDED.standing_grant_active,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()
         RETURNING id::text AS id, publish_mode, monthly_cap, standing_grant_active`,
        [session.tenantId, publishMode, parsedCap, standingGrantActive, session.userId],
      )
      const row = upserted.rows[0]
      if (row) {
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, 'onboarding.content_policy.saved', 'content_hub_policy', $3::uuid, $4::jsonb)`,
          [
            session.tenantId,
            session.userId,
            row.id,
            JSON.stringify({
              publishMode,
              monthlyCap: parsedCap,
              standingGrantActive,
            }),
          ],
        )
      }
      return {
        saved: true as const,
        publishMode: (row?.publish_mode === 'FULL_AUTO' ? 'FULL_AUTO' : 'ONE_CLICK_CONFIRM') as PublishMode,
        monthlyCap: Number(row?.monthly_cap ?? parsedCap),
        standingGrantActive: Boolean(row?.standing_grant_active ?? standingGrantActive),
      }
    })

    if (forbiddenRole || !savedPolicy) {
      return jsonError(403, 'forbidden_policy_role')
    }

    return Response.json(savedPolicy, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    if (isAppError(error)) return jsonError(error.status, error.code)
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return jsonError(403, 'forbidden')
    return jsonError(503, 'external_unavailable')
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleUpsert(request)
}

export async function PUT(request: Request): Promise<Response> {
  return handleUpsert(request)
}
