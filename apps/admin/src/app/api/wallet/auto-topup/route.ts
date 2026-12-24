// A5-07：自动充值设置读写接口 GET/PUT /api/wallet/auto-topup（兼容 budget-overrun 与 budget-invoice 两种载荷，严格校验 VND 0 位小数换算与扣款授权引用）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readAutoTopupState } from '../_auto-topup-state'
import { microsPerMinorUnit, requireActiveWalletMemberRole } from '../_shared'

export const dynamic = 'force-dynamic'

const NonNegIntOrString = z.union([
  z.number().int().min(0).max(1_000_000_000_000),
  z
    .string()
    .regex(/^\d{1,13}$/)
    .transform((v) => Number(v)),
])

const AutoTopupOverrunSchema = z.strictObject({
  enabled: z.boolean(),
  triggerThresholdCents: z.number().int().min(0).max(1_000_000_000_000),
  singleTopupCents: z.number().int().min(0).max(1_000_000_000_000),
  monthlyCapCents: z.number().int().min(0).max(1_000_000_000_000),
})

const AutoTopupInvoiceSchema = z.strictObject({
  currency: z.string().min(3).max(3).optional(),
  enabled: z.boolean(),
  triggerBelowMinor: NonNegIntOrString,
  rechargeAmountMinor: NonNegIntOrString,
  monthlyAutoCapMinor: NonNegIntOrString,
})

function parseAutoTopupBody(body: unknown): {
  readonly enabled: boolean
  readonly triggerThresholdMinor: number
  readonly singleTopupMinor: number
  readonly monthlyCapMinor: number
} | null {
  const r1 = AutoTopupOverrunSchema.safeParse(body)
  if (r1.success) {
    return {
      enabled: r1.data.enabled,
      triggerThresholdMinor: r1.data.triggerThresholdCents,
      singleTopupMinor: r1.data.singleTopupCents,
      monthlyCapMinor: r1.data.monthlyCapCents,
    }
  }
  const r2 = AutoTopupInvoiceSchema.safeParse(body)
  if (r2.success) {
    return {
      enabled: r2.data.enabled,
      triggerThresholdMinor: r2.data.triggerBelowMinor,
      singleTopupMinor: r2.data.rechargeAmountMinor,
      monthlyCapMinor: r2.data.monthlyAutoCapMinor,
    }
  }
  return null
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

    const body = parseAutoTopupBody(gated.body)
    if (!body) return jsonFailure('invalid_input')

    if (body.monthlyCapMinor > 0 && body.monthlyCapMinor < body.singleTopupMinor) {
      return jsonFailure('invalid_input')
    }
    if (body.enabled && (body.triggerThresholdMinor <= 0 || body.singleTopupMinor <= 0 || body.monthlyCapMinor <= 0)) {
      return jsonFailure('invalid_input')
    }

    const { session } = gated
    const db = await getDb()
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      const walletRes = await tx.query<{ currency: string; has_payment_ref: boolean }>(
        `SELECT currency, (auto_topup_payment_ref_enc IS NOT NULL) AS has_payment_ref
           FROM wallet
          WHERE tenant_id = $1::uuid
          LIMIT 1`,
        [session.tenantId],
      )
      const wRow = walletRes.rows[0]
      if (!wRow) return { kind: 'not_found' as const }

      // 严禁在未绑定扣款授权引用时启用自动充值（返回明确 409，绝不写入库或返回笼统 503）
      if (body.enabled && !wRow.has_payment_ref) {
        return { kind: 'mandate_required' as const }
      }

      const factor = microsPerMinorUnit(wRow.currency)
      const thresholdMicros = body.triggerThresholdMinor > 0 ? String(BigInt(body.triggerThresholdMinor) * factor) : null
      const singleMinor = body.singleTopupMinor > 0 ? String(body.singleTopupMinor) : null
      const capMinor = body.monthlyCapMinor > 0 ? String(body.monthlyCapMinor) : null

      await tx.query(
        `UPDATE wallet
            SET auto_topup_enabled = $2,
                auto_topup_threshold_micros = $3::bigint,
                auto_topup_amount_minor = $4::bigint,
                auto_topup_monthly_cap_minor = $5::bigint,
                updated_at = now()
          WHERE tenant_id = $1::uuid`,
        [session.tenantId, body.enabled, thresholdMicros, singleMinor, capMinor],
      )
      const state = await readAutoTopupState(tx, session.tenantId)
      return { kind: 'ok' as const, state }
    })

    if (outcome.kind === 'not_found') {
      return jsonFailure('not_found')
    }
    if (outcome.kind === 'mandate_required') {
      return jsonFailure('conflict', 409, { code: 'debit_mandate_required' })
    }
    return jsonOk(outcome.state)
  } catch (error) {
    return mapRouteError(error)
  }
}
