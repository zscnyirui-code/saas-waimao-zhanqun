// A5-18 / ADM-WALLET-REFUND-INVOICE-API：单笔消耗争议提报 POST /api/wallet/usage/[usageId]/disputes（校验本租户 usage_charge 归属与 >=10 字理由，创建 BILLING_DISPUTE 工单）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { canDisputeCharge, requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../../../_shared'

export const dynamic = 'force-dynamic'

const usageDisputeBodySchema = z.strictObject({
  reason: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 10 && v.length <= 4000),
  category: z.enum(['DUPLICATE_DEDUCTION', 'FAILED_TASK_CHARGED', 'QUANTITY_MISMATCH', 'OTHER_BILLING_ISSUE']).optional(),
})

export async function POST(request: Request, context: { params: Promise<{ usageId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const { usageId } = await context.params
    if (!isValidUuid(usageId)) return jsonFailure('not_found')

    const parsed = usageDisputeBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const normalizedUsageId = usageId.toLowerCase()

    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      if (!canDisputeCharge(await requireActiveWalletMemberRole(tx, session))) {
        throw new AppError('forbidden', 'Only the owner or finance can dispute a charge')
      }

      const usageRes = await tx.query<{
        id: string
        task_key: string
        currency: string
        amount_micros: string
      }>(
        `SELECT id, task_key, currency, amount_micros::text AS amount_micros
           FROM usage_charge
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
          LIMIT 1`,
        [session.tenantId, normalizedUsageId],
      )
      const usageRow = usageRes.rows[0]
      if (!usageRow) {
        throw new AppError('not_found', 'Usage charge not found in current tenant')
      }

      const shortUsageRef = toShortWalletCode(usageRow.id, 'USG')
      const subject = `Billing dispute · ${usageRow.task_key} (${shortUsageRef})`
      const ticketContext = {
        usageChargeId: usageRow.id,
        taskKey: usageRow.task_key,
        currency: usageRow.currency,
        amountMicros: usageRow.amount_micros,
        disputeCategory: parsed.data.category ?? 'OTHER_BILLING_ISSUE',
      }

      const ticketIns = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1::uuid, 'BILLING_DISPUTE', 'NORMAL', $2, 'ADMIN', $3::uuid, $4::jsonb)
         RETURNING id, created_at`,
        [session.tenantId, subject, session.userId, JSON.stringify(ticketContext)],
      )
      const createdTicket = ticketIns.rows[0]
      if (!createdTicket) {
        throw new AppError('external_unavailable', 'Failed to create billing dispute ticket')
      }

      await tx.query(
        `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, attachments)
         VALUES ($1::uuid, $2::uuid, 'USER', $3::uuid, $4, '[]'::jsonb)`,
        [session.tenantId, createdTicket.id, session.userId, parsed.data.reason],
      )

      return {
        status: 'ticket' as const,
        ticketNo: toShortWalletCode(createdTicket.id, 'TCK'),
        submittedAt: toIsoString(createdTicket.created_at),
      }
    })

    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
