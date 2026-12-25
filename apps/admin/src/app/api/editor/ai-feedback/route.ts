// A7-07：编辑器 AI 结果旁的“不满意”与原因，记到本人名下的 feedback（0140），进入评估数据（H3）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, stableId, ticketError, ticketFailure } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const schema = z
  .strictObject({
    modelCallId: z.uuid().nullable(),
    sandbox: z.boolean(),
    reason: z.enum(['INACCURATE', 'OFF_BRAND', 'POOR_LANGUAGE', 'IRRELEVANT', 'INCOMPLETE', 'OTHER']),
    comment: z.string().trim().max(1000),
    idempotencyKey: z.string().trim().min(1).max(128),
  })
  .refine((v) => v.reason !== 'OTHER' || v.comment !== '')

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!parsed.success) return ticketFailure('invalid_input')
    const { modelCallId, sandbox, reason, comment, idempotencyKey } = parsed.data
    const id = stableId(`a7-ai-feedback-v1:${session.tenantId}:${session.userId}:${idempotencyKey}`)
    // 沙盒提议器不是模型：单独的任务键，不混进模型评估
    const taskKey = sandbox ? 'site.patch.sandbox' : 'site.patch'

    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
      if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', 'No page edit permission')
      if (modelCallId) {
        const call = await tx.query(`SELECT 1 FROM model_call WHERE tenant_id = $1 AND id = $2 AND task_key = 'site.patch'`, [session.tenantId, modelCallId])
        if (call.rows.length === 0) throw new AppError('not_found', 'AI result not found')
      }
      // 同一人对同一次模型调用只记一次（feedback_once_per_call）；重放同一个幂等键也不再记
      await tx.query(
        `INSERT INTO feedback (id, tenant_id, user_id, task_key, model_call_id, reason, comment)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [id, session.tenantId, session.userId, taskKey, sandbox ? null : modelCallId, reason, comment || null],
      )
    })
    return Response.json({ ok: true }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
