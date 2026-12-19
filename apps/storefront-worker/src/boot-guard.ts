// LAUNCH-P0-TESTSERVER-STOREFRONT / B-017：storefront-worker 启动守卫。
// 严格对齐 FU-M-J4-BOOT / FIX-M-J4-BOOT-B：
//   - NODE_ENV=production 且未显式设置 APP_PROFILE 时失败关闭（AppError precondition_failed）；
//   - 环境标识只取 APP_PROFILE（未设或空白按 local；未知取值失败关闭；忽略 APP_ENV）；
//   - staging / production 必须显式设置 ADAPTER_MODE=live，严禁启用沙盒适配器或回退演示数据；
//   - 直接读取仓库唯一真源 infra/environments/environments.json，不存硬编码副本。

import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { assertBootEnvironmentFromConfig, type EnvironmentSpec, productionProfileProblem } from '../../../packages/migration-auditor/src/env-and-release.ts'

const ENVIRONMENTS_CONFIG_PATH = fileURLToPath(new URL('../../../infra/environments/environments.json', import.meta.url))

export function assertStorefrontBootEnvironment(env: Readonly<Record<string, string | undefined>>): EnvironmentSpec {
  const envKey = env.APP_PROFILE?.trim() || 'local'
  return assertBootEnvironmentFromConfig({
    config: ENVIRONMENTS_CONFIG_PATH,
    envKey,
    runtimeEnv: env,
  })
}

export function runStorefrontBootGuard(input: {
  readonly nodeEnv?: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly runtime?: string | undefined
  readonly exit?: (code: number) => void
  readonly log?: (msg: string) => void
}): EnvironmentSpec | null {
  const isNode = input.runtime === undefined || input.runtime === 'nodejs'
  try {
    const effectiveNodeEnv = input.nodeEnv !== undefined ? input.nodeEnv : input.env.NODE_ENV
    const problem = productionProfileProblem({ NODE_ENV: effectiveNodeEnv, APP_PROFILE: input.env.APP_PROFILE })
    if (problem) {
      throw new AppError('precondition_failed', problem)
    }
    if (!isNode) return null
    return assertStorefrontBootEnvironment(input.env)
  } catch (err) {
    if (isNode) {
      input.log?.(`[storefront-worker] 启动守卫失败：${err instanceof Error ? err.message : '未知错误'}`)
      try {
        input.exit?.(1)
      } catch {
        // 测试中 exit 桩抛错时仍向外抛出原始启动守卫异常
      }
    }
    throw err
  }
}
