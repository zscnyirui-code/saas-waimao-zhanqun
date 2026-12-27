// Dispute from /wallet/usage-ledger: finds the charge by its short reference, then files it through the existing usage dispute route.
import { z } from 'zod'
import { requireActiveWalletMemberRole } from '@/app/api/wallet/_shared'
import { POST as disputeUsage } from '@/app/api/wallet/usage/[usageId]/disputes/route'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const CATEGORY = {
  TOKEN_COUNT_MISMATCH: 'QUANTITY_MISMATCH',
  DUPLICATE_DEDUCTION: 'DUPLICATE_DEDUCTION',
  FAILED_TASK_CHARGED: 'FAILED_TASK_CHARGED',
  UNIT_PRICE_DISCREPANCY: 'OTHER_BILLING_ISSUE',
} as const

const bodySchema = z.strictObject({
  usageRef: z.string().regex(/^USG-[0-9A-F]{8}$/),
  reasonCode: z.enum(['TOKEN_COUNT_MISMATCH', 'DUPLICATE_DEDUCTION', 'FAILED_TASK_CHARGED', 'UNIT_PRICE_DISCREPANCY']),
  detail: z.string().trim().min(6).max(3900),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const headers = new Headers(request.headers)
    headers.delete('content-length')
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { usageRef, reasonCode, detail } = parsed.data
    const db = await getDb()
    const found = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      return tx.query<{ id: string }>(
        `SELECT id::text AS id FROM usage_charge
          WHERE tenant_id = $1::uuid AND upper(left(id::text, 4) || right(id::text, 4)) = $2 LIMIT 2`,
        [session.tenantId, usageRef.slice(4)],
      )
    })
    const usageId = found.rows[0]?.id
    if (!usageId || found.rows.length > 1) return jsonFailure('not_found')

    const filed = await disputeUsage(
      new Request(request.url, { method: 'POST', headers, body: JSON.stringify({ reason: `${reasonCode}: ${detail}`, category: CATEGORY[reasonCode] }) }),
      { params: Promise.resolve({ usageId }) },
    )
    if (!filed.ok) return filed
    const receipt = (await filed.json()) as { ticketNo: string; submittedAt: string }
    return jsonOk({ ticketId: receipt.ticketNo, submittedAt: receipt.submittedAt }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
