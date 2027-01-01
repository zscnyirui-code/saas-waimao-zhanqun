import { z } from 'zod'
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'

export const dynamic = 'force-dynamic'

const editorPublishTargetSchema = z
  .strictObject({
    siteId: z.string().nullable().optional(),
    pageId: z.string().nullable().optional(),
    expectedDraftVersion: z.number().int().nullable().optional(),
  })
  .nullable()

const editorPublishRequestSchema = z
  .strictObject({
    data: z.unknown(),
    locale: z.enum(['en', 'zh-CN']),
    target: editorPublishTargetSchema.optional(),
  })
  .refine((val) => val.data !== undefined && val.data !== null && typeof val.data === 'object', {
    message: 'data must be a page document object',
  })

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 1024 * 1024 })
    if (auth instanceof Response) return auth

    const parsed = editorPublishRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const hasExplicitTarget = Object.hasOwn(auth.body as Record<string, unknown>, 'target')
    const outcome = await executeEditorAtomicPublish(
      parsed.data.data,
      parsed.data.locale,
      hasExplicitTarget ? { hasExplicitTarget: true, target: parsed.data.target } : undefined,
    )

    if (outcome.ok) {
      return jsonOk(outcome, 200)
    }
    if (outcome.code === 'forbidden' || outcome.code === 'legal_reconsent_required') {
      return jsonOk(outcome, 403)
    }
    if (outcome.code === 'conflict') {
      return jsonOk(outcome, 409)
    }
    if (outcome.code === 'validation_failed' || outcome.code === 'no_site') {
      return jsonOk(outcome, 422)
    }
    return jsonOk(outcome, 503)
  } catch (error) {
    return mapRouteError(error)
  }
}
