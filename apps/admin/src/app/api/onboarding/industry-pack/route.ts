import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { changeIndustryPack } from '@/server/industry-pack-choice'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({ industryCode: z.string().min(1).max(40) })

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await changeIndustryPack(await getDb(), gated.session, parsed.data.industryCode))
  } catch (error) {
    return mapRouteError(error)
  }
}
