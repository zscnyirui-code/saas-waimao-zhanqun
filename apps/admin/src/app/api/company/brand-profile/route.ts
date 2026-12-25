import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { brandProfileSchema, saveBrandProfile } from '@/server/company-profile-settings'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

/** /content/brand: brand profile and contact visibility. src/proxy.ts sends PATCH /api/company/profile here. */
export async function PATCH(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request, { maxBytes: 65_536 })
    if (gated instanceof Response) return gated
    const parsed = brandProfileSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveBrandProfile(await getDb(), gated.session, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
