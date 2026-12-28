// A5-18：账单争议提报接口 POST /api/wallet/disputes（接收 chargeRef 短码或 UUID，落盘 BILLING_DISPUTE 工单）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { canDisputeCharge, requireActiveWalletMemberRole, toIsoString, toShortWalletCode, WALLET_CURRENCIES } from '../_shared'

export const dynamic = 'force-dynamic'

const disputeBodySchema = z.strictObject({
  chargeRef: z.string().trim().min(3).max(128),
  amountMinor: z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,16}$/)]),
  currency: z.enum(WALLET_CURRENCIES),
  category: z.string().trim().min(2).max(64),
  // 与页面校验一致（至少 8 个字符）
  detail: z.string().trim().min(8).max(4000),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = disputeBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      if (!canDisputeCharge(await requireActiveWalletMemberRole(tx, session))) {
        throw new AppError('forbidden', 'Only the owner or finance can dispute a charge')
      }

      // 短码对得上本租户的扣费时记下它的编号：各钱包页按这个编号认“已在争议中”
      const charge = await tx.query<{ id: string }>(
        `SELECT id::text AS id FROM usage_charge
          WHERE tenant_id = $1::uuid
            -- receipts before 2026-12 quoted the same eight characters with CHG-
            AND 'USG-' || upper(left(replace(id::text, '-', ''), 4) || right(id::text, 4)) = regexp_replace(upper($2), '^CHG-', 'USG-')
          LIMIT 1`,
        [session.tenantId, parsed.data.chargeRef],
      )

      const subject = `Billing dispute · ${parsed.data.chargeRef}`
      const ticketContext = {
        usageChargeId: charge.rows[0]?.id,
        chargeRef: parsed.data.chargeRef,
        amountMinor: String(parsed.data.amountMinor),
        currency: parsed.data.currency,
        disputeCategory: parsed.data.category,
      }

      const ticketIns = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1::uuid, 'BILLING_DISPUTE', 'NORMAL', $2, 'ADMIN', $3::uuid, $4::jsonb)
         RETURNING id, created_at`,
        [session.tenantId, subject, session.userId, JSON.stringify(ticketContext)],
      )
      const ticket = ticketIns.rows[0]
      if (!ticket) {
        throw new AppError('external_unavailable', 'Failed to create billing dispute ticket')
      }

      await tx.query(
        `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
         VALUES ($1::uuid, $2::uuid, 'USER', $3::uuid, $4)`,
        [session.tenantId, ticket.id, session.userId, parsed.data.detail],
      )

      return {
        disputeId: toShortWalletCode(ticket.id, 'DSP'),
        chargeRef: parsed.data.chargeRef,
        submittedAt: toIsoString(ticket.created_at),
      }
    })

    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
