// A2-06: the workspace switch "sales see only the inquiries assigned to them". Read paths already enforce the column.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export const dynamic = 'force-dynamic'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

const bodySchema = z.strictObject({ enabled: z.boolean() })

/** Only the workspace OWNER or an ADMIN may see or change the switch. */
async function readForManager(tx: Tx): Promise<boolean> {
  const res = await tx.query<{ role: string; enabled: boolean }>(
    `SELECT m.role, t.sales_sees_own_inquiries_only AS enabled
       FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'`,
  )
  const row = res.rows[0]
  if (row?.role !== 'OWNER' && row?.role !== 'ADMIN') throw new AppError('forbidden', 'only the owner or an admin can change this')
  return row.enabled
}

async function write(db: Db, session: AdminSession, enabled: boolean): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if ((await readForManager(tx)) === enabled) return
    await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only = $1 WHERE id = app_tenant_id()', [enabled])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'tenant.sales_visibility_changed', 'TENANT', app_tenant_id(), $1::jsonb)`,
      [JSON.stringify({ salesSeesOwnInquiriesOnly: enabled })],
    )
  })
}

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const db = await getDb()
    return jsonOk({ enabled: await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, readForManager) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = bodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    await write(await getDb(), auth.session, parsed.data.enabled)
    return jsonOk({ enabled: parsed.data.enabled })
  } catch (error) {
    return mapRouteError(error)
  }
}
