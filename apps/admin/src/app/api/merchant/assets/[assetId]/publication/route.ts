import { publicUrl } from '@platform/access-gate'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { publishPhoto, publishPhotoSchema, withdrawPhoto } from '@/server/photo-publication'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ assetId: string }> }

export async function POST(request: Request, { params }: Context): Promise<Response> {
  try {
    // 三个网站尺寸一起发：按 base64 放宽请求体上限
    const input = await requireJsonMutationSession(request, { maxBytes: 13 * 1024 * 1024 })
    if (input instanceof Response) return input
    const parsed = publishPhotoSchema.safeParse(input.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await publishPhoto(await getDb(), input.session, (await params).assetId, parsed.data)
    return jsonOk({ ok: true }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (request.headers.get('origin') !== publicUrl(request).origin) return jsonFailure('forbidden')
    await withdrawPhoto(await getDb(), session, (await params).assetId)
    return jsonOk({ ok: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
