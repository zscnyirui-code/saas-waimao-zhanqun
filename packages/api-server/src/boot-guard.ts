// SEC-B017-PROD-PROFILE-FAIL-CLOSED：@platform/api-server 启动环境与生产档位失败关闭守卫。
// 对齐 apps/storefront-worker/src/boot-guard.ts（B-017）：
//   - NODE_ENV=production 且未显式设置 APP_PROFILE 时拒绝启动（AppError precondition_failed，含 B-017 与 APP_PROFILE 指引）；
//   - 非生产态（NODE_ENV!=production）未设置 APP_PROFILE 时保持默认 local，单测与开发态零破坏；
//   - 非法 APP_PROFILE 取值一律失败关闭。

import {
  type AdaptersBootEnvironmentSpec,
  type AppProfile,
  assertAdaptersBootEnvironment,
  BOOT_ENVIRONMENT_PROFILES,
  b017ProductionProfileProblem,
  resolveAppProfile,
} from '@platform/adapters'
import { AppError } from '@platform/core'

const VALID_BOOT_PROFILE_SET: ReadonlySet<string> = new Set(BOOT_ENVIRONMENT_PROFILES)

/**
 * 解析并校验 api-server 运行档位：
 * NODE_ENV=production 未设或空白 APP_PROFILE 抛 precondition_failed；非法枚举抛 invalid_input；非生产态缺省返回 local。
 */
export function resolveApiServerProfile(input?: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly nodeEnv?: string | undefined
}): AppProfile {
  const targetEnv = input?.env ?? process.env
  const effectiveEnv = input?.nodeEnv !== undefined ? { ...targetEnv, NODE_ENV: input.nodeEnv } : targetEnv
  return resolveAppProfile(effectiveEnv)
}

/** 对齐 storefront-worker 的 api-server 环境矩阵启动断言（含 staging/production ADAPTER_MODE=live 校验） */
export function assertApiServerBootEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): AdaptersBootEnvironmentSpec {
  return assertAdaptersBootEnvironment(env)
}

/**
 * 对齐 storefront-worker 的 api-server B-017 启动守卫：
 * Node 运行时失败时先记脱敏日志（带 [api-server] 前缀、不回显环境变量值）再 exit(1)，并继续抛出原始 AppError。
 */
export function runApiServerBootGuard(input: {
  readonly nodeEnv?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly runtime?: string | undefined
  readonly exit?: (code: number) => void
  readonly log?: (msg: string) => void
}): AdaptersBootEnvironmentSpec | null {
  const isNode = input.runtime === undefined || input.runtime === 'nodejs'
  const targetEnv = input.env ?? process.env
  try {
    const effectiveNodeEnv = input.nodeEnv !== undefined ? input.nodeEnv : targetEnv.NODE_ENV
    const problem = b017ProductionProfileProblem({ NODE_ENV: effectiveNodeEnv, APP_PROFILE: targetEnv.APP_PROFILE })
    if (problem) {
      throw new AppError('precondition_failed', problem)
    }
    const rawProfile = targetEnv.APP_PROFILE?.trim() ?? ''
    if (rawProfile !== '' && !VALID_BOOT_PROFILE_SET.has(rawProfile)) {
      throw new AppError('precondition_failed', 'B-017: 未知环境标识（APP_PROFILE 不在环境矩阵允许范围内）')
    }
    if (!isNode) {
      return null
    }
    return assertApiServerBootEnvironment({
      ...targetEnv,
      NODE_ENV: effectiveNodeEnv,
    })
  } catch (err) {
    if (isNode) {
      input.log?.(`[api-server] 启动守卫失败：${err instanceof Error ? err.message : '未知错误'}`)
      try {
        input.exit?.(1)
      } catch {
        // 测试桩 exit 抛错时仍继续抛出原始启动守卫异常
      }
    }
    throw err
  }
}
