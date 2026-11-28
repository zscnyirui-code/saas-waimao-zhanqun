import { describe, expect, it } from 'vitest'
import { createLaunchReadinessRunner, LAUNCH_CHECK_IDS, type LaunchCheckId, type LaunchCheckItemResult, type LaunchReadinessReport } from '../src/index.ts'

function requireCheck(report: LaunchReadinessReport, id: LaunchCheckId): LaunchCheckItemResult {
  const found = report.checks.find((item) => item.id === id)
  expect(found).toBeDefined()
  if (!found) {
    throw new Error(`missing launch check result: ${id}`)
  }
  return found
}

function metricNumbers(item: LaunchCheckItemResult): readonly number[] {
  return Object.values(item.metrics).filter((value): value is number => typeof value === 'number')
}

function metricBooleans(item: LaunchCheckItemResult): readonly boolean[] {
  return Object.values(item.metrics).filter((value): value is boolean => typeof value === 'boolean')
}

function assertValidMetricValues(item: LaunchCheckItemResult): void {
  const entries = Object.entries(item.metrics)
  expect(entries.length).toBeGreaterThan(0)
  for (const [key, value] of entries) {
    expect(key.trim().length).toBeGreaterThan(0)
    expect(['number', 'string', 'boolean']).toContain(typeof value)
    if (typeof value === 'number') {
      expect(Number.isFinite(value)).toBe(true)
    }
  }
}

describe('20 家合成种子商户（灯饰 10 + 小家电 10）全链路基准评估', () => {
  it('runSynthetic20MerchantBenchmark 返回总计 20 家（灯饰 10 + 小家电 10）', async () => {
    const runner = createLaunchReadinessRunner()
    const result = await runner.runSynthetic20MerchantBenchmark()

    expect(result.totalMerchants).toBe(20)
    expect(result.lightingCount).toBe(10)
    expect(result.applianceCount).toBe(10)
    expect(result.lightingCount + result.applianceCount).toBe(result.totalMerchants)
  })

  it('20 家合成商户全部通过事实确认就绪度、静态编译与 CWV 预算及 C6 发布质检', async () => {
    const runner = createLaunchReadinessRunner()
    const result = await runner.runSynthetic20MerchantBenchmark()

    expect(result.onboardingReadinessPassedCount).toBe(20)
    expect(result.staticCompileAndCwvPassedCount).toBe(20)
    expect(result.releaseQaPassedCount).toBe(20)
    expect(result.allPassed).toBe(true)
  })

  it('连续运行 runSynthetic20MerchantBenchmark 保持确定性与计数一致', async () => {
    const runner = createLaunchReadinessRunner()
    const first = await runner.runSynthetic20MerchantBenchmark()
    const second = await runner.runSynthetic20MerchantBenchmark()

    expect(second).toEqual(first)
    expect(second.allPassed).toBe(true)
  })
})

describe('方案 §8.4 上线前九项检查一键实测核验（CHK_01..CHK_09）', () => {
  it('runAllNineLaunchChecks 按 LAUNCH_CHECK_IDS 严格顺序输出 9 项且本机机制全绿', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()

    expect(Number.isNaN(Date.parse(report.generatedAtIso))).toBe(false)
    expect(report.checks).toHaveLength(LAUNCH_CHECK_IDS.length)
    expect(report.checks.map((item) => item.id)).toEqual([...LAUNCH_CHECK_IDS])
    expect(report.allLocalMechanismsGreen).toBe(true)

    for (const item of report.checks) {
      expect(item.titleZh.trim().length).toBeGreaterThan(0)
      expect(item.detailZh.trim().length).toBeGreaterThan(0)
      expect(item.localMechanismPassed).toBe(true)
      assertValidMetricValues(item)
    }

    expect(report.syntheticSeedBenchmark.totalMerchants).toBe(20)
    expect(report.syntheticSeedBenchmark.lightingCount).toBe(10)
    expect(report.syntheticSeedBenchmark.applianceCount).toBe(10)
    expect(report.syntheticSeedBenchmark.allPassed).toBe(true)
  })

  it('诚实留证不变量：LOCAL_VERIFIED 无外部阻塞，PARTIAL_EXTERNAL_BLOCKED 必带有效 B-xxx 编号', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()

    for (const item of report.checks) {
      expect(item.readinessState).not.toBe('FAILED')
      if (item.readinessState === 'LOCAL_VERIFIED') {
        expect(item.externalBlockerIds).toEqual([])
      } else {
        expect(item.readinessState).toBe('PARTIAL_EXTERNAL_BLOCKED')
        expect(item.externalBlockerIds.length).toBeGreaterThan(0)
        for (const blockerId of item.externalBlockerIds) {
          expect(blockerId).toMatch(/^B-\d{3}$/)
        }
      }
    }

    const guards = requireCheck(report, 'CHK_06_DETERMINISTIC_GUARDS')
    expect(guards.readinessState).toBe('LOCAL_VERIFIED')
    expect(guards.externalBlockerIds).toEqual([])

    const rollback = requireCheck(report, 'CHK_09_RELEASE_AND_WORKFLOW_ROLLBACK')
    expect(rollback.readinessState).toBe('LOCAL_VERIFIED')
    expect(rollback.externalBlockerIds).toEqual([])
  })

  it('依赖容器/外部模型/真实种子商户/沙箱凭据的检查项如实标 PARTIAL_EXTERNAL_BLOCKED 且禁止伪报全绿', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()

    const tenantIso = requireCheck(report, 'CHK_03_TENANT_ISOLATION')
    expect(tenantIso.readinessState).toBe('PARTIAL_EXTERNAL_BLOCKED')
    expect(tenantIso.externalBlockerIds).toContain('B-004')

    const modelSeed = requireCheck(report, 'CHK_05_MODEL_SAFETY_AND_SEED_BENCHMARK')
    expect(modelSeed.readinessState).toBe('PARTIAL_EXTERNAL_BLOCKED')
    expect(modelSeed.externalBlockerIds).toContain('B-005')
    expect(modelSeed.externalBlockerIds).toContain('B-009')

    const socialGates = requireCheck(report, 'CHK_07_SOCIAL_SEVEN_GATES')
    expect(socialGates.readinessState).toBe('PARTIAL_EXTERNAL_BLOCKED')
    expect(socialGates.externalBlockerIds).toContain('B-007')

    const payment = requireCheck(report, 'CHK_08_PAYMENT_ZERO_PAN_AND_IDEMPOTENCY')
    expect(payment.readinessState).toBe('PARTIAL_EXTERNAL_BLOCKED')
    expect(payment.externalBlockerIds).toContain('B-007')
  })

  it('CHK_01 模块验收与 CHK_02 七条主链路包含非空实测指标且主链路覆盖全部 7 条', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()

    const modCheck = requireCheck(report, 'CHK_01_MODULE_ACCEPTANCE')
    expect(modCheck.localMechanismPassed).toBe(true)
    expect(Object.keys(modCheck.metrics).length).toBeGreaterThan(0)

    const chainCheck = requireCheck(report, 'CHK_02_SEVEN_MAIN_CHAINS')
    expect(chainCheck.localMechanismPassed).toBe(true)
    expect(metricNumbers(chainCheck).some((n) => n >= 7)).toBe(true)
  })

  it('CHK_03_TENANT_ISOLATION 实测真实 PGlite SQL RLS 跨租户拦截', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const item = requireCheck(report, 'CHK_03_TENANT_ISOLATION')

    expect(item.localMechanismPassed).toBe(true)
    const serialized = `${JSON.stringify(item.metrics)} ${item.detailZh}`
    expect(serialized).toMatch(/RLS|pglite|PGlite|跨租户|tenant/i)
    expect(metricNumbers(item).some((n) => n >= 1) || metricBooleans(item).includes(true)).toBe(true)
  })

  it('CHK_04_WALLET_CONCURRENCY_AND_RECON 实测 50 并发预占零透支与每日对账零差异', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const item = requireCheck(report, 'CHK_04_WALLET_CONCURRENCY_AND_RECON')

    expect(item.localMechanismPassed).toBe(true)
    const nums = metricNumbers(item)
    expect(nums.some((n) => n >= 50)).toBe(true)
    expect(nums.some((n) => n === 0) || metricBooleans(item).includes(true)).toBe(true)
    expect(item.detailZh).toMatch(/50|并发|对账/)
  })

  it('CHK_05_MODEL_SAFETY_AND_SEED_BENCHMARK 实测 >= 90 例提示注入拦截与 20 家合成商户基准', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const item = requireCheck(report, 'CHK_05_MODEL_SAFETY_AND_SEED_BENCHMARK')

    expect(item.localMechanismPassed).toBe(true)
    const nums = metricNumbers(item)
    expect(nums.some((n) => n >= 90)).toBe(true)
    expect(nums.some((n) => n === 20)).toBe(true)
  })

  it('CHK_06_DETERMINISTIC_GUARDS 与 CHK_07_SOCIAL_SEVEN_GATES 实测确定性护栏与 F3 七道程序闸门', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()

    const guards = requireCheck(report, 'CHK_06_DETERMINISTIC_GUARDS')
    expect(guards.localMechanismPassed).toBe(true)
    expect(guards.readinessState).toBe('LOCAL_VERIFIED')
    expect(metricNumbers(guards).some((n) => n >= 1) || metricBooleans(guards).includes(true)).toBe(true)

    const social = requireCheck(report, 'CHK_07_SOCIAL_SEVEN_GATES')
    expect(social.localMechanismPassed).toBe(true)
    const socialNums = metricNumbers(social)
    expect(socialNums.some((n) => n >= 7) || metricBooleans(social).includes(true)).toBe(true)
    expect(social.detailZh).toMatch(/7|七道|闸门|F3/)
  })

  it('CHK_08_PAYMENT_ZERO_PAN_AND_IDEMPOTENCY 实测卡号 PAN 拦截与 10 次回调重放幂等', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const item = requireCheck(report, 'CHK_08_PAYMENT_ZERO_PAN_AND_IDEMPOTENCY')

    expect(item.localMechanismPassed).toBe(true)
    const nums = metricNumbers(item)
    expect(nums.some((n) => n >= 10)).toBe(true)
    expect(nums.some((n) => n >= 1) || metricBooleans(item).includes(true)).toBe(true)
    expect(item.detailZh).toMatch(/PAN|卡号|10|幂等/)
  })

  it('CHK_09_RELEASE_AND_WORKFLOW_ROLLBACK 实测站点版本回滚与工作流逆序补偿', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const item = requireCheck(report, 'CHK_09_RELEASE_AND_WORKFLOW_ROLLBACK')

    expect(item.localMechanismPassed).toBe(true)
    expect(item.readinessState).toBe('LOCAL_VERIFIED')
    expect(metricNumbers(item).some((n) => n >= 1) || metricBooleans(item).includes(true)).toBe(true)
    expect(item.detailZh).toMatch(/回滚|补偿/)
  })
})

describe('Markdown 汇总报告与诚实留证输出', () => {
  it('markdownSummary 为包含全部 9 项标题、状态、阻塞编号与 20 家基准信息的非空中文 Markdown 表格', async () => {
    const runner = createLaunchReadinessRunner()
    const report = await runner.runAllNineLaunchChecks()
    const md = report.markdownSummary

    expect(md.trim().length).toBeGreaterThan(100)
    expect(md).toContain('|')
    expect(md).toMatch(/\|\s*---/)
    expect(md).toContain('LOCAL_VERIFIED')
    expect(md).toContain('PARTIAL_EXTERNAL_BLOCKED')
    expect(md).toContain('20')

    for (const item of report.checks) {
      expect(md).toContain(item.titleZh)
      expect(md).toContain(item.readinessState)
      for (const blockerId of item.externalBlockerIds) {
        expect(md).toContain(blockerId)
      }
    }
  })
})
