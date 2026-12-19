// SEC-B017-PROD-PROFILE-FAIL-CLOSED：@platform/adapters 启动环境与生产档位失败关闭守卫。
// 对齐 apps/storefront-worker/src/boot-guard.ts（B-017）：
//   - NODE_ENV=production 且未显式设置 APP_PROFILE（或为空白）时立即失败关闭（AppError precondition_failed，含 B-017 与 APP_PROFILE 指引）；
//   - 环境标识只认 APP_PROFILE（非生产态未设或空白默认 local；未知取值失败关闭；忽略 APP_ENV）；
//   - staging / production 必须显式设置 ADAPTER_MODE=live，严禁启用沙盒适配器或回退开发种子；
//   - 惰性读取仓库唯一真源 infra/environments/environments.json，不存硬编码环境矩阵副本。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'

export const BOOT_ENVIRONMENT_PROFILES = ['local', 'preview', 'staging', 'production'] as const
export type BootEnvironmentProfile = (typeof BOOT_ENVIRONMENT_PROFILES)[number]

export interface AdaptersBootEnvironmentSpec {
  readonly key: BootEnvironmentProfile
  readonly nameZh: string
  readonly dataPolicy: 'SYNTHETIC_ONLY' | 'REAL_TENANT_ISOLATED'
  readonly allowSandboxAdapters: boolean
  readonly ephemeralPerPr: boolean
  readonly parityWithProduction: boolean
  readonly canaryEnabled: boolean
  readonly ttlHoursAfterPrClose?: number
}

const VALID_BOOT_PROFILE_SET: ReadonlySet<string> = new Set(BOOT_ENVIRONMENT_PROFILES)

const resolveEnvironmentsConfigPath = (): string => fileURLToPath(new URL('../../../infra/environments/environments.json', import.meta.url))

/**
 * B-017 生产档位缺失诊断：
 * NODE_ENV 规范化后为 production 且 APP_PROFILE 未设置或 trim 后为空时返回明确错误指引，否则返回 null。
 */
export function b017ProductionProfileProblem(env: { readonly NODE_ENV?: string; readonly APP_PROFILE?: string } = process.env): string | null {
  if (env.NODE_ENV?.trim().toLowerCase() !== 'production') {
    return null
  }
  if (env.APP_PROFILE !== undefined && env.APP_PROFILE.trim() !== '') {
    return null
  }
  return 'B-017: 生产环境（NODE_ENV=production）必须显式设置 APP_PROFILE（local、preview、staging 或 production）；未设置或空白时拒绝启动，严禁静默回退为 local'
}

function loadValidatedEnvironmentSpecs(): readonly AdaptersBootEnvironmentSpec[] {
  const configPath = resolveEnvironmentsConfigPath()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch {
    throw new AppError('precondition_failed', 'B-017: 无法读取或解析仓库环境矩阵配置 infra/environments/environments.json')
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { environments?: unknown }).environments)) {
    throw new AppError('precondition_failed', 'B-017: 环境矩阵配置缺少有效的 environments 列表')
  }
  const specs: AdaptersBootEnvironmentSpec[] = []
  for (const item of (parsed as { environments: unknown[] }).environments) {
    const rec = item as Record<string, unknown> | null
    if (!rec || typeof rec !== 'object' || typeof rec.key !== 'string' || !VALID_BOOT_PROFILE_SET.has(rec.key)) {
      throw new AppError('precondition_failed', 'B-017: 环境矩阵配置包含未知或非法的环境键')
    }
    if (typeof rec.allowSandboxAdapters !== 'boolean') {
      throw new AppError('precondition_failed', `B-017: 环境矩阵 ${rec.key} 缺少 allowSandboxAdapters 布尔声明`)
    }
    if ((rec.key === 'staging' || rec.key === 'production') && rec.allowSandboxAdapters) {
      throw new AppError('precondition_failed', `B-017: ${rec.key} 环境严禁开启 allowSandboxAdapters`)
    }
    specs.push(rec as unknown as AdaptersBootEnvironmentSpec)
  }
  return specs
}

/**
 * B-017 环境矩阵启动断言：校验生产态显式 APP_PROFILE、环境枚举合法性与 staging/production 的 ADAPTER_MODE=live 约束。
 * 错误消息绝不回显环境变量原值，防止敏感配置进入日志。
 */
export function assertAdaptersBootEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): AdaptersBootEnvironmentSpec {
  const prodProblem = b017ProductionProfileProblem(env)
  if (prodProblem) {
    throw new AppError('precondition_failed', prodProblem)
  }

  const rawProfile = env.APP_PROFILE?.trim() ?? ''
  const envKey = rawProfile === '' ? 'local' : rawProfile
  if (!VALID_BOOT_PROFILE_SET.has(envKey)) {
    throw new AppError('precondition_failed', 'B-017: 未知环境标识（APP_PROFILE 不在环境矩阵允许范围内）')
  }

  const specs = loadValidatedEnvironmentSpecs()
  const spec = specs.find((entry) => entry.key === envKey)
  if (!spec) {
    throw new AppError('precondition_failed', 'B-017: 未知环境标识（APP_PROFILE 不在环境矩阵配置内）')
  }

  const mode = env.ADAPTER_MODE?.trim() || undefined
  if (mode !== undefined && mode !== 'live' && mode !== 'sandbox') {
    throw new AppError('precondition_failed', 'B-017: ADAPTER_MODE 只允许 live 或 sandbox')
  }
  if (!spec.allowSandboxAdapters && mode !== 'live') {
    throw new AppError('precondition_failed', `B-017: ${spec.key} 环境必须显式设置 ADAPTER_MODE=live，禁止启用沙盒适配器`)
  }

  return spec
}

/**
 * 对齐 storefront-worker 的 B-017 启动守卫入口：
 *   - 任何运行时（含 Edge）先执行 B-017 生产档位缺失校验与 APP_PROFILE 合法白名单校验；
 *   - Node 运行时继续读取 environments.json 校验 ADAPTER_MODE=live；
 *   - 失败时在 Node 运行时先输出脱敏日志再调用 exit(1)，并继续向上抛出原始 AppError。
 */
export function runAdaptersBootGuard(input: {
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
    return assertAdaptersBootEnvironment({
      ...targetEnv,
      NODE_ENV: effectiveNodeEnv,
    })
  } catch (err) {
    if (isNode) {
      input.log?.(`[adapters] 启动守卫失败：${err instanceof Error ? err.message : '未知错误'}`)
      try {
        input.exit?.(1)
      } catch {
        // 测试桩 exit 抛错时仍继续抛出原始启动守卫异常
      }
    }
    throw err
  }
}
