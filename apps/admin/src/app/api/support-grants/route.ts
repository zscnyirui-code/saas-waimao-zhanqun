// A2-08 支持访问：运营台从工单发起申请，工作区所有者在这里同意、拒绝或提前结束。
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { approveSupportAccessInDb, endSupportAccessInDb, loadSupportAccessFromDb } from '@/server/support-access-pg'

export const dynamic = 'force-dynamic'

const approveSchema = z.strictObject({
  grantId: z.uuid(),
  durationMinutes: z.number().int().min(1).max(120),
  accessMode: z.literal('READ_ONLY'),
  consentVia: z.literal('ADMIN_CONSOLE'),
})
const idSchema = z.strictObject({ grantId: z.uuid() })

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const state = await loadSupportAccessFromDb(await getDb(), session)
    return state ? jsonOk(state) : jsonFailure('forbidden')
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = approveSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await approveSupportAccessInDb(await getDb(), gated.session, parsed.data.grantId, parsed.data.durationMinutes)
    if (result === 'forbidden' || result === 'not_found') return jsonFailure(result)
    return jsonOk({ grant: result }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = idSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await endSupportAccessInDb(await getDb(), gated.session, parsed.data.grantId)
    return result === 'done' ? new Response(null, { status: 204 }) : jsonFailure(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
