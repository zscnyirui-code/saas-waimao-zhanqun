import { type QuickActionNonceStore, type QuickActionTokenKind, type QuickActionVerifyFailureReason, verifyQuickActionToken } from '@/lib/quick-action-token'

export type ActionLinkState = 'valid' | 'executed' | 'expired'

export interface ResolveActionLinkOptions {
  readonly secret?: string
  readonly nowMs?: number
  readonly nodeEnv?: string
  readonly store?: QuickActionNonceStore
}

export interface ActionLinkInspection {
  readonly state: ActionLinkState
  readonly reason?: QuickActionVerifyFailureReason | 'override' | 'legacy_dev_sample' | 'malformed_sample'
  readonly actionKind?: QuickActionTokenKind
  readonly targetSummary?: string
  readonly expiresAtMs?: number
  readonly expiresAtIso?: string
}

const LEGACY_SAMPLE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,160}$/
const EXPIRED_PREFIXES = ['expired-', 'invalid-', 'used-'] as const

function resolveNodeEnv(options?: ResolveActionLinkOptions): string {
  return options?.nodeEnv ?? globalThis.process?.env?.NODE_ENV ?? 'development'
}

function resolveConfiguredHmac(options?: ResolveActionLinkOptions): string {
  if (options?.secret !== undefined) {
    return options.secret.trim()
  }
  return (globalThis.process?.env?.QUICK_ACTION_HMAC_SECRET ?? '').trim()
}

/**
 * 只读解析签名短链展示状态与载荷摘要（A6-08 / UI-WW-01）：
 * - GET 访问绝不消费 nonce；
 * - NODE_ENV=production 时严格忽略 `?state=` 覆盖参数，且未配置密钥时 fail-closed；
 * - 配置签发密钥或携带 `.` 签名段时执行真实 HMAC-SHA256 + timingSafeEqual 校验；
 * - 仅在非生产且未配置密钥的离线开发/锁测场景下，对无 `.` 示例短链提供前缀兜底。
 */
export function inspectActionLinkState(token: string, overrideState?: string, options?: ResolveActionLinkOptions): ActionLinkInspection {
  const isProduction = resolveNodeEnv(options) === 'production'

  if (!isProduction && (overrideState === 'valid' || overrideState === 'executed' || overrideState === 'expired')) {
    return { state: overrideState, reason: 'override' }
  }

  const trimmed = typeof token === 'string' ? token.trim() : ''
  if (!trimmed) {
    return { state: 'expired', reason: 'invalid_signature' }
  }

  const hmacMaterial = resolveConfiguredHmac(options)
  if (isProduction || hmacMaterial.length > 0 || trimmed.includes('.')) {
    const verified = verifyQuickActionToken(trimmed, {
      secret: hmacMaterial,
      nowMs: options?.nowMs,
      store: options?.store,
    })
    if (verified.ok) {
      return {
        state: 'valid',
        actionKind: verified.actionKind,
        targetSummary: verified.targetSummary,
        expiresAtMs: verified.expiresAtMs,
        expiresAtIso: verified.expiresAtIso,
      }
    }
    return {
      state: 'expired',
      reason: verified.reason,
    }
  }

  if (!LEGACY_SAMPLE_TOKEN_PATTERN.test(trimmed)) {
    return { state: 'expired', reason: 'malformed_sample' }
  }

  const lower = trimmed.toLowerCase()
  if (EXPIRED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return { state: 'expired', reason: 'malformed_sample' }
  }

  return { state: 'valid', reason: 'legacy_dev_sample' }
}

export function resolveActionLinkState(token: string, overrideState?: string, options?: ResolveActionLinkOptions): ActionLinkState {
  return inspectActionLinkState(token, overrideState, options).state
}
