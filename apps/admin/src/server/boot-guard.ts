// FU-M-J4-BOOT：启动守卫。档位只认 APP_PROFILE（未设或空串按 local），staging / production 必须 ADAPTER_MODE=live，否则失败关闭。
// 环境定义直接取仓库的 infra/environments/environments.json，不另存副本，避免两处口径漂移。
import { assertBootEnvironmentFromConfig, productionProfileProblem, type EnvironmentMatrixConfig, type EnvironmentSpec } from '@platform/migration-auditor/env-and-release'
import environments from '../../../../infra/environments/environments.json'

export function assertAppBootEnvironment(env: Readonly<Record<string, string | undefined>>): EnvironmentSpec {
  const envKey = env.APP_PROFILE?.trim() || 'local'
  return assertBootEnvironmentFromConfig({ config: environments as EnvironmentMatrixConfig, envKey, runtimeEnv: env })
}

/**
 * 启动钩子的实际逻辑（FIX-M-J4-BOOT-B）：先查生产档位（任何运行时都做），再在 Node 运行时过环境矩阵守卫。
 * 失败时在 Node 运行时先 log（只带原因，不带环境变量值）再 exit(1)，并仍抛出原错误；Edge 运行时只抛错。
 */
export function runBootGuard(input: {
  readonly nodeEnv: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly runtime: string | undefined
  readonly exit: (code: number) => void
  readonly log: (msg: string) => void
}): void {
  const isNode = input.runtime === undefined || input.runtime === 'nodejs'
  try {
    const problem = productionProfileProblem({ NODE_ENV: input.nodeEnv, APP_PROFILE: input.env.APP_PROFILE })
    if (problem) throw new Error(`[admin] ${problem}`)
    if (isNode) assertAppBootEnvironment(input.env)
  } catch (err) {
    if (isNode) {
      input.log(`[admin] 启动守卫失败：${err instanceof Error ? err.message : '未知错误'}`)
      try {
        input.exit(1)
      } catch {
        // exit 自身抛错（如测试里被桩替换）时，仍抛出原来的错误
      }
    }
    throw err
  }
}
