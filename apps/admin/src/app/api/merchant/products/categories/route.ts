import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { addCategory, addCategorySchema, type CategoryResult, editCategory, editCategorySchema } from '@/server/product-category-setting'

export const dynamic = 'force-dynamic'

const respond = (result: CategoryResult, status: number) =>
  'refused' in result ? jsonFailure('conflict', 409, { reason: result.refused }) : jsonOk(result, status)

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = addCategorySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return respond(await addCategory(await getDb(), auth.session, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = editCategorySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return respond(await editCategory(await getDb(), auth.session, parsed.data), 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
