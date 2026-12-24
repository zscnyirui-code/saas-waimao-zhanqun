// D4-07：保存商户核对过的联系人。
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { saveCardContact } from '@/server/card-ocr-save'
import { getDb } from '@/server/db'

export async function POST(request: Request): Promise<Response> {
  try {
    const gate = await requireJsonMutationSession(request)
    if (gate instanceof Response) return gate
    const result = await saveCardContact(await getDb(), gate.session, gate.body as Record<string, unknown>)
    if (result.status === 'forbidden') return jsonFailure('forbidden')
    if (result.status === 'ocr_unverified') return jsonFailure('conflict', 409, { reason: 'ocr_unverified' })
    if (result.status === 'invalid') return jsonFailure('invalid_input', 400, { field: result.field })
    return jsonOk(result, result.status === 'created' ? 201 : 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
