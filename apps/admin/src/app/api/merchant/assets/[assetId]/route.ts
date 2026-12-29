// 直传页保存一张图片某一语言的描述（页面发到 ./alt/[locale]，由 next.config 转到这里）。读取仍在 ./alt/[locale]。
import { OPEN_SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { AssetInUse } from '@/server/asset-uses'
import { getDb } from '@/server/db'
import { deleteLibraryAsset } from '@/server/library-delete'
import { saveAssetAlt } from '@/server/merchant-assets'

export const dynamic = 'force-dynamic'

const body = z.object({ locale: z.enum(OPEN_SITE_LOCALES), alt: z.string().trim() })
// 语言放在请求头里：弹窗发出的请求体只有描述

// 页面会把带横线的 UUID 换成短码，所以两种写法都收
const ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

/** B5-09: delete a library file that nothing uses. A refusal names each use. */
export async function DELETE(request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { assetId } = await params
    if (!ID.test(assetId)) return jsonFailure('not_found')
    await deleteLibraryAsset(await getDb(), auth.session, assetId)
    return jsonOk({ deleted: true })
  } catch (error) {
    if (error instanceof AssetInUse) return jsonFailure('conflict', 409, { reason: 'asset_in_use', uses: error.uses })
    return mapRouteError(error)
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    const parsed = body.safeParse({ ...(input.body as object), locale: request.headers.get('x-asset-alt-save') })
    if (!parsed.success) return jsonFailure('invalid_input')
    await saveAssetAlt(await getDb(), input.session, (await params).assetId, parsed.data.locale, parsed.data.alt)
    return jsonOk({ alt: parsed.data.alt })
  } catch (error) {
    return mapRouteError(error)
  }
}
