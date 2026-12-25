import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { getDb } from '@/server/db'
import {
  acceptOwnershipTransferInDb,
  cancelOwnershipTransferInDb,
  loadOwnershipTransferFromDb,
  startOwnershipTransferInDb,
} from '@/server/ownership-transfer-pg'

export const dynamic = 'force-dynamic'

const startSchema = z.strictObject({ toUserId: z.uuid(), totpCode: z.string().regex(/^\d{6}$/), riskAccepted: z.literal(true) })
const idSchema = z.strictObject({ transferId: z.uuid() })

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const state = await loadOwnershipTransferFromDb(await getDb(), session)
    return state ? jsonOk(state) : jsonFailure('forbidden')
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = startSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { session } = gated
    const db = await getDb()
    const verified = await verifyMerchantTotpFactorInDb(db, {
      userId: session.userId,
      tenantId: session.tenantId,
      code: parsed.data.totpCode,
      env: totpEnv(),
    })
    // 400, not 403: the page reads 403 as "you are not the owner"
    if (!verified.verified) return jsonFailure('invalid_input', verified.reason === 'locked' ? 429 : 400)
    const outcome = await startOwnershipTransferInDb(db, session, parsed.data.toUserId)
    if (!outcome.ok) return Response.json({ code: outcome.code }, { status: outcome.status })
    return jsonOk({ transfer: outcome.transfer }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

async function actOnTransfer(request: Request, action: typeof cancelOwnershipTransferInDb): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = idSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const done = await action(await getDb(), gated.session, parsed.data.transferId)
    return done ? new Response(null, { status: 204 }) : jsonFailure('not_found')
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  return actOnTransfer(request, acceptOwnershipTransferInDb)
}

export async function DELETE(request: Request): Promise<Response> {
  return actOnTransfer(request, cancelOwnershipTransferInDb)
}
