import { BrandFailure, readAssetImage } from '@/server/brand-store'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** Thumbnail of one of the signed-in tenant's own images, for the brand logo picker. */
export async function GET(_request: Request, context: { params: Promise<{ assetId: string }> }): Promise<Response> {
  const session = await currentSession()
  if (!session) return new Response(null, { status: 401 })
  const image = await readAssetImage(await getDb(), session, (await context.params).assetId).catch((error: unknown) => {
    if (error instanceof BrandFailure) return null
    throw error
  })
  if (!image) return new Response(null, { status: 404 })
  return new Response(Buffer.from(image.bytes), {
    headers: { 'Content-Type': image.mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' },
  })
}
