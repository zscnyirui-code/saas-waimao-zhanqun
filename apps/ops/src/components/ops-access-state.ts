// 运营台通用无权状态解析器（纯净非 Client 模块，严格满足 RSC 服务端边界契约）：
// 覆盖 UI-OP-00 三种无权限态：
//   - 'no_read'       -> Figma O14.1「没有读取权限」
//   - 'queue_locked'  -> Figma O45.LOCK「队列访问受限」
//   - 'access_denied' -> Figma O45.DEN「无访问权限」

export const OPS_UNAUTHORIZED_VARIANTS = ['no_read', 'queue_locked', 'access_denied'] as const

export type OpsUnauthorizedVariant = (typeof OPS_UNAUTHORIZED_VARIANTS)[number]

const VARIANT_SET = new Set<string>(OPS_UNAUTHORIZED_VARIANTS)

export function parseOpsUnauthorizedState(raw?: string | string[] | null): OpsUnauthorizedVariant | null {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (typeof first !== 'string') return null
  const normalized = first.trim().toLowerCase()
  if (VARIANT_SET.has(normalized)) {
    return normalized as OpsUnauthorizedVariant
  }
  return null
}
