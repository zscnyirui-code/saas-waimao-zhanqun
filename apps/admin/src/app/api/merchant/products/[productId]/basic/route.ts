import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { deleteMerchantProduct, patchProductBasicSchema, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import { type AdminSession, currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function PATCH(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  let session: AdminSession | undefined
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    session = auth.session
    const { productId } = await params
    if (!isValidUuid(productId)) return jsonFailure('not_found')
    const parsed = patchProductBasicSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const product = await updateMerchantProductBasic(await getDb(), auth.session, productId, parsed.data)
    return jsonOk({ product })
  } catch (error) {
    const specs = isAppError(error) ? (error.details as { unconfirmedSpecs?: string[] } | undefined)?.unconfirmedSpecs : undefined
    if (specs && session) {
      const { merchantNamesOfSpecs } = await import('@/server/spec-names')
      return jsonFailure('conflict', undefined, { reason: 'specs_unconfirmed', specs, specNames: await merchantNamesOfSpecs(await getDb(), session, specs) })
    }
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'picture_deleted') {
      return jsonFailure('invalid_input', undefined, { reason: 'picture_deleted' })
    }
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const url = new URL(request.url)
    if (url.search) return jsonFailure('invalid_input')
    const origin = request.headers.get('origin')
    if (origin && origin !== url.origin) {
      const fwdHost = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
      const fwdProto = request.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '')
      const publicOrigin = fwdHost ? `${fwdProto}://${fwdHost}` : url.origin
      if (origin !== publicOrigin) return jsonFailure('forbidden')
    }
    const session = await currentSession()
    if (!session || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
      return jsonFailure('unauthenticated')
    }
    const { productId } = await params
    if (!isValidUuid(productId)) return jsonFailure('not_found')
    const result = await deleteMerchantProduct(await getDb(), session, productId)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
