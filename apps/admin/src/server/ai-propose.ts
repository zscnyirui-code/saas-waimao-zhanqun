// AI 一句话修改的服务端逻辑（FU-C3-PUCK-D-GW 1D、1E、1F）。从 aiProposeAction 搬出来，依赖全部注入以便测试。
// 提议与审查都在服务端；必需区块与事实绑定取自库里的页面（无库时用演示页），不信任前端。
// 有网关：请求键必须是 UUID，调模型之前先登记 workflow_run（重放不调模型、不扣费）；模型路径上的任何错误只给文案，不带端点与供应商。
// 没有网关：只有允许沙盒的档位才退回沙盒提议器，其余档位明确说不可用。
import { type ErrorCode, type ModelGateway, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { coreRegistry } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { classifyAiEditDataLevel } from '@/editor/ai-data-level'
import { reviewAiProposal, validateInstruction } from '@/editor/ai-edit'
import { publicAiErrorMessage } from '@/editor/ai-errors'
import { normalizeInitiatorCountry, resolveAiProposer, sanitizeModelText } from '@/editor/ai-gateway-proposer'
import { type FactBinding, fromPuckData, toPuckData } from '@/editor/puck-data'
import { walkAll } from '@/editor/tree'
import { claimAiEditRun, finishAiEditRun } from './ai-edit-run.ts'
import { loadHomeDraft, type PageSession } from './pages.ts'
import { assertMemberCan } from './permissions.ts'

export type AiProposeResult =
  | {
      ok: true
      sandbox: boolean
      notice?: string
      data: Data
      summary: string
      changed: { id: string; type: string; label: string }[]
      removed: { id: string; label: string }[]
      rootChanged: boolean
    }
  | { ok: false; issues: string[] }

export interface ProposeAiEditDeps {
  db: Db | null
  gateway: ModelGateway | null
  uiLocale: EnabledAdminLocale
  allowSandbox: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const asLocale = (v: unknown): EditorLocale => (v === 'en' ? 'en' : 'zh-CN')

export async function proposeAiEdit(
  deps: ProposeAiEditDeps,
  session: PageSession,
  input: { data: unknown; instruction: unknown; locale: unknown; requestKey: unknown },
): Promise<AiProposeResult> {
  const { db, gateway, uiLocale } = deps
  const ed = MESSAGES[uiLocale].editor
  const locale = asLocale(input.locale)
  const instruction = validateInstruction(input.instruction)
  if (!instruction.ok) return instruction
  try {
    const parsed = fromPuckData(input.data, coreRegistry)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    let baseline = demoHomePage(locale)
    let bindings: FactBinding[] = []
    let refs: { siteId: string | null; pageId: string | null } = { siteId: null, pageId: null }
    if (db) {
      // 模型调用按次扣租户钱包：只有能编辑页面的角色才能发起
      await assertMemberCan(db, session, 'page.edit')
      const r = await loadHomeDraft(db, session, locale)
      if (r.status !== 'no_site') {
        if (r.status !== 'ok' || !r.page) return { ok: false, issues: ['page not found'] }
        baseline = r.page
        bindings = r.factBindings
        refs = { siteId: r.siteId, pageId: r.pageId }
      }
    }
    if (gateway && !db) return { ok: false, issues: ['database not connected'] }
    // 没有网关：不允许沙盒的档位（staging、production）不得退回沙盒
    if (!gateway && !deps.allowSandbox) return { ok: false, issues: [ed.aiErrUnavailable] }

    let proposal: Awaited<ReturnType<ReturnType<typeof resolveAiProposer>['proposer']['propose']>>
    let mode: 'model' | 'sandbox' = 'sandbox'
    let notice: string | undefined
    if (gateway && db) {
      mode = 'model'
      const requestKey = typeof input.requestKey === 'string' && UUID_RE.test(input.requestKey) ? input.requestKey.toLowerCase() : null
      if (requestKey === null) return { ok: false, issues: [ed.aiErrMissingRequestKey] }
      const claim = await claimAiEditRun(db, session, requestKey, { ...refs, locale })
      if (!claim.created) return { ok: false, issues: [ed.aiErrDuplicateRequest] }
      let callId: string | null = null
      const capturing: ModelGateway = {
        async invoke<T = unknown>(req: Parameters<ModelGateway['invoke']>[0]) {
          const res = await gateway.invoke<T>(req)
          callId = res.callId
          return res
        },
      }
      try {
        // 判级放进 try：抛错时运行照常收尾，不会停在 RUNNING
        const dataLevel = classifyAiEditDataLevel({ page: parsed.page, instruction: instruction.instruction })
        const resolved = resolveAiProposer(capturing, uiLocale, {
          idempotencyKey: claim.modelCallKey,
          dataLevel,
          // 国家只取会话，不取请求输入
          initiatorCountry: normalizeInitiatorCountry(session.country),
        })
        proposal = await resolved.proposer.propose({ page: parsed.page, instruction: instruction.instruction, locale })
      } catch (e) {
        const code: ErrorCode = toAppError(e).code
        console.warn(JSON.stringify({ event: 'ai_edit.model_error', code, runId: claim.runId }))
        await finishAiEditRun(db, session, claim.runId, { ok: false, code }).catch(() => undefined)
        return { ok: false, issues: [publicAiErrorMessage(e, uiLocale)] }
      }
      // 模型调用已完成并计费：审查不通过也算运行成功结束
      await finishAiEditRun(db, session, claim.runId, { ok: true, callId: callId ?? '' }).catch(() => undefined)
    } else {
      const resolved = resolveAiProposer(null, uiLocale)
      if (resolved.mode === 'sandbox') notice = resolved.notice
      proposal = await resolved.proposer.propose({ page: parsed.page, instruction: instruction.instruction, locale })
    }

    const reviewed = reviewAiProposal(parsed.page, proposal, coreRegistry, { requiredBlockIds: requiredBlockIdsOf(baseline), factBindings: bindings })
    // 审查报错里可能夹着模型给的路径或键：真实模型的提议只回显清理并截断后的文字
    if (!reviewed.ok) return mode === 'model' ? { ok: false, issues: reviewed.issues.map(sanitizeModelText) } : reviewed
    const changed: { id: string; type: string; label: string }[] = []
    walkAll(reviewed.preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.changedBlockIds.includes(id))
        changed.push({ id, type: b.type, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    const removed: { id: string; label: string }[] = []
    walkAll(parsed.page.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id === 'string' && reviewed.removedBlockIds.includes(id)) removed.push({ id, label: coreRegistry.get(b.type)?.label[locale] ?? b.type })
    })
    return {
      ok: true,
      sandbox: mode === 'sandbox',
      ...(notice !== undefined ? { notice } : {}),
      data: toPuckData(reviewed.preview),
      summary: reviewed.summary,
      changed,
      removed,
      rootChanged: reviewed.rootChanged,
    }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}
