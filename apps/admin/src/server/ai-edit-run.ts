// AI 一句话修改的请求级幂等（FU-C3-PUCK-D-GW 1D）：用现成的 workflow_run（UNIQUE (tenant_id, idempotency_key)，H2-03）
// 在调模型之前登记；重放时插不进去，调用方据此不调模型、不扣费。trigger_info 与 input 只放编号与来源（H2-04），不放指令与页面正文。
// 全程 db.asTenant（成员身份）。
import { AppError, type ErrorCode } from '@platform/core'
import type { Db } from '@platform/db'
import type { PageSession } from './pages.ts'

export const AI_EDIT_WORKFLOW_KEY = 'W3_SITE_AI_EDIT'
/** 说明性的单次上限（1 美元，micros）；第一批不据此拦截 */
const AI_EDIT_BUDGET_MICROS = 1_000_000

export type AiEditClaim = { created: true; runId: string; modelCallKey: string } | { created: false }

const ctxOf = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })

/** requestKey 必须已校验为 UUID 并转小写 */
export async function claimAiEditRun(
  db: Db,
  session: PageSession,
  requestKey: string,
  refs: { siteId: string | null; pageId: string | null; locale: string },
): Promise<AiEditClaim> {
  const runKey = `site.ai_edit:${session.userId}:${requestKey}`
  const row = await db.asTenant(ctxOf(session), async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, priority_class, trigger_info, input, budget_micros, idempotency_key)
       VALUES ($1::uuid, $2, '1', 'RUNNING', 'INTERACTIVE', $3::jsonb, $4::jsonb, $5::bigint, $6)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
       RETURNING id::text AS id`,
      [
        session.tenantId,
        AI_EDIT_WORKFLOW_KEY,
        JSON.stringify({ source: 'admin.editor.ai_panel', userId: session.userId }),
        JSON.stringify({ siteId: refs.siteId, pageId: refs.pageId, locale: refs.locale }),
        AI_EDIT_BUDGET_MICROS,
        runKey,
      ],
    )
    return r.rows[0]
  })
  if (!row) return { created: false }
  return { created: true, runId: row.id, modelCallKey: `wf:${row.id}:propose` }
}

/** 成功写 SUCCEEDED 与 { callId }，失败只写错误码；cost 取本次运行名下调用记录的原价合计 */
export async function finishAiEditRun(
  db: Db,
  session: PageSession,
  runId: string,
  outcome: { ok: true; callId: string } | { ok: false; code: ErrorCode },
): Promise<void> {
  await db.asTenant(ctxOf(session), async (tx) => {
    const r = await tx.query(
      `UPDATE workflow_run SET status = $3, output = $4::jsonb, error = $5, finished_at = now(),
              cost_micros = (SELECT coalesce(sum(m.cost_micros), 0) FROM model_call m WHERE m.tenant_id = $1::uuid AND m.run_id = $2::uuid)
       WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [
        session.tenantId,
        runId,
        outcome.ok ? 'SUCCEEDED' : 'FAILED',
        outcome.ok ? JSON.stringify({ callId: outcome.callId }) : null,
        outcome.ok ? null : outcome.code,
      ],
    )
    if (r.rowCount === 0) throw new AppError('not_found', 'workflow run not found')
  })
}
