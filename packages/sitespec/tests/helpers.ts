// 验收测试共用的小工具：造编号、按规格里的中文名找区块、造区块与页面、解析 JSON 指针。
// 这里不放任何期望值；期望值都写在各个测试文件里。

import { type BlockDefinition, CORE_BLOCKS } from '../src/index.ts'

/** 合法的第 4 版 UUID（版本位 4，变体位 8） */
export const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** 按规格里的中文名找区块：规格 C1“补充说明”的组件清单是用中文名列的 */
export const byZh = (zh: string): BlockDefinition => {
  const def = CORE_BLOCKS.find((d) => d.label['zh-CN'] === zh)
  if (!def) throw new Error(`规格清单里的组件“${zh}”没有结构定义`)
  return def
}

export interface TestBlock {
  type: string
  props: Record<string, unknown> & { id: string }
}

/** 用默认属性造一个区块实例（带当前版本号），再用 overrides 盖掉其中几项 */
export const makeBlock = (zh: string, id: string, overrides: Record<string, unknown> = {}): TestBlock => {
  const def = byZh(zh)
  return { type: def.type, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), ...overrides, id, _v: def.version } }
}

export interface TestPage {
  root: { props: Record<string, unknown> }
  content: unknown[]
  zones?: Record<string, unknown[]>
}

export const makePage = (content: unknown[], title = 'Test page'): TestPage => ({ root: { props: { title } }, content })

/** 一段只有一句话的富文本 */
export const richText = (...children: unknown[]) => ({ blocks: [{ type: 'p', children }] })

const unescapeToken = (token: string): string => token.replace(/~1/g, '/').replace(/~0/g, '~')

/** 按 RFC 6901 取值；路径不存在时 found 为 false */
export function resolvePointer(doc: unknown, pointer: string): { found: boolean; value: unknown } {
  if (pointer === '') return { found: true, value: doc }
  if (!pointer.startsWith('/')) return { found: false, value: undefined }
  let node: unknown = doc
  for (const raw of pointer.slice(1).split('/')) {
    const token = unescapeToken(raw)
    if (Array.isArray(node)) {
      if (!/^(0|[1-9]\d*)$/.test(token) || Number(token) >= node.length) return { found: false, value: undefined }
      node = node[Number(token)]
    } else if (node !== null && typeof node === 'object' && Object.hasOwn(node, token)) {
      node = (node as Record<string, unknown>)[token]
    } else return { found: false, value: undefined }
  }
  return { found: true, value: node }
}

/** 指针的上一级是否存在：报“缺了某个键”时，键本身不存在，但它所在的对象必须存在 */
export function parentResolves(doc: unknown, pointer: string): boolean {
  if (pointer === '') return true
  return resolvePointer(doc, pointer.slice(0, pointer.lastIndexOf('/'))).found
}

/** 深度冻结：用来确认被测函数没有改传入的数据（改了会抛错） */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}
