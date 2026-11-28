// 开发方案 V4.4 §8.4 上线前九项检查一键实测引擎 + 20 家合成种子商户（灯饰 10 + 小家电 10）全链路基准评估契约。
// 严格遵循 CLAUDE.md 与 ACCEPTANCE.md 诚实留证原则：本机实测通过标 LOCAL_VERIFIED，受外部账号/容器阻塞项如实标 PARTIAL_EXTERNAL_BLOCKED 并附 B-xxx 编号。

export const LAUNCH_CHECK_IDS = [
  'CHK_01_MODULE_ACCEPTANCE',
  'CHK_02_SEVEN_MAIN_CHAINS',
  'CHK_03_TENANT_ISOLATION',
  'CHK_04_WALLET_CONCURRENCY_AND_RECON',
  'CHK_05_MODEL_SAFETY_AND_SEED_BENCHMARK',
  'CHK_06_DETERMINISTIC_GUARDS',
  'CHK_07_SOCIAL_SEVEN_GATES',
  'CHK_08_PAYMENT_ZERO_PAN_AND_IDEMPOTENCY',
  'CHK_09_RELEASE_AND_WORKFLOW_ROLLBACK',
] as const

export type LaunchCheckId = (typeof LAUNCH_CHECK_IDS)[number]

export interface LaunchCheckItemResult {
  readonly id: LaunchCheckId
  readonly titleZh: string
  readonly localMechanismPassed: boolean
  readonly readinessState: 'LOCAL_VERIFIED' | 'PARTIAL_EXTERNAL_BLOCKED' | 'FAILED'
  readonly externalBlockerIds: readonly string[]
  readonly metrics: Readonly<Record<string, number | string | boolean>>
  readonly detailZh: string
}

export interface SyntheticMerchantEvalResult {
  readonly totalMerchants: 20
  readonly lightingCount: 10
  readonly applianceCount: 10
  readonly onboardingReadinessPassedCount: number
  readonly staticCompileAndCwvPassedCount: number
  readonly releaseQaPassedCount: number
  readonly allPassed: boolean
}

export interface LaunchReadinessReport {
  readonly generatedAtIso: string
  readonly allLocalMechanismsGreen: boolean
  readonly checks: readonly LaunchCheckItemResult[]
  readonly syntheticSeedBenchmark: SyntheticMerchantEvalResult
  readonly markdownSummary: string
}

export interface LaunchReadinessRunner {
  /** 运行 20 家合成种子商户（灯饰 10 家覆盖 6 细分 + 小家电 10 家覆盖 4 细分）从事实确认 -> 静态编译 -> C6 质检 -> CWV 预算全链路评估 */
  runSynthetic20MerchantBenchmark(): Promise<SyntheticMerchantEvalResult>
  /** 一键实测方案 §8.4 全部九项上线前检查并输出结构化报告与 Markdown 汇总 */
  runAllNineLaunchChecks(): Promise<LaunchReadinessReport>
}
