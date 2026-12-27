// 组件化嵌套拖拽排版守卫与页面树度量（C3-PUCK-DND-CANVAS）：
// 纯函数、迭代式遍历，确保嵌套 ≤ 4 层、总区块 ≤ 500、必需区块不可删/不可隐藏，并提供分栏比例与大纲同步数据。

import type { BlockRegistry, PageData } from '@platform/sitespec'
import { assertRequiredBlocksKept, fromPuckData } from './puck-data.ts'
import { isBlockLike } from './tree.ts'

export const MAX_NESTING_DEPTH = 4
export const MAX_TOTAL_BLOCKS = 500

export type ColumnsRatio = '1:1' | '1:2' | '2:1' | '1:1:1'

export interface OutlineNode {
  id: string
  type: string
  depth: number
  parentId: string | null
  slotKey: string | null
  hidden: boolean
  required: boolean
  variant?: string
}

export interface PageTreeMetrics {
  totalBlocks: number
  maxDepth: number
  depthByBlockId: Map<string, number>
  outline: OutlineNode[]
}

const RATIO_TEMPLATES: Record<ColumnsRatio, string> = {
  '1:1': 'minmax(0, 1fr) minmax(0, 1fr)',
  '1:2': 'minmax(0, 1fr) minmax(0, 2fr)',
  '2:1': 'minmax(0, 2fr) minmax(0, 1fr)',
  '1:1:1': 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)',
}

/** 分栏比例映射为可收缩 CSS Grid 轨道（minmax(0, ...) 防止窄视口撑破容器） */
export function columnsGridTemplate(ratio: unknown): string {
  if (typeof ratio === 'string' && Object.hasOwn(RATIO_TEMPLATES, ratio)) {
    return RATIO_TEMPLATES[ratio as ColumnsRatio]
  }
  return RATIO_TEMPLATES['1:1']
}

/** 根据分栏比例决定显示哪些插槽；若 third 插槽已有内容则保留展示，避免切比例丢块 */
export function columnsActiveSlots(ratio: unknown, props: Record<string, unknown>): ('first' | 'second' | 'third')[] {
  const thirdItems = Array.isArray(props.third) ? props.third : []
  if (ratio === '1:1:1' || thirdItems.length > 0) return ['first', 'second', 'third']
  return ['first', 'second']
}

/** 当容器区块已处于第 3 层（其子块即为第 4 层上限）及以上时，主动禁止再拖入带插槽的容器区块 */
export function disallowForSlotDepth(containerDepth: number, containerTypes: readonly string[]): string[] {
  if (containerDepth >= MAX_NESTING_DEPTH - 1) return [...containerTypes]
  return []
}

/** 从注册表列出所有带插槽的容器类型（如 Section、Columns、Grid） */
export function containerTypesOf(registry: BlockRegistry): string[] {
  return registry
    .list()
    .filter((def) => (def.slots?.length ?? 0) > 0)
    .map((def) => def.type)
}

interface WalkFrame {
  node: unknown
  depth: number
  parentId: string | null
  slotKey: string | null
}

/** Same blocks at the same depths (their order does not matter to the canvas labels). */
export function sameDepths(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  return a.size === b.size && [...a].every(([id, depth]) => b.get(id) === depth)
}

/** 迭代式（显式栈）度量页面区块树：深度、总数、每个块 id 的层级与按文档顺序排列的大纲节点 */
export function measurePageTree(data: unknown, opts: { requiredBlockIds?: readonly string[] } = {}): PageTreeMetrics {
  const required = new Set(opts.requiredBlockIds ?? [])
  const depthByBlockId = new Map<string, number>()
  const outline: OutlineNode[] = []
  let totalBlocks = 0
  let maxDepth = 0

  if (data === null || typeof data !== 'object') {
    return { totalBlocks, maxDepth, depthByBlockId, outline }
  }
  const content = (data as { content?: unknown }).content
  if (!Array.isArray(content)) {
    return { totalBlocks, maxDepth, depthByBlockId, outline }
  }

  const stack: WalkFrame[] = []
  const seenObjects = new Set<object>()
  for (let i = content.length - 1; i >= 0; i--) {
    stack.push({ node: content[i], depth: 1, parentId: null, slotKey: null })
  }

  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame || !isBlockLike(frame.node)) continue
    if (seenObjects.has(frame.node)) continue
    seenObjects.add(frame.node)

    const { node, depth, parentId, slotKey } = frame
    const id = typeof node.props.id === 'string' ? node.props.id : `${node.type}-${totalBlocks}`
    totalBlocks += 1
    if (depth > maxDepth) maxDepth = depth
    if (!depthByBlockId.has(id)) depthByBlockId.set(id, depth)

    outline.push({
      id,
      type: node.type,
      depth,
      parentId,
      slotKey,
      hidden: node.props.hidden === true,
      required: required.has(id),
      ...(typeof node.props._variant === 'string' ? { variant: node.props._variant } : {}),
    })

    // 逆序压栈以保证出栈遵循文档正序
    const entries = Object.entries(node.props)
    for (let e = entries.length - 1; e >= 0; e--) {
      const entry = entries[e]
      if (!entry) continue
      const [key, val] = entry
      if (!Array.isArray(val)) continue
      for (let i = val.length - 1; i >= 0; i--) {
        if (isBlockLike(val[i])) {
          stack.push({ node: val[i], depth: depth + 1, parentId: id, slotKey: key })
        }
      }
    }
  }

  return { totalBlocks, maxDepth, depthByBlockId, outline }
}

export type CanvasTransitionResult =
  | { ok: true; metrics: PageTreeMetrics }
  | { ok: false; reason: 'max_depth' | 'max_blocks' | 'required_block' | 'invalid'; message: string; metrics: PageTreeMetrics }

/** 校验一次画布拖拽/修改转换：在浏览器端实时拦截超深嵌套、超额区块与误删/隐藏必需区块 */
export function validateCanvasTransition(
  before: PageData,
  after: unknown,
  registry: BlockRegistry,
  opts: { requiredBlockIds?: readonly string[] } = {},
): CanvasTransitionResult {
  const metrics = measurePageTree(after, { requiredBlockIds: opts.requiredBlockIds })
  if (metrics.maxDepth > MAX_NESTING_DEPTH) {
    return {
      ok: false,
      reason: 'max_depth',
      message: `Nesting depth ${metrics.maxDepth} exceeds limit of ${MAX_NESTING_DEPTH}`,
      metrics,
    }
  }
  if (metrics.totalBlocks > MAX_TOTAL_BLOCKS) {
    return {
      ok: false,
      reason: 'max_blocks',
      message: `Total blocks ${metrics.totalBlocks} exceeds limit of ${MAX_TOTAL_BLOCKS}`,
      metrics,
    }
  }

  const requiredIds = opts.requiredBlockIds ?? []
  if (requiredIds.length > 0 && after !== null && typeof after === 'object' && Array.isArray((after as { content?: unknown }).content)) {
    try {
      assertRequiredBlocksKept(before, after as PageData, requiredIds)
    } catch (err) {
      return {
        ok: false,
        reason: 'required_block',
        message: err instanceof Error ? err.message : 'Required block must remain visible',
        metrics,
      }
    }
  }

  const parsed = fromPuckData(after, registry)
  if (!parsed.ok) {
    return {
      ok: false,
      reason: 'invalid',
      message: parsed.issues[0] ?? 'Invalid page structure',
      metrics,
    }
  }

  return { ok: true, metrics }
}
