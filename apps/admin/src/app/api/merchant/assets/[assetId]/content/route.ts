import { jsonFailure, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantAsset } from '@/server/merchant-assets'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const asset = await readMerchantAsset(await getDb(), session, (await params).assetId)
    if (!asset) return jsonFailure('not_found')
    // SVG 能带脚本：只让它当图片用，直接打开时下载
    const inline = asset.mimeType !== 'image/svg+xml'
    return new Response(new Uint8Array(asset.body), {
      headers: {
        'content-type': asset.mimeType,
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(asset.fileName)}`,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
