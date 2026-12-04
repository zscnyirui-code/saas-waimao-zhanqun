// AI 一句话修改经模型网关（C3-PUCK-D 规格 A）：网关是产品里唯一的模型入口，路由、守卫、计量与扣费都在网关里。
// 模型输出一律当不可信数据：这里只做形状校验与清理，ops 仍由 reviewAiProposal 审查后才能进预览。
import { randomUUID } from 'node:crypto'
import { AppError, type ModelGateway } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { type AiEditProposer, type AiProposal, createSandboxProposer } from './ai-edit.ts'

export const SITE_PATCH_TASK_KEY = 'site.patch'
export const MAX_AI_OPS = 50
export const MAX_AI_SUMMARY = 300

export const AI_PROPOSAL_OUTPUT_SCHEMA: Record<string, unknown> = Object.freeze({
  type: 'object',
  required: ['ops', 'summary'],
  additionalProperties: false,
  properties: {
    ops: { type: 'array', maxItems: MAX_AI_OPS, items: { type: 'object' } },
    summary: { type: 'string', maxLength: MAX_AI_SUMMARY },
  },
})

const invalidOutput = (): never => {
  throw new AppError('external_unavailable', 'AI 提议格式不正确，请稍后再试')
}

// 清理模型输出：C0/C1 控制字符、DEL、双向文字控制符（防止显示顺序被颠倒）、零宽字符与 BOM、行/段分隔符
// biome-ignore lint/suspicious/noControlCharactersInRegex: 清理模型输出里的控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

/** 给商户看的模型来源文字：去控制与不可见字符、去首尾空白、截到 MAX_AI_SUMMARY 个字符 */
export function sanitizeModelText(text: string): string {
  return String(text).replace(CONTROL_CHARS, '').trim().slice(0, MAX_AI_SUMMARY).trim()
}

function parseOutput(output: unknown): AiProposal {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return invalidOutput()
  const o = output as Record<string, unknown>
  const ops = o.ops
  const summaryRaw = o.summary
  if (!Array.isArray(ops) || ops.length > MAX_AI_OPS || typeof summaryRaw !== 'string') return invalidOutput()
  const summary = sanitizeModelText(summaryRaw)
  if (summary === '') return invalidOutput()
  return { ops, summary }
}

/** 发起者国家（GW-2G 第二批）：去首尾空白、转大写后恰为两个 ASCII 字母才采用，否则 null；不查国家名单 */
export function normalizeInitiatorCountry(v: unknown): string | null {
  if (typeof v !== 'string') return null
  // 先在原文上校验 ASCII 字母再转大写：ß、ı、ſ 等转大写后会变成 ASCII，不能放行
  const c = v.trim()
  return /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : null
}

/** 经网关产生提议：指令与页面作为数据变量分开传，不拼进提示词文字；每次调用一个新幂等键 */
export function createGatewayProposer(
  gateway: ModelGateway,
  opts: { newIdempotencyKey?: () => string; dataLevel?: 'INTERNAL' | 'PERSONAL'; initiatorCountry?: string | null } = {},
): AiEditProposer {
  const newKey = opts.newIdempotencyKey ?? (() => randomUUID())
  const dataLevel = opts.dataLevel ?? 'INTERNAL'
  const country = normalizeInitiatorCountry(opts.initiatorCountry)
  return {
    async propose({ page, instruction, locale }) {
      const res = await gateway.invoke({
        taskKey: SITE_PATCH_TASK_KEY,
        dataLevel,
        modality: 'TEXT',
        variables: { locale, instruction, page: JSON.stringify(page) },
        outputSchema: AI_PROPOSAL_OUTPUT_SCHEMA,
        initiator: { kind: 'MEMBER', country },
        idempotencyKey: newKey(),
        maxOutputTokens: 4000,
      })
      return parseOutput(res?.output)
    },
  }
}

export type ResolvedAiProposer = { mode: 'model'; proposer: AiEditProposer } | { mode: 'sandbox'; proposer: AiEditProposer; notice: string }

/**
 * 有网关走网关；没有（凭据未配）退回沙盒提议器并给出明确提示。
 * model 第三个参数：登记出来的模型调用键（固定，重放不会再发一次）与本次数据级别；不传则与以前一样（每次新 UUID、INTERNAL）。
 */
export function resolveAiProposer(
  gateway: ModelGateway | null,
  uiLocale?: EnabledAdminLocale,
  model?: { idempotencyKey: string; dataLevel: 'INTERNAL' | 'PERSONAL'; initiatorCountry?: string | null },
): ResolvedAiProposer {
  if (gateway) {
    return {
      mode: 'model',
      proposer: createGatewayProposer(
        gateway,
        model ? { newIdempotencyKey: () => model.idempotencyKey, dataLevel: model.dataLevel, initiatorCountry: model.initiatorCountry ?? null } : {},
      ),
    }
  }
  return { mode: 'sandbox', proposer: createSandboxProposer(), notice: MESSAGES[uiLocale ?? 'zh-CN'].editor.aiSandboxNotice }
}
