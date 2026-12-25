import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { assetTagsSchema, saveAssetTags } from '@/server/asset-finder'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    const parsed = assetTagsSchema.safeParse(input.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk({ tags: await saveAssetTags(await getDb(), input.session, (await params).assetId, parsed.data.tags) })
  } catch (error) {
    return mapRouteError(error)
  }
}
