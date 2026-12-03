// FU-M-J4-BOOT：启动守卫。档位只认 APP_PROFILE（未设或空串按 local），staging / production 必须 ADAPTER_MODE=live，否则失败关闭。
// 环境定义直接取仓库的 infra/environments/environments.json，不另存副本，避免两处口径漂移。
import { assertBootEnvironmentFromConfig, type EnvironmentMatrixConfig, type EnvironmentSpec } from '@platform/migration-auditor/env-and-release'
import environments from '../../../../infra/environments/environments.json'

export function assertAppBootEnvironment(env: Readonly<Record<string, string | undefined>>): EnvironmentSpec {
  const envKey = env.APP_PROFILE?.trim() || 'local'
  return assertBootEnvironmentFromConfig({ config: environments as EnvironmentMatrixConfig, envKey, runtimeEnv: env })
}
