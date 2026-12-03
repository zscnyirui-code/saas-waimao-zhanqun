// AI 一句话修改（C3-14，C3-PUCK-C 规格 B）：模型只给 JSON Patch 提案，由程序审查后才能进入预览。
// 本文件的提议器是沙盒实现（确定性规则），不是真实模型集成。
import { toAppError } from '@platform/core'
import { applyGuardedPatch, applyPatch, type BlockRegistry, coreRegistry, type PageData, type PatchOp, patchSchema } from '@platform/sitespec'
import { assertFactBindingsUnchanged, assertRequiredBlocksKept, type FactBinding, fromPuckData } from './puck-data.ts'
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
export type ReviewResult = { ok: true; preview: PageData; summary: string; changedBlockIds: string[] } | { ok: false; issues: string[] }

export const MAX_INSTRUCTION_LENGTH = 500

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
  return p === '' ? [] : p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

const isHiddenPath = (tokens: string[]): boolean => tokens.length >= 3 && tokens[0] === 'content' && tokens[tokens.length - 1] === 'hidden' && tokens[tokens.length - 2] === 'props'

/** 路径审查：只许 /content 与 /root/props；任何区块 props 下 `_` 开头的键、id、整个 props 都不许直接指向 */
function pathIssue(path: string, index: number): string | null {
  const tokens = pointerTokens(path)
  const head = tokens[0]
  if (head !== 'content' && !(head === 'root' && tokens[1] === 'props')) return `op ${index}: path ${path || '(whole document)'} is outside /content and /root/props`
  for (const t of tokens) if (FORBIDDEN_KEYS.has(t)) return `op ${index}: forbidden key ${t}`
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'props') continue
    const key = tokens[i + 1]
    if (key === undefined) {
      if (head === 'content') return `op ${index}: a block's props cannot be replaced as a whole`
      continue
    }
    if (key === 'id' || key.startsWith('_')) return `op ${index}: ${key} is not editable by AI`
  }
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
    Object.entries(b.props).map(([k, v]) => [k, Array.isArray(v) && v.length > 0 && v.every(isBlockLike) ? { $children: v.map((c) => (c as AnyBlock).props.id) } : v]),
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
    if (!parsed.success) return { ok: false, issues: ['ops is not a valid JSON Patch', ...parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`)] }
    const issues: string[] = []
    parsed.data.forEach((op, i) => {
      for (const p of opPaths(op)) {
        const issue = pathIssue(p, i)
        if (issue) issues.push(issue)
      }
    })
    if (issues.length > 0) return { ok: false, issues }

    // 顺序模拟：hidden 的操作只进模拟（带 hidden 的工作副本），其余操作进受保护补丁（在去掉 hidden 的页面上）
    let work: PageData = structuredClone(page)
    const guardOps: PatchOp[] = []
    for (const op of parsed.data) {
      work = applyPatch(work, [op])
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
    const lockedHiddenChanged = (opts.lockedBlockIds ?? []).filter((id) => beforeById.has(id) && !deepEqual(beforeById.get(id)?.props.hidden, afterById.get(id)?.props.hidden))
    if (lockedHiddenChanged.length > 0) return { ok: false, issues: [`locked blocks cannot be hidden or shown: ${lockedHiddenChanged.join(', ')}`] }
    // _v、_variant 只许原样保留（整块替换的写法也拦下）
    for (const [id, was] of beforeById) {
      const now = afterById.get(id)
      if (now && (!deepEqual(was.props._v, now.props._v) || !deepEqual(was.props._variant, now.props._variant))) return { ok: false, issues: [`block ${id}: _v and _variant are not editable by AI`] }
    }

    assertRequiredBlocksKept(page, preview, opts.requiredBlockIds)
    assertFactBindingsUnchanged(page, preview, opts.factBindings)

    const changedBlockIds: string[] = []
    walkAll(preview.content as unknown[], (b) => {
      const id = b.props.id
      if (typeof id !== 'string') return
      const was = beforeById.get(id)
      if (!was || !deepEqual(blockSignature(was), blockSignature(b))) changedBlockIds.push(id)
    })
    return { ok: true, preview: structuredClone(preview), summary, changedBlockIds }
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
          summary: zh ? `把第一个首屏区块的标题改成“${value}”（${SANDBOX_TAG[locale]}）` : `Change the first hero block's headline to "${value}" (${SANDBOX_TAG.en})`,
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
      return none(zh ? '沙盒提议器不认识这条指令（目前只支持“把标题改成 X”和“隐藏 <区块名>”）' : 'The sandbox proposer does not understand this instruction (only "change the headline to X" and "hide <block name>" are supported)')
    },
  }
}
