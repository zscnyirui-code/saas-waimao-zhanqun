// A5-19：开票抬头保存接口 PUT /api/wallet/invoices/profile（当前主库尚未建立 invoice_profile 表，诚实返回 501 严禁伪造持久化）。
import { z } from 'zod'
import { jsonFailure, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole } from '../../_shared'

export const dynamic = 'force-dynamic'

const invoiceProfileSchema = z.strictObject({
  legalName: z.string().trim().min(1).max(200),
  taxId: z.string().trim().min(1).max(80),
  registeredAddress: z.string().trim().min(1).max(400),
  billingEmail: z.string().trim().email().max(200),
})

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = invoiceProfileSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
    })

    return Response.json(
      {
        error: 'invoice_profile_storage_unavailable',
        message: 'Dedicated invoice profile storage is not provisioned in this environment yet.',
      },
      { status: 501, headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
