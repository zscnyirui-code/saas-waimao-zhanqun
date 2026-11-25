// 数据分级（方案 §4.4）。级别决定数据送往某个模型端点之前要过哪些条件。
// 这里只有纯函数；真正的拦截在 packages/ai-gateway 的路由函数和数据库触发器里各做一遍。

export const DATA_LEVELS = ['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'] as const
export type DataLevel = (typeof DATA_LEVELS)[number]

const RANK: Record<DataLevel, number> = { PUBLIC: 0, INTERNAL: 1, PERSONAL: 2, RESTRICTED: 3 }

export const isDataLevel = (v: unknown): v is DataLevel => typeof v === 'string' && (DATA_LEVELS as readonly string[]).includes(v)

/** 进件定级时人工或模型拿不准的，按 INTERNAL（§4.4、B1-11） */
export const DEFAULT_DATA_LEVEL: DataLevel = 'INTERNAL'

/**
 * 程序里读到的级别不是四个取值之一（数据损坏、大小写不对、多了空格、别的系统的叫法），按最严的 RESTRICTED 处理：失败关闭。
 * 与 DEFAULT_DATA_LEVEL 不是一回事——那条说的是“定级时拿不准”，这里说的是“取值本身坏了”，坏值不能被当成低级别放行。
 * 规格裁定见 docs/spec/rulings.md（R-012）。
 */
const effective = (level: unknown): DataLevel => (isDataLevel(level) ? level : 'RESTRICTED')

/** 多份数据混在一起时，整体按其中最高的级别处理 */
export function maxDataLevel(...levels: DataLevel[]): DataLevel {
  let out: DataLevel = 'PUBLIC'
  for (const l of levels) {
    const e = effective(l)
    if (RANK[e] > RANK[out]) out = e
  }
  return out
}

export const compareDataLevel = (a: DataLevel, b: DataLevel): number => RANK[effective(a)] - RANK[effective(b)]

/** RESTRICTED 不送任何第三方模型（硬规则一） */
export const forbidsThirdPartyModel = (level: DataLevel): boolean => effective(level) === 'RESTRICTED'

/**
 * 个人数据入模前必须脱敏，走哪条通道都一样（硬规则二）。
 * RESTRICTED 本来就不送第三方模型（硬规则一）；万一送进了自有模型，也按不低于个人数据的要求脱敏（纵深防御）。
 */
export const requiresRedaction = (level: DataLevel): boolean => {
  const e = effective(level)
  return e === 'PERSONAL' || e === 'RESTRICTED'
}

/**
 * 非公开数据进入中国境内的端点之前，租户必须有有效的同意书（硬规则三）。
 * “非公开”按字面是 PUBLIC 以外的三级：RESTRICTED 虽已被硬规则一整体拦下，只查这一条的调用方也不能把它当成“不需要同意书”。
 */
export const requiresCnConsent = (level: DataLevel): boolean => effective(level) !== 'PUBLIC'
