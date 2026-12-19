// SEC-B017-PROD-PROFILE-FAIL-CLOSED：apps/ops 统一 B-017 档位解析与失败关闭启动守卫（apps/ops/src/lib/boot-guard.ts）。
// 对齐 apps/storefront-worker/src/boot-guard.ts（B-017）：
//   - NODE_ENV=production（含首尾空白与大小写变体）且未显式设置 APP_PROFILE 时失败关闭（AppError precondition_failed，带 B-017 与 APP_PROFILE 指引）；
//   - 环境标识只取 APP_PROFILE（非生产态未设或空白按 local；未知取值失败关闭且不回显原值；忽略 APP_ENV）；
//   - staging / production 必须显式设置 ADAPTER_MODE=live，严禁启用沙盒适配器；
//   - 直接绑定仓库唯一真源 infra/environments/environments.json，零破坏 FRZ-09 既有锁测。

import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { assertBootEnvironmentFromConfig, type EnvironmentSpec, productionProfileProblem } from '@platform/migration-auditor/env-and-release'

export const OPS_APP_PROFILES = ['local', 'preview', 'staging', 'production'] as const
export type OpsAppProfile = (typeof OPS_APP_PROFILES)[number]

const VALID_OPS_PROFILE_SET: ReadonlySet<string> = new Set(OPS_APP_PROFILES)

const resolveEnvironmentsConfigPath = (): string => fileURLToPath(new URL('../../../../infra/environments/environments.json', import.meta.url))

/**
 * B-017 运营台生产环境档位缺失诊断：
 * 在复用 @platform/migration-auditor 的 productionProfileProblem 口径基础上，对 NODE_ENV 先做 trim + 小写归一，
 * 确保 " Production " / "production\n" 同样无法绕过。
 */
export function opsProductionProfileProblem(env: { readonly NODE_ENV?: string; readonly APP_PROFILE?: string } = process.env): string | null {
  const normalizedNodeEnv = env.NODE_ENV?.trim().toLowerCase()
  const sharedProblem = productionProfileProblem({
    NODE_ENV: normalizedNodeEnv,
    APP_PROFILE: env.APP_PROFILE,
  })
  if (!sharedProblem) {
    return null
  }
  return `B-017: ${sharedProblem}`
}

/**
 * 解析运营台 APP_PROFILE：
 *   - NODE_ENV=production 未设或空白 → 抛 AppError('precondition_failed')（含 B-017 与 APP_PROFILE 指引）；
 *   - NODE_ENV!=production 未设或空白 → 返回 'local'（兼容单测、本机开发与 FRZ-09）；
 *   - 非法/未知枚举值 → 抛 AppError('precondition_failed')（绝不回显原始环境变量内容）。
 */
export function resolveOpsAppProfile(env: Readonly<Record<string, string | undefined>> = process.env): OpsAppProfile {
  const prodProblem = opsProductionProfileProblem(env)
  if (prodProblem) {
    throw new AppError('precondition_failed', prodProblem)
  }
  const raw = env.APP_PROFILE
  if (raw === undefined || raw.trim() === '') {
    return 'local'
  }
  const normalized = raw.trim()
  if (VALID_OPS_PROFILE_SET.has(normalized)) {
    return normalized as OpsAppProfile
  }
  throw new AppError('precondition_failed', 'B-017: 未知环境标识（APP_PROFILE 不在 environments.json 允许矩阵内）')
}

/**
 * 对齐 storefront-worker 的运营台环境矩阵启动断言：
 * 先执行 B-017 生产档位缺失与枚举白名单校验，再读取 infra/environments/environments.json 校验 ADAPTER_MODE=live。
 */
export function assertOpsBootEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): EnvironmentSpec {
  const envKey = resolveOpsAppProfile(env)
  try {
    return assertBootEnvironmentFromConfig({
      config: resolveEnvironmentsConfigPath(),
      envKey,
      runtimeEnv: env,
    })
  } catch (err) {
    if (err instanceof AppError) {
      const message = err.message.startsWith('B-017') ? err.message : `B-017: ${err.message}`
      throw new AppError('precondition_failed', message)
    }
    throw err
  }
}

/**
 * 对齐 storefront-worker 的运营台 B-017 启动守卫：
 *   - 任何运行时（含 Edge）均强制执行生产档位缺失检查与 APP_PROFILE 白名单检查；
 *   - Node 运行时继续执行 environments.json 矩阵与 ADAPTER_MODE=live 检查；
 *   - 失败时在 Node 运行时先输出 `[ops]` 脱敏日志（不回显环境变量值）再调用 exit(1)，并继续向上抛出原始 AppError。
 */
export function runOpsBootGuard(input: {
  readonly nodeEnv?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly runtime?: string | undefined
  readonly exit?: (code: number) => void
  readonly log?: (msg: string) => void
}): EnvironmentSpec | null {
  const isNode = input.runtime === undefined || input.runtime === 'nodejs'
  const targetEnv = input.env ?? process.env
  try {
    const effectiveNodeEnv = input.nodeEnv !== undefined ? input.nodeEnv : targetEnv.NODE_ENV
    const effectiveEnv: Readonly<Record<string, string | undefined>> = {
      ...targetEnv,
      NODE_ENV: effectiveNodeEnv,
    }
    resolveOpsAppProfile(effectiveEnv)
    if (!isNode) {
      return null
    }
    return assertOpsBootEnvironment(effectiveEnv)
  } catch (err) {
    if (isNode) {
      input.log?.(`[ops] 启动守卫失败：${err instanceof Error ? err.message : '未知错误'}`)
      try {
        input.exit?.(1)
      } catch {
        // 测试桩 exit 抛错时仍向外抛出原始启动守卫异常
      }
    }
    throw err
  }
}
