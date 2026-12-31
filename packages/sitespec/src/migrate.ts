// 区块版本迁移（C1-08）：区块改了属性结构，旧页面数据在读出来时自动升到当前版本。
// 迁移函数是纯函数，写在区块定义里；这里只负责按顺序套用。

import type { BlockRegistry } from './block.ts'
import type { BlockDevices } from './block-devices.ts'
import type { BlockMotion } from './block-motion.ts'
import type { BlockPlace } from './block-place.ts'
import type { BlockStyle } from './block-style.ts'
import type { ComponentData, PageData } from './page.ts'

export interface MigrationChange {
  id: string
  type: string
  from: number
  to: number
}

const isBlock = (v: unknown): v is ComponentData =>
  v !== null && typeof v === 'object' && typeof (v as ComponentData).type === 'string' && typeof (v as ComponentData).props === 'object' && (v as ComponentData).props !== null

/**
 * 把页面里每个区块升到注册表里的当前版本，并给没有版本号的区块补上版本号。
 * 返回新数据，不改传入的。不认识的区块类型原样保留（校验器会报错）。
 */
export function migratePageData(input: PageData, registry: BlockRegistry): { data: PageData; changes: MigrationChange[] } {
  const changes: MigrationChange[] = []
  const upgrade = (block: ComponentData): ComponentData => {
    const def = registry.get(block.type)
    if (!def) return block
    const { id, _v, _variant, _style, _devices, _place, _motion, ...rest } = block.props as Record<string, unknown> & {
      id: string
      _v?: number
      _variant?: string
      _style?: BlockStyle
      _devices?: BlockDevices
      _place?: BlockPlace
      _motion?: BlockMotion
    }
    const from = _v ?? 1
    let props: Record<string, unknown> = rest
    if (from < def.version) {
      for (let v = from; v < def.version; v++) {
        const step = def.migrations?.[v]
        if (!step) throw new Error(`block ${def.type}: missing migration from version ${v}`)
        props = step(structuredClone(props))
      }
      changes.push({ id, type: block.type, from, to: def.version })
    }
    // 先升父区块，再进它（升级后的）插槽
    for (const s of def.slots ?? []) {
      const children = props[s]
      if (Array.isArray(children)) props[s] = children.map((c) => (isBlock(c) ? upgrade(c) : c))
    }
    return {
      type: block.type,
      props: {
        ...props,
        id,
        _v: Math.max(from, def.version),
        ...(_variant === undefined ? {} : { _variant }),
        ...(_style === undefined ? {} : { _style }),
        ...(_devices === undefined ? {} : { _devices }),
        ...(_place === undefined ? {} : { _place }),
        ...(_motion === undefined ? {} : { _motion }),
      },
    }
  }
  const data = structuredClone(input)
  data.content = data.content.map(upgrade)
  return { data, changes }
}

/** 新建一个区块实例：用默认属性，带上当前版本号 */
export function instantiateBlock(registry: BlockRegistry, type: string, id: string, overrides: Record<string, unknown> = {}): ComponentData {
  const def = registry.get(type)
  if (!def) throw new Error(`unknown block type: ${type}`)
  return { type, props: { ...structuredClone(def.defaults as Record<string, unknown>), ...overrides, id, _v: def.version } }
}
