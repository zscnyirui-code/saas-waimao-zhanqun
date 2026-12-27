// #124 公开的限时预览：无需登录。令牌决定看哪个租户的哪一版，请求里没有租户编号。
import { getDb } from '@/server/db'
import { openPreviewWithBrandAssets } from '@/server/preview-site-bundle'
import { type PreviewFile, previewHtml } from '@/server/site-preview-links'

export const dynamic = 'force-dynamic'

const HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  // Merchant content on the admin origin: an opaque sandbox keeps its scripts away from the console and its forms inert.
  'Content-Security-Policy': "sandbox allow-scripts; frame-ancestors 'none'",
  'Access-Control-Allow-Origin': '*',
}

const gone = () =>
  new Response('This preview link is not available. It may have expired or been revoked. / 预览链接已失效。', {
    status: 404,
    headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
  })

export async function GET(_request: Request, { params }: { params: Promise<{ token: string; path?: string[] }> }): Promise<Response> {
  const { token, path = [] } = await params
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return gone()
  try {
    const preview = await openPreviewWithBrandAssets(await getDb(), token)
    if (!preview) return gone()
    const wanted = path.join('/')
    let file: PreviewFile | undefined
    for (const name of [wanted, wanted ? `${wanted}/index.html` : 'index.html', `${wanted}.html`]) {
      file = name ? await preview.file(name) : undefined
      if (file) break
    }
    if (!file) return gone()
    const body = file.contentType.startsWith('text/html')
      ? previewHtml(typeof file.content === 'string' ? file.content : new TextDecoder().decode(file.content), `/api/preview/${token}`)
      : file.content
    return new Response(body as BodyInit, { headers: { ...HEADERS, 'Content-Type': file.contentType } })
  } catch (error) {
    console.error('[preview] render failed:', error instanceof Error ? error.message : error)
    return new Response('Preview could not be rendered. / 预览暂时无法生成。', { status: 503, headers: HEADERS })
  }
}
