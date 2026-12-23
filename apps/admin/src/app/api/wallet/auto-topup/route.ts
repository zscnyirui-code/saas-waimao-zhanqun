// A5-07：自动充值设置读写接口 GET/PUT /api/wallet/auto-topup（直连 wallet 与 topup 表，严格租户 RLS）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toBigIntSafe, toIsoString } from '../_shared'

export const dynamic = 'force-dynamic'

const MICROS_PER_CENT = 10_000n

const AutoTopupUpdateSchema = z.strictObject({
  enabled: z.boolean(),
  triggerThresholdCents: z.number().int().min(100).max(1_000_000_000),
  singleTopupCents: z.number().int().min(100).max(1_000_000_000),
  monthlyCapCents: z.number().int().min(100).max(1_000_000_000),
})

interface WalletAutoTopupRow {
  auto_topup_enabled: boolean
  auto_topup_threshold_micros: string | null
  auto_topup_amount_minor: string | null
  auto_topup_monthly_cap_minor: string | null
  has_payment_ref: boolean
  updated_at: Date | string
}

async function readAutoTopupState(tx: Parameters<Parameters<Awaited<ReturnType<typeof getDb>>['asTenant']>[1]>[0], tenantId: string) {
  const walletRes = await tx.query<WalletAutoTopupRow>(
    `SELECT
       auto_topup_enabled,
       auto_topup_threshold_micros::text AS auto_topup_threshold_micros,
       auto_topup_amount_minor::text AS auto_topup_amount_minor,
       auto_topup_monthly_cap_minor::text AS auto_topup_monthly_cap_minor,
       (auto_topup_payment_ref_enc IS NOT NULL) AS has_payment_ref,
       updated_at
       FROM wallet
      WHERE tenant_id = $1::uuid
      LIMIT 1`,
    [tenantId],
  )
  const wRow = walletRes.rows[0]
  if (!wRow) {
    return {
      walletOpened: false,
      enabled: false,
      triggerThresholdCents: 0,
      singleTopupCents: 0,
      monthlyCapCents: 0,
      monthlyUsedCents: 0,
      monthlyCapReached: false,
      debitChannelConnected: false,
      updatedAt: null as string | null,
    }
  }

  const usedRes = await tx.query<{ used_minor: string }>(
    `SELECT COALESCE(SUM(amount_minor), 0)::text AS used_minor
       FROM topup
      WHERE tenant_id = $1::uuid
        AND is_auto = true
        AND status = 'CREDITED'
        AND created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
    [tenantId],
  )
  const monthlyUsedCents = Number(toBigIntSafe(usedRes.rows[0]?.used_minor))
  const triggerThresholdCents = Number(toBigIntSafe(wRow.auto_topup_threshold_micros) / MICROS_PER_CENT)
  const singleTopupCents = Number(toBigIntSafe(wRow.auto_topup_amount_minor))
  const monthlyCapCents = Number(toBigIntSafe(wRow.auto_topup_monthly_cap_minor))

  return {
    walletOpened: true,
    enabled: wRow.auto_topup_enabled,
    triggerThresholdCents,
    singleTopupCents,
    monthlyCapCents,
    monthlyUsedCents,
    monthlyCapReached: monthlyCapCents > 0 && monthlyUsedCents >= monthlyCapCents,
    debitChannelConnected: wRow.has_payment_ref,
    updatedAt: toIsoString(wRow.updated_at),
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      return readAutoTopupState(tx, session.tenantId)
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = AutoTopupUpdateSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const body = parsed.data
    if (body.monthlyCapCents < body.singleTopupCents) {
      return jsonFailure('invalid_input')
    }

    const { session } = gated
    const db = await getDb()
    const updated = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      const thresholdMicros = String(BigInt(body.triggerThresholdCents) * MICROS_PER_CENT)
      const res = await tx.query<{ tenant_id: string }>(
        `UPDATE wallet
            SET auto_topup_enabled = $2,
                auto_topup_threshold_micros = $3::bigint,
                auto_topup_amount_minor = $4::bigint,
                auto_topup_monthly_cap_minor = $5::bigint,
                updated_at = now()
          WHERE tenant_id = $1::uuid
          RETURNING tenant_id`,
        [session.tenantId, body.enabled, thresholdMicros, String(body.singleTopupCents), String(body.monthlyCapCents)],
      )
      if (!res.rows[0]) return null
      return readAutoTopupState(tx, session.tenantId)
    })

    if (!updated) {
      return jsonFailure('not_found')
    }
    return jsonOk(updated)
  } catch (error) {
    return mapRouteError(error)
  }
}
