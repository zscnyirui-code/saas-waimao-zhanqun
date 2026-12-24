import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  microsPerMinorUnit,
  openOrLockWallet,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  WALLET_CURRENCIES,
} from '../_shared'

export const dynamic = 'force-dynamic'

const PositiveIntOrString = z.union([
  z.number().int().min(1).max(1_000_000_000_000),
  z
    .string()
    .regex(/^[1-9]\d{0,12}$/)
    .transform((v) => Number(v)),
])

const CreateOverrunGrantSchema = z.object({
  currency: z.string().min(3).max(3).optional(),
  overrunLimitMinor: PositiveIntOrString,
  reason: z.string().trim().min(4).max(500),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<{
        id: string
        currency: string
        overrun_limit_micros: string
        reason: string
        created_at: Date | string
      }>(
        `SELECT id::text AS id, currency, overrun_limit_micros::text AS overrun_limit_micros, reason, created_at
           FROM wallet_overrun_grant
          WHERE tenant_id = $1::uuid
            AND status = 'ACTIVE'
          ORDER BY created_at DESC
          LIMIT 1`,
        [session.tenantId],
      )
      const active = res.rows[0]
      if (!active) return { activeGrant: null }
      const divisor = microsPerMinorUnit(active.currency)
      const limitMinor = Number(toBigIntSafe(active.overrun_limit_micros) / divisor)
      return {
        activeGrant: {
          grantId: toShortWalletCode(active.id, 'OVR'),
          currency: active.currency,
          overrunLimitMinor: String(limitMinor),
          overrunLimitCents: limitMinor,
          reason: active.reason,
          authorizedAt: toIsoString(active.created_at),
          scope: 'SINGLE_BATCH_ONLY' as const,
        },
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = CreateOverrunGrantSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const body = parsed.data
    const db = await getDb()

    const created = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      const wRes = await tx.query<{ currency: SupportedWalletCurrency }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1', [session.tenantId])
      let currency: SupportedWalletCurrency = wRes.rows[0]?.currency ?? 'CNY'
      if (!wRes.rows[0]) {
        const candidate = (body.currency ?? 'CNY').trim().toUpperCase()
        currency = (WALLET_CURRENCIES as readonly string[]).includes(candidate) ? (candidate as SupportedWalletCurrency) : 'CNY'
        await openOrLockWallet(tx, session, currency)
      }

      const factor = microsPerMinorUnit(currency)
      const limitMicros = String(BigInt(body.overrunLimitMinor) * factor)

      await tx.query(
        `UPDATE wallet_overrun_grant
            SET status = 'REVOKED'
          WHERE tenant_id = $1::uuid
            AND status = 'ACTIVE'`,
        [session.tenantId],
      )

      const ins = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO wallet_overrun_grant (tenant_id, currency, overrun_limit_micros, reason, authorized_by, status)
         VALUES ($1::uuid, $2, $3::bigint, $4, $5::uuid, 'ACTIVE')
         RETURNING id::text AS id, created_at`,
        [session.tenantId, currency, limitMicros, body.reason, session.userId],
      )
      const row = ins.rows[0]
      if (!row) return null

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.overrun_grant_authorized', 'wallet_overrun_grant', $3::uuid, $4::jsonb)`,
        [
          session.tenantId,
          session.userId,
          row.id,
          JSON.stringify({
            currency,
            overrunLimitMinor: body.overrunLimitMinor,
            reason: body.reason,
          }),
        ],
      )

      return {
        grantId: toShortWalletCode(row.id, 'OVR'),
        currency,
        overrunLimitMinor: String(body.overrunLimitMinor),
        overrunLimitCents: body.overrunLimitMinor,
        reason: body.reason,
        authorizedAt: toIsoString(row.created_at),
        scope: 'SINGLE_BATCH_ONLY' as const,
      }
    })

    if (!created) return jsonFailure('external_unavailable', 503)
    return jsonOk({ grant: created }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
