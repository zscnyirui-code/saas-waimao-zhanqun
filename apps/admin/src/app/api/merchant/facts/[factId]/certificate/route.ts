import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { recordFactCertificate, saveCertificateSchema } from '@/server/fact-certificates'

export const dynamic = 'force-dynamic'

/** Adds or corrects the certificate details of a fact already entered (B2-09). */
export async function POST(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const parsed = saveCertificateSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await recordFactCertificate(await getDb(), auth.session, factId, parsed.data)
    return jsonOk({ saved: true })
  } catch (error) {
    const reason = isAppError(error) && error.code === 'conflict' ? (error.details as { reason?: string } | undefined)?.reason : undefined
    if (reason) return jsonFailure('conflict', undefined, { reason })
    return mapRouteError(error)
  }
}
