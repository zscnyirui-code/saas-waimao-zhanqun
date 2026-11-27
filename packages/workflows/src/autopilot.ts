import type { AutonomousAction, AutopilotDecision, AutopilotGuard } from '@platform/core'
import { ACTION_AUTONOMY, autonomyAllowed } from '@platform/core'
import type { StandingGrantRecord, TenantAutonomyState } from './types.ts'

const GRANT_MAX_DAYS = 90
const GRANT_MAX_MS = GRANT_MAX_DAYS * 86_400_000

type RejectReason = Exclude<AutopilotDecision['reason'], 'ok'>

// 当同一动作存在多份候选授权时，按通过阶段最远者优先决定拒绝原因
const FAILURE_PRIORITY: Record<RejectReason, number> = {
  level_not_allowed: 0,
  paused_by_platform: 0,
  paused_by_tenant: 0,
  no_grant: 0,
  revoked: 1,
  expired: 2,
  out_of_scope: 3,
  limit_reached: 4,
}

const isAutonomousAction = (action: string): action is AutonomousAction => Object.hasOwn(ACTION_AUTONOMY, action)

const scopeEntryMatches = (constraint: unknown, actual: unknown): boolean => {
  if (actual === undefined) return false
  if (Array.isArray(constraint)) {
    if (Array.isArray(actual)) {
      return actual.length > 0 && actual.every((item) => constraint.includes(item))
    }
    return constraint.includes(actual)
  }
  return constraint === actual
}

const matchesScope = (grantScope: Readonly<Record<string, unknown>> | undefined, requestScope: Readonly<Record<string, unknown>> | undefined): boolean => {
  if (!grantScope) return true
  for (const [key, constraint] of Object.entries(grantScope)) {
    if (constraint === undefined) continue
    const actual = requestScope?.[key]
    if (!scopeEntryMatches(constraint, actual)) return false
  }
  return true
}

const isGrantExpired = (grant: StandingGrantRecord, nowMs: number): boolean => {
  if (grant.status === 'EXPIRED') return true
  const signedMs = Date.parse(grant.signedAtIso)
  const expiresMs = Date.parse(grant.expiresAtIso)
  if (!Number.isFinite(nowMs) || !Number.isFinite(signedMs) || !Number.isFinite(expiresMs)) {
    return true
  }
  if (expiresMs <= signedMs) return true
  if (nowMs >= expiresMs) return true
  if (expiresMs - signedMs > GRANT_MAX_MS) return true
  return false
}

const evaluateGrant = (grant: StandingGrantRecord, requestScope: Readonly<Record<string, unknown>> | undefined, nowMs: number): AutopilotDecision['reason'] => {
  if (grant.status === 'REVOKED') return 'revoked'
  if (isGrantExpired(grant, nowMs) || grant.status !== 'ACTIVE') return 'expired'
  if (!matchesScope(grant.scope, requestScope)) return 'out_of_scope'
  if (grant.maxUses !== undefined && grant.usedCount >= grant.maxUses) return 'limit_reached'
  return 'ok'
}

const deny = (reason: RejectReason): AutopilotDecision => ({
  allowed: false,
  grantId: null,
  reason,
})

/**
 * H6 / R-090 常设授权守卫：
 * 依次核验动作自主度等级（须支持且当前处于 L2）、平台与租户暂停开关、
 * 授权状态与 90 天硬上限、作用域范围及使用次数上限。
 */
export function createAutopilotGuard(getState: () => TenantAutonomyState, nowIso: () => string = () => new Date().toISOString()): AutopilotGuard {
  return {
    async check(input) {
      if (!isAutonomousAction(input.action)) {
        return deny('level_not_allowed')
      }

      const state = getState()
      const actionMeta = ACTION_AUTONOMY[input.action]
      const currentLevel = state.customLevels?.[input.action] ?? actionMeta.default

      if (!autonomyAllowed(input.action, 'L2') || currentLevel !== 'L2') {
        return deny('level_not_allowed')
      }

      if (state.platformPaused) {
        return deny('paused_by_platform')
      }

      if (state.pausedAll || state.pausedActions.has(input.action)) {
        return deny('paused_by_tenant')
      }

      const candidates = state.grants.filter((grant) => grant.tenantId === state.tenantId && grant.action === input.action)
      if (candidates.length === 0) {
        return deny('no_grant')
      }

      const nowMs = Date.parse(nowIso())
      let bestFailure: RejectReason | null = null

      for (const grant of candidates) {
        const result = evaluateGrant(grant, input.scope, nowMs)
        if (result === 'ok') {
          return {
            allowed: true,
            grantId: grant.id,
            reason: 'ok',
          }
        }
        if (bestFailure === null || FAILURE_PRIORITY[result] > FAILURE_PRIORITY[bestFailure]) {
          bestFailure = result
        }
      }

      return deny(bestFailure ?? 'no_grant')
    },
  }
}
