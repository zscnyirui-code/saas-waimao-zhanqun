// GET/PUT /api/merchant/ai/routes: per-task model preference and budget of this workspace.
import { z } from 'zod'
import { AI_OVER_CAP_ACTIONS, AI_ROUTING_PREFS, AI_ROUTING_TASK_KEYS } from '@/app/settings/ai/routing-prefs/routing-prefs-model'
import { PrefsRefusedError, readRoutingPrefs, saveRoutingPrefs } from '@/server/ai-routing-prefs-pg'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const UpdateSchema = z.strictObject({
  routes: z
    .array(
      z
        .strictObject({
          taskKey: z.enum(AI_ROUTING_TASK_KEYS),
          preference: z.enum(AI_ROUTING_PREFS).optional(),
          pinnedModelId: z.string().max(200).nullable().optional(),
          // Same ceiling as /api/wallet/budgets
          monthlyCapFen: z
            .string()
            .regex(/^\d{1,10}$/)
            .refine((v) => Number(v) <= 1_000_000_000)
            .optional(),
          overCapAction: z.enum(AI_OVER_CAP_ACTIONS).optional(),
        })
        .refine((item) => item.preference !== 'pinned_model' || Boolean(item.pinnedModelId)),
    )
    .min(1)
    .max(AI_ROUTING_TASK_KEYS.length)
    .refine((items) => new Set(items.map((item) => item.taskKey)).size === items.length),
})

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await readRoutingPrefs(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = UpdateSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveRoutingPrefs(await getDb(), gated.session, parsed.data.routes))
  } catch (error) {
    if (error instanceof PrefsRefusedError) return jsonFailure('precondition_failed', 409, { reason: error.reason })
    return mapRouteError(error)
  }
}
