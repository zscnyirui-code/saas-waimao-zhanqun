// B1-13：GET 删除前的影响清单；DELETE 删除原件。租户与成员以会话为准。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { AssetInUse } from '@/server/asset-uses'
import { getDb } from '@/server/db'
import { requestFactLocale } from '@/server/fact-locale'
import { deleteOriginal, RefusedLogoInUse, readDeleteImpact } from '@/server/source-originals'

export const dynamic = 'force-dynamic'

// 页面会把带横线的 UUID 换成短码，所以两种写法都收
const ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
type Context = { params: Promise<{ fileId: string }> }

export async function GET(request: Request, { params }: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { fileId } = await params
    if (!ID.test(fileId)) return jsonFailure('not_found')
    return jsonOk({ affected: await readDeleteImpact(await getDb(), session, fileId, requestFactLocale(request)) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { fileId } = await params
    if (!ID.test(fileId)) return jsonFailure('not_found')
    return jsonOk({ affected: await deleteOriginal(await getDb(), auth.session, fileId, requestFactLocale(request)) })
  } catch (error) {
    if (error instanceof RefusedLogoInUse) return jsonFailure('conflict', 409, { reason: 'refused_logo_in_use' })
    if (error instanceof AssetInUse) return jsonFailure('conflict', 409, { reason: 'asset_in_use', uses: error.uses })
    return mapRouteError(error)
  }
}
