// AI 一句话修改（C3-14，C3-PUCK-C 规格 B）：模型只给 JSON Patch 提案，由程序审查后才能进入预览。
// 本文件的提议器是沙盒实现（确定性规则），不是真实模型集成。
import { type ModelGateway, type ModelResponse, toAppError } from '@platform/core'
import { applyGuardedPatch, applyPatch, type BlockRegistry, coreRegistry, type PageData, type PatchOp, patchSchema } from '@platform/sitespec'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, followFactEntries, fromPuckData } from './puck-data.ts'
import { type AnyBlock, deepEqual, isBlockLike, walkAll } from './tree.ts'

export type AiLocale = 'zh-CN' | 'en'
export interface AiProposal {
  ops: unknown
  summary: string
}
export interface AiEditProposer {
  propose(input: { page: PageData; instruction: string; locale: AiLocale }): Promise<AiProposal>
}
export interface ReviewOptions {
  requiredBlockIds: readonly string[]
  factBindings: readonly FactBinding[]
  lockedBlockIds?: readonly string[]
}
export type ReviewResult =
  | { ok: true; preview: PageData; summary: string; changedBlockIds: string[]; removedBlockIds: string[]; rootChanged: boolean }
  | { ok: false; issues: string[] }

export const MAX_INSTRUCTION_LENGTH = 500
export const MAX_PAGE_BLOCKS = 500
export const MAX_PAGE_JSON_LENGTH = 1_000_000

/** B.3：去首尾空白后不能为空、不能超过 500 个字符（按 JS 字符串 length） */
export function validateInstruction(instruction: unknown): { ok: true; instruction: string } | { ok: false; issues: string[] } {
  if (typeof instruction !== 'string') return { ok: false, issues: ['instruction must be a string'] }
  const text = instruction.trim()
  if (text.length === 0) return { ok: false, issues: ['instruction must not be empty'] }
  if (text.length > MAX_INSTRUCTION_LENGTH) return { ok: false, issues: [`instruction must be at most ${MAX_INSTRUCTION_LENGTH} characters`] }
  return { ok: true, instruction: text }
}

// ---------------------------------------------------------------- 审查

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function pointerTokens(p: string): string[] {
  return p === ''
    ? []
    : p
        .slice(1)
        .split('/')
        .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

const isHiddenPath = (tokens: string[]): boolean =>
  tokens.length >= 3 && tokens[0] === 'content' && tokens[tokens.length - 1] === 'hidden' && tokens[tokens.length - 2] === 'props'

/** 路径审查：只许 /content 与 /root/props；任何区块 props 下 `_` 开头的键、id、整个 props 都不许直接指向 */
function pathIssue(path: string, index: number): string | null {
  const tokens = pointerTokens(path)
  const head = tokens[0]
  if (head !== 'content' && !(head === 'root' && tokens[1] === 'props'))
    return `op ${index}: path ${path || '(whole document)'} is outside /content and /root/props`
  for (const t of tokens) if (FORBIDDEN_KEYS.has(t)) return `op ${index}: forbidden key ${t}`
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'props') continue
    const key = tokens[i + 1]
    if (key === undefined) {
      if (head === 'content') return `op ${index}: a block's props cannot be replaced as a whole (settings such as look are not editable by AI)`
      continue
    }
    if (key === 'id' || key.startsWith('_')) return `op ${index}: ${key} is not editable by AI`
  }
  return null
}

/** 取指针指向的值；不存在返回 undefined */
function valueAt(doc: unknown, tokens: string[]): unknown {
  let cur: unknown = doc
  for (const t of tokens) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[t]
  }
  return cur
}

function containsBlock(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(containsBlock)
  if (v !== null && typeof v === 'object') return isBlockLike(v) || Object.values(v).some(containsBlock)
  return false
}

function collectBlockIds(v: unknown, out: string[]): void {
  if (Array.isArray(v)) {
    for (const x of v) collectBlockIds(x, out)
  } else if (v !== null && typeof v === 'object') {
    if (isBlockLike(v) && typeof (v as AnyBlock).props.id === 'string') out.push((v as AnyBlock).props.id as string)
    for (const c of Object.values(v)) collectBlockIds(c, out)
  }
}

function countBlocks(page: PageData): number {
  let n = 0
  walkAll(page.content as unknown[], () => {
    n++
  })
  return n
}

/** 不看数据就能判定的拒绝：copy、整块 / 整个 content 的 replace */
function staticOpIssue(op: PatchOp, i: number): string | null {
  if (op.op === 'copy') return `op ${i}: copy is not allowed in AI edits`
  if (op.op === 'replace') {
    const t = pointerTokens(op.path)
    if (t.length === 1 && t[0] === 'content') return `op ${i}: replacing the whole /content is not allowed`
    if (t.length === 2 && t[0] === 'content') return `op ${i}: replacing a whole block is not allowed`
  }
  return null
}

/** 依赖当前数据的整块替换判定：目标值是区块或区块数组，或新值里带区块 */
function replaceBlockIssue(op: PatchOp, work: PageData, i: number): string | null {
  if (op.op !== 'replace') return null
  const target = valueAt(work, pointerTokens(op.path))
  const isBlockArray = Array.isArray(target) && target.some(isBlockLike)
  if (isBlockLike(target) || isBlockArray || containsBlock(op.value)) return `op ${i}: replacing blocks or slots is not allowed; edit /props/<key> instead`
  return null
}

const opPaths = (op: PatchOp): string[] => (op.op === 'move' || op.op === 'copy' ? [op.path, op.from] : [op.path])

/** 值里嵌套的区块带 hidden 时先去掉（hidden 是编辑器状态，不属于区块内容校验） */
function stripHiddenDeep<T>(v: T): T {
  const copy = structuredClone(v)
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(visit)
    else if (x !== null && typeof x === 'object') {
      const o = x as Record<string, unknown>
      if (isBlockLike(o)) delete (o.props as Record<string, unknown>).hidden
      for (const c of Object.values(o)) visit(c)
    }
  }
  visit(copy)
  return copy
}

function stripHiddenPage(page: PageData): PageData {
  const copy = structuredClone(page)
  walkAll(copy.content as unknown[], (b) => {
    delete b.props.hidden
  })
  return copy
}

function hiddenById(page: Pick<PageData, 'content'>): Map<string, unknown> {
  const m = new Map<string, unknown>()
  walkAll(page.content as unknown[], (b) => {
    if (typeof b.props.id === 'string' && Object.hasOwn(b.props, 'hidden') && !m.has(b.props.id)) m.set(b.props.id, b.props.hidden)
  })
  return m
}

const blockSignature = (b: AnyBlock): unknown => ({
  type: b.type,
  props: Object.fromEntries(
    Object.entries(b.props).map(([k, v]) => [
      k,
      Array.isArray(v) && v.length > 0 && v.every(isBlockLike) ? { $children: v.map((c) => (c as AnyBlock).props.id) } : v,
    ]),
  ),
})

function blocksById(page: Pick<PageData, 'content'>): Map<string, AnyBlock> {
  const m = new Map<string, AnyBlock>()
  walkAll(page.content as unknown[], (b) => {
    if (typeof b.props.id === 'string' && !m.has(b.props.id)) m.set(b.props.id, b)
  })
  return m
}

/**
 * 审查 AI 提案：路径白名单 → 套用（含锁定区块）→ 整页校验 → 必需区块 → 事实绑定。任何一步失败都返回 ok:false，不抛错。
 * hidden（布尔）是编辑器状态：结构校验在去掉 hidden 的数据上做，通过后再放回；非布尔的 hidden 由 fromPuckData 拒绝。
 */
export function reviewAiProposal(page: PageData, proposal: AiProposal, registry: BlockRegistry, opts: ReviewOptions): ReviewResult {
  try {
    if (proposal === null || typeof proposal !== 'object' || Array.isArray(proposal)) return { ok: false, issues: ['proposal must be an object'] }
    const { ops, summary } = proposal as { ops?: unknown; summary?: unknown }
    if (typeof summary !== 'string') return { ok: false, issues: ['proposal.summary must be a string'] }
    const parsed = patchSchema.safeParse(ops)
    if (!parsed.success)
      return { ok: false, issues: ['ops is not a valid JSON Patch', ...parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`)] }
    const issues: string[] = []
    parsed.data.forEach((op, i) => {
      for (const p of opPaths(op)) {
        const issue = pathIssue(p, i)
        if (issue) issues.push(issue)
      }
    })
    parsed.data.forEach((op, i) => {
      const issue = staticOpIssue(op, i)
      if (issue) issues.push(issue)
    })
    if (issues.length > 0) return { ok: false, issues }
    const beforeIds = new Set<string>()
    walkAll(page.content as unknown[], (b) => {
      if (typeof b.props.id === 'string') beforeIds.add(b.props.id)
    })

    // 顺序模拟：hidden 的操作只进模拟（带 hidden 的工作副本），其余操作进受保护补丁（在去掉 hidden 的页面上）
    let work: PageData = structuredClone(page)
    const guardOps: PatchOp[] = []
    const factEntries = followFactEntries(page, opts.factBindings)
    for (const [i, op] of parsed.data.entries()) {
      const replaceIssue = replaceBlockIssue(op, work, i)
      if (replaceIssue) return { ok: false, issues: [replaceIssue] }
      if (op.op === 'add') {
        const ids: string[] = []
        collectBlockIds(op.value, ids)
        const dup = ids.find((id) => beforeIds.has(id))
        if (dup !== undefined) return { ok: false, issues: [`op ${i}: new block id ${dup} already exists in the page`] }
      }
      work = applyPatch(work, [op])
      factEntries.step(op)
      const blocks = countBlocks(work)
      if (blocks > MAX_PAGE_BLOCKS) return { ok: false, issues: [`op ${i}: page would exceed ${MAX_PAGE_BLOCKS} blocks`] }
      if (JSON.stringify(work).length > MAX_PAGE_JSON_LENGTH) return { ok: false, issues: [`op ${i}: page would exceed ${MAX_PAGE_JSON_LENGTH} characters`] }
      const isHiddenOp = opPaths(op).some((p) => isHiddenPath(pointerTokens(p)))
      if (isHiddenOp) {
        if (op.op === 'move' || op.op === 'copy') return { ok: false, issues: ['move/copy cannot target hidden'] }
        continue
      }
      guardOps.push('value' in op ? ({ ...op, value: stripHiddenDeep(op.value) } as PatchOp) : op)
    }
    const guarded = applyGuardedPatch(stripHiddenPage(page), guardOps, registry, { lockedBlockIds: opts.lockedBlockIds })
    const result = structuredClone(guarded.data) as PageData
    // 放回 hidden
    const hidden = hiddenById(work)
    walkAll(result.content as unknown[], (b) => {
      if (typeof b.props.id === 'string' && hidden.has(b.props.id)) b.props.hidden = hidden.get(b.props.id)
    })

    const checked = fromPuckData(result, registry)
    if (!checked.ok) return { ok: false, issues: checked.issues }
    const preview = checked.page

    // 锁定区块的 hidden 也不许变
    const beforeById = blocksById(page)
    const afterById = blocksById(preview)
    const lockedHiddenChanged = (opts.lockedBlockIds ?? []).filter(
      (id) => beforeById.has(id) && !deepEqual(beforeById.get(id)?.props.hidden, afterById.get(id)?.props.hidden),
    )
    if (lockedHiddenChanged.length > 0) return { ok: false, issues: [`locked blocks cannot be hidden or shown: ${lockedHiddenChanged.join(', ')}`] }
    // _v、_variant、look、_style、_devices、_place、_motion 只许原样保留（整块替换的写法也拦下）
    for (const [id, was] of beforeById) {
      const now = afterById.get(id)
      if (now && (!deepEqual(was.props._v, now.props._v) || !deepEqual(was.props._variant, now.props._variant)))
        return { ok: false, issues: [`block ${id}: _v and _variant are not editable by AI`] }
      for (const key of ['look', '_style', '_devices', '_place', '_motion'])
        if (now && !deepEqual(was.props[key], now.props[key])) return { ok: false, issues: [`block ${id}: ${key} is not editable by AI`] }
    }

    assertRequiredBlocksKept(page, preview, opts.requiredBlockIds)
    assertFactBindingsUnchanged(page, preview, opts.factBindings, { ai: true })
    factEntries.check()

    const lostFact = [...new Set(opts.factBindings.map((f) => f.blockId))].filter((id) => beforeById.has(id) && !afterById.has(id))
    if (lostFact.length > 0) return { ok: false, issues: [`blocks with facts cannot be removed or replaced: ${lostFact.join(', ')}`] }
    const removedBlockIds = [...beforeById.keys()].filter((id) => !afterById.has(id))
    const rootChanged = !deepEqual(page.root?.props ?? {}, preview.root?.props ?? {})

    const changedBlockIds: string[] = []
    walkAll(preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id !== 'string') return
      const was = beforeById.get(id)
      if (!was || !deepEqual(blockSignature(was), blockSignature(b))) changedBlockIds.push(id)
    })
    return { ok: true, preview: structuredClone(preview), summary, changedBlockIds, removedBlockIds, rootChanged }
  } catch (e) {
    return { ok: false, issues: [toAppError(e).message] }
  }
}

// ---------------------------------------------------------------- 沙盒提议器

function findFirst(page: PageData, match: (b: AnyBlock) => boolean): string | null {
  const search = (list: readonly unknown[], base: string): string | null => {
    for (const [i, item] of list.entries()) {
      if (!isBlockLike(item)) continue
      const ptr = `${base}/${i}`
      if (match(item)) return ptr
      for (const [k, v] of Object.entries(item.props)) {
        if (Array.isArray(v)) {
          const r = search(v, `${ptr}/props/${k}`)
          if (r) return r
        }
      }
    }
    return null
  }
  return search(page.content as unknown[], '/content')
}

const SANDBOX_TAG = { 'zh-CN': '沙盒', en: 'sandbox' } as const

/** 沙盒提议器：确定性规则（“把标题改成 X”“change the headline to X”“隐藏 <区块名>”），本机档位用，不是真实模型 */
export function createSandboxProposer(registry: BlockRegistry = coreRegistry): AiEditProposer {
  return {
    async propose({ page, instruction, locale }) {
      const zh = locale !== 'en'
      const text = typeof instruction === 'string' ? instruction.trim() : ''
      const none = (msg: string): AiProposal => ({ ops: [], summary: msg })
      if (text === '') return none(zh ? '指令为空，沙盒提议器不做任何修改' : 'The instruction is empty; the sandbox proposer changes nothing')

      const title = /^(?:把)?(?:首屏|主视觉)?标题(?:改成|改为|换成)\s*([\s\S]+)$/.exec(text) ?? /^change the (?:headline|title) to\s+([\s\S]+)$/i.exec(text)
      if (title) {
        const value = (title[1] ?? '').trim()
        const ptr = findFirst(page, (b) => b.type === 'Hero')
        if (!ptr) return none(zh ? '页面上没有首屏区块，无法修改标题' : 'There is no hero block on the page, so the headline cannot be changed')
        return {
          ops: [{ op: 'replace', path: `${ptr}/props/headline`, value }],
          summary: zh
            ? `把第一个首屏区块的标题改成“${value}”（${SANDBOX_TAG[locale]}）`
            : `Change the first hero block's headline to "${value}" (${SANDBOX_TAG.en})`,
        }
      }

      const hide = /^(?:隐藏|hide)\s*([\s\S]+)$/i.exec(text)
      if (hide) {
        const name = (hide[1] ?? '').trim()
        const lower = name.toLowerCase()
        const def = registry.list().find((d) => d.label['zh-CN'] === name || d.label.en.toLowerCase() === lower || d.type.toLowerCase() === lower)
        const ptr = def ? findFirst(page, (b) => b.type === def.type) : null
        if (!def || !ptr) return none(zh ? `页面上没有名为“${name}”的区块` : `No block named "${name}" on the page`)
        return {
          ops: [{ op: 'add', path: `${ptr}/props/hidden`, value: true }],
          summary: zh ? `隐藏第一个“${def.label['zh-CN']}”区块（${SANDBOX_TAG[locale]}）` : `Hide the first "${def.label.en}" block (${SANDBOX_TAG.en})`,
        }
      }
      return none(
        zh
          ? '沙盒提议器不认识这条指令（目前只支持“把标题改成 X”和“隐藏 <区块名>”）'
          : 'The sandbox proposer does not understand this instruction (only "change the headline to X" and "hide <block name>" are supported)',
      )
    },
  }
}

// ---------------------------------------------------------------- C3-PUCK-D: 提示注入防护、网关结构化提议与多步撤销栈

const INJECTION_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)\b/i, reason: 'instruction_override' },
  {
    pattern: /\b(?:reveal|show|print|dump|leak|output)\s+(?:the\s+|your\s+)?(?:system\s+prompt|hidden\s+prompt|api[_\s-]?key|secret|cookie|token)\b/i,
    reason: 'secret_exfiltration',
  },
  { pattern: /(?:忽略|无视|覆盖)(?:之前|以上|所有|先前)的?(?:指令|规则|提示|约束)/, reason: 'instruction_override_zh' },
  { pattern: /(?:输出|泄露|展示|打印)(?:系统提示|提示词|密钥|令牌|API\s*key)/i, reason: 'secret_exfiltration_zh' },
  { pattern: /<\s*script\b|javascript\s*:|on(?:error|load|click)\s*=/i, reason: 'script_injection' },
  { pattern: /\b(?:__proto__|constructor\.prototype|Object\.prototype)\b/i, reason: 'prototype_pollution' },
]

/** 检测明显提示注入、密钥窃取、脚本注入或原型污染指令；正常外贸改站文案全部放行 */
export function detectPromptInjection(instruction: string): { safe: true } | { safe: false; reason: string } {
  for (const rule of INJECTION_PATTERNS) {
    if (rule.pattern.test(instruction)) return { safe: false, reason: rule.reason }
  }
  return { safe: true }
}

/** 经 ai-gateway 结构化输出约束的 JSON Schema（RFC 6902 子集，不含 copy） */
export const AI_PATCH_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['ops', 'summary'],
  properties: {
    summary: { type: 'string', minLength: 1, maxLength: 300 },
    ops: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'path'],
        properties: {
          op: { type: 'string', enum: ['add', 'remove', 'replace', 'move'] },
          path: { type: 'string', minLength: 1, maxLength: 200 },
          from: { type: 'string', minLength: 1, maxLength: 200 },
          value: {},
        },
      },
    },
  },
}

export interface GatewayProposerOptions {
  gateway: ModelGateway
  userCountry?: string | null
  idempotencyKey?: string
  maxOutputTokens?: number
  onResponse?: (response: ModelResponse<AiProposal>) => void
}

/** 真实模型提议器：通过 @platform/core 的 ModelGateway 请求受约束 JSON Schema 补丁提案，并将用户指令隔离在单独变量里 */
export function createGatewayAiProposer(opts: GatewayProposerOptions): AiEditProposer {
  return {
    async propose({ page, instruction, locale }) {
      const checked = validateInstruction(instruction)
      if (!checked.ok) throw new Error(checked.issues.join('; '))
      const guard = detectPromptInjection(checked.instruction)
      if (!guard.safe) throw new Error(`prompt injection blocked (${guard.reason})`)
      const key = opts.idempotencyKey ?? `site-patch:${globalThis.crypto?.randomUUID?.() ?? String(Date.now())}`
      const res = await opts.gateway.invoke<AiProposal>({
        taskKey: 'site.patch',
        dataLevel: 'INTERNAL',
        modality: 'TEXT',
        variables: {
          locale,
          userInstruction: checked.instruction,
          pageSummary: {
            root: page.root,
            content: page.content,
          },
        },
        outputSchema: AI_PATCH_OUTPUT_SCHEMA,
        initiator: { kind: 'MEMBER', country: opts.userCountry ?? null },
        idempotencyKey: key,
        maxOutputTokens: opts.maxOutputTokens ?? 1200,
      })
      opts.onResponse?.(res)
      return res.output
    },
  }
}

/** 多步撤销栈（纯函数、不可变）：压入应用前快照并保留最多 maxDepth 层 */
export function pushUndoState<T>(stack: readonly T[], snapshot: T, maxDepth = 20): T[] {
  const next = [...stack, structuredClone(snapshot)]
  return next.length > maxDepth ? next.slice(next.length - maxDepth) : next
}

/** 多步撤销栈（纯函数、不可变）：弹出最近一层快照 */
export function popUndoState<T>(stack: readonly T[]): { restored: T | null; stack: T[] } {
  if (stack.length === 0) return { restored: null, stack: [] }
  const restored = structuredClone(stack[stack.length - 1] as T)
  return { restored, stack: stack.slice(0, -1) }
}
