export type ActionLinkState = 'valid' | 'executed' | 'expired'

const TOKEN_PATTERN = /^[A-Za-z0-9._-]{8,160}$/
const EXPIRED_PREFIXES = ['expired-', 'invalid-', 'used-'] as const

/**
 * 解析签名短链展示状态（A6-08）：
 * - GET 打开页面绝不自动触发执行，合法令牌默认落入 `valid`（待明确确认）；
 * - 畸形、过短或明确标记为过期/失效/已使用的令牌落入 `expired`；
 * - 支持受控 `overrideState`（供组件单测与三态验收视图使用）。
 */
export function resolveActionLinkState(token: string, overrideState?: string): ActionLinkState {
  if (overrideState === 'valid' || overrideState === 'executed' || overrideState === 'expired') {
    return overrideState
  }

  const trimmed = token.trim()
  if (!TOKEN_PATTERN.test(trimmed)) {
    return 'expired'
  }

  const lower = trimmed.toLowerCase()
  if (EXPIRED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return 'expired'
  }

  return 'valid'
}
