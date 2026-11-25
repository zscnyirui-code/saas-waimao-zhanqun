// 数据分级（方案 §4.4）。级别决定数据送往某个模型端点之前要过哪些条件。
// 这里只有纯函数；真正的拦截在 packages/ai-gateway 的路由函数和数据库触发器里各做一遍。

export const DATA_LEVELS = ['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'] as const
export type DataLevel = (typeof DATA_LEVELS)[number]

const RANK: Record<DataLevel, number> = { PUBLIC: 0, INTERNAL: 1, PERSONAL: 2, RESTRICTED: 3 }

export const isDataLevel = (v: unknown): v is DataLevel => typeof v === 'string' && (DATA_LEVELS as readonly string[]).includes(v)

/** 拿不准的按 INTERNAL（§4.4） */
export const DEFAULT_DATA_LEVEL: DataLevel = 'INTERNAL'

/** 多份数据混在一起时，整体按其中最高的级别处理 */
export function maxDataLevel(...levels: DataLevel[]): DataLevel {
  let out: DataLevel = 'PUBLIC'
  for (const l of levels) if (RANK[l] > RANK[out]) out = l
  return out
}

export const compareDataLevel = (a: DataLevel, b: DataLevel): number => RANK[a] - RANK[b]

/** RESTRICTED 不送任何第三方模型（硬规则一） */
export const forbidsThirdPartyModel = (level: DataLevel): boolean => level === 'RESTRICTED'

/** 个人数据入模前必须脱敏，走哪条通道都一样（硬规则二） */
export const requiresRedaction = (level: DataLevel): boolean => level === 'PERSONAL'

/** 非公开数据进入中国境内的端点之前，租户必须有有效的同意书（硬规则三） */
export const requiresCnConsent = (level: DataLevel): boolean => level === 'INTERNAL' || level === 'PERSONAL'
