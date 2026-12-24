import { publicUrl } from '@platform/access-gate'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

function toBase64UrlUserHandle(userId: string): string {
  const hex = userId.replace(/-/g, '')
  if (/^[0-9a-f]{32}$/i.test(hex)) {
    return Buffer.from(hex, 'hex').toString('base64url')
  }
  return Buffer.from(userId, 'utf8').toString('base64url')
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const rpId = publicUrl(request).hostname
    const userHandle = toBase64UrlUserHandle(session.userId)
    const db = await getDb()

    const rows = await db.asAuth({ userId: session.userId }, async (tx) => {
      const res = await tx.query<{
        id: string
        label: string | null
        credential_id: Buffer | Uint8Array | null
        idp_ref: string | null
        created_at: Date | string
        last_used_at: Date | string | null
      }>(
        `SELECT id::text AS id,
                label,
                credential_id,
                idp_ref,
                created_at,
                last_used_at
           FROM auth_factor
          WHERE user_id = app_user_id()
            AND kind = 'PASSKEY'
          ORDER BY created_at DESC`,
      )
      return res.rows
    })

    const passkeys = rows.map((row) => {
      const credentialId =
        row.credential_id && row.credential_id.byteLength > 0
          ? Buffer.from(row.credential_id).toString('base64url')
          : row.idp_ref?.trim() || Buffer.from(row.id.replace(/-/g, ''), 'hex').toString('base64url')
      return {
        credentialId,
        nickname: row.label?.trim() || undefined,
        registeredAt: new Date(row.created_at).toISOString(),
        lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
        transports: ['internal'],
      }
    })

    return jsonOk({
      rpId,
      userId: userHandle,
      passkeyUserId: userHandle,
      passkeys,
      credentials: passkeys,
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
