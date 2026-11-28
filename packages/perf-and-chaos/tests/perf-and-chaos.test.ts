import { describe, expect, it } from 'vitest'
import {
  createPlatformChaosAndResilienceSuite,
  type DbSessionResidueDrillResult,
  type EditorRaceDrillResult,
  type NineSystemIsolationAndTombstoneReport,
  type WalletConcurrencyDrillResult,
  type WebhookChaosDrillResult,
} from '../src/index.ts'

const EXPECTED_NINE_STATEFUL_SYSTEMS = ['Logto', 'LiteLLM', 'Lago', 'Novu', 'Chatwoot', 'Trigger.dev', 'Umami', 'Langfuse', 'Hyperswitch'] as const

function normalizeSystemKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '')
}

describe('@platform/perf-and-chaos — 高并发竞态、混沌故障注入、九系统隔离与 PGlite 会话零残留验收套件', () => {
  it('1. 100 并发钱包余额闸竞争有限初始余额（$23.00 / 单笔 $1.00）：精确放行 23 笔、拒绝 77 笔、零透支且会计恒等式守恒', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result: WalletConcurrencyDrillResult = await suite.runWalletConcurrencyDrill({
      concurrency: 100,
      initialBalanceMicros: 23_000_000,
      unitReserveMicros: 1_000_000,
    })

    expect(result.concurrency).toBe(100)
    expect(result.initialBalanceMicros).toBe(23_000_000)
    expect(result.unitReserveMicros).toBe(1_000_000)
    expect(result.succeededReservations).toBe(23)
    expect(result.rejectedReservations).toBe(77)
    expect(result.succeededReservations + result.rejectedReservations).toBe(100)
    expect(result.finalAvailableMicros).toBe(0)
    expect(result.overdraftOccurred).toBe(false)
    expect(result.invariantConserved).toBe(true)
  }, 30_000)

  it('2. 钱包并发压测默认参数调用（默认 100 并发）：请求总数闭合、零透支且会计恒等式守恒', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result = await suite.runWalletConcurrencyDrill()

    expect(result.concurrency).toBe(100)
    expect(result.initialBalanceMicros).toBeGreaterThan(0)
    expect(result.unitReserveMicros).toBeGreaterThan(0)
    expect(result.succeededReservations + result.rejectedReservations).toBe(100)
    expect(result.succeededReservations).toBeGreaterThan(0)
    expect(result.rejectedReservations).toBeGreaterThan(0)
    expect(result.finalAvailableMicros).toBeGreaterThanOrEqual(0)
    expect(result.finalAvailableMicros).toBeLessThanOrEqual(result.initialBalanceMicros)
    expect(result.overdraftOccurred).toBe(false)
    expect(result.invariantConserved).toBe(true)
  }, 30_000)

  it('3. 超小余额与零余额并发压测（初始 0 micros 与不足单笔预占额）：放行 0 笔、全数拒绝且零透支', async () => {
    const suite = createPlatformChaosAndResilienceSuite()

    const zeroBalanceResult = await suite.runWalletConcurrencyDrill({
      concurrency: 50,
      initialBalanceMicros: 0,
      unitReserveMicros: 1_000_000,
    })
    expect(zeroBalanceResult.concurrency).toBe(50)
    expect(zeroBalanceResult.initialBalanceMicros).toBe(0)
    expect(zeroBalanceResult.succeededReservations).toBe(0)
    expect(zeroBalanceResult.rejectedReservations).toBe(50)
    expect(zeroBalanceResult.finalAvailableMicros).toBe(0)
    expect(zeroBalanceResult.overdraftOccurred).toBe(false)
    expect(zeroBalanceResult.invariantConserved).toBe(true)

    const subUnitBalanceResult = await suite.runWalletConcurrencyDrill({
      concurrency: 30,
      initialBalanceMicros: 999_999,
      unitReserveMicros: 1_000_000,
    })
    expect(subUnitBalanceResult.concurrency).toBe(30)
    expect(subUnitBalanceResult.succeededReservations).toBe(0)
    expect(subUnitBalanceResult.rejectedReservations).toBe(30)
    expect(subUnitBalanceResult.finalAvailableMicros).toBe(999_999)
    expect(subUnitBalanceResult.overdraftOccurred).toBe(false)
    expect(subUnitBalanceResult.invariantConserved).toBe(true)
  }, 30_000)

  it('4. 非整除零头余额高并发压测（$15.45 / 单笔 $1.00）：精确放行 15 笔、拒绝 45 笔并保留 450_000 micros 尾差', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result = await suite.runWalletConcurrencyDrill({
      concurrency: 60,
      initialBalanceMicros: 15_450_000,
      unitReserveMicros: 1_000_000,
    })

    expect(result.concurrency).toBe(60)
    expect(result.succeededReservations).toBe(15)
    expect(result.rejectedReservations).toBe(45)
    expect(result.finalAvailableMicros).toBe(450_000)
    expect(result.overdraftOccurred).toBe(false)
    expect(result.invariantConserved).toBe(true)
  }, 30_000)

  it('5. 50 并发可视化编辑器抢锁与乐观并发自动保存竞态：仅 1 人获排他锁、49 次检出乐观锁冲突且 0 次静默覆盖', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result: EditorRaceDrillResult = await suite.runEditorLockAndAutosaveRaceDrill()

    expect(result.concurrentClients).toBe(50)
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(49)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)

  it('6. 自定义并发协作者规模（16 并发）抢锁与旧 expectedVersion 自动保存风暴：排他锁唯一且冲突计数精确为 N-1', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result = await suite.runEditorLockAndAutosaveRaceDrill({
      concurrentClients: 16,
    })

    expect(result.concurrentClients).toBe(16)
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(15)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)

  it('7. 默认 20 倍重复支付回调风暴与乱序旧状态混沌演练：仅入账 1 笔、幂等且状态机单调不倒退', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result: WebhookChaosDrillResult = await suite.runPaymentWebhookChaosDrill()

    expect(result.duplicateReplayCount).toBe(20)
    expect(result.outOfOrderEventsInjected).toBeGreaterThan(0)
    expect(result.ledgerEntriesRecorded).toBe(1)
    expect(result.idempotentAndMonotonic).toBe(true)
    expect(['SUCCEEDED', 'PAID']).toContain(result.finalRequestStatus)
    expect(['PENDING', 'PROCESSING', 'FAILED', 'EXPIRED']).not.toContain(result.finalRequestStatus)
  }, 30_000)

  it('8. 自定义 40 倍高强度重复回调与交错乱序事件风暴：严守单次账本入账与终态不回退', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result = await suite.runPaymentWebhookChaosDrill({
      duplicateReplayCount: 40,
    })

    expect(result.duplicateReplayCount).toBe(40)
    expect(result.outOfOrderEventsInjected).toBeGreaterThan(0)
    expect(result.ledgerEntriesRecorded).toBe(1)
    expect(result.idempotentAndMonotonic).toBe(true)
    expect(['SUCCEEDED', 'PAID']).toContain(result.finalRequestStatus)
  }, 30_000)

  it('9. ARCHITECTURE §5.8 九大有状态外部系统 ext_tenant_map 跨租户隔离：完整覆盖全部 9 系统且跨租户泄漏数为 0', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const report: NineSystemIsolationAndTombstoneReport = await suite.runNineSystemsIsolationAndTombstoneDrill()

    expect(report.systemsVerified.length).toBe(9)
    const normalizedActual = new Set(report.systemsVerified.map(normalizeSystemKey))
    expect(normalizedActual.size).toBe(9)

    for (const expectedName of EXPECTED_NINE_STATEFUL_SYSTEMS) {
      expect(normalizedActual.has(normalizeSystemKey(expectedName))).toBe(true)
    }
    expect(report.crossTenantLeakCount).toBe(0)
  }, 30_000)

  it('10. 九大外部系统跨系统清除注入单点瞬时故障：首次诚实报告未完成（false），幂等重试后完整收口（true）', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const report = await suite.runNineSystemsIsolationAndTombstoneDrill()

    expect(report.firstPurgeAttemptCompleted).toBe(false)
    expect(report.retryPurgeCompleted).toBe(true)
    expect(report.crossTenantLeakCount).toBe(0)
  }, 30_000)

  it('11. R-053 租户停用墓碑两阶段状态机：满 90 天清理业务与个人数据并锁死旧 slug，legal_name 满 7 年前保留、满 7 年清空', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const report = await suite.runNineSystemsIsolationAndTombstoneDrill()

    expect(report.businessDataPurgedAt90d).toBe(true)
    expect(report.tombstoneSlugLockedAfter90d).toBe(true)
    expect(report.legalNameRetainedBefore7y).toBe(true)
    expect(report.legalNameClearedAt7y).toBe(true)
  }, 30_000)

  it('12. 真实 PGlite 默认 >= 30 次跨租户成功与故意抛错回滚交错事务：零跨租户串租泄漏且零会话 GUC 变量残留', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result: DbSessionResidueDrillResult = await suite.runPgSessionResidueAndRollbackLeakDrill()

    expect(result.totalTransactionsExecuted).toBeGreaterThanOrEqual(30)
    expect(result.rolledBackFailuresInjected).toBeGreaterThan(0)
    expect(result.rolledBackFailuresInjected).toBeLessThan(result.totalTransactionsExecuted)
    expect(result.crossTenantBleedCount).toBe(0)
    expect(result.sessionGucResidueCount).toBe(0)
  }, 60_000)

  it('13. 真实 PGlite 自定义 36 次跨租户交错回滚压测：异常回滚真实注入且复用连接上 GUC 与行级安全隔离零污染', async () => {
    const suite = createPlatformChaosAndResilienceSuite()
    const result = await suite.runPgSessionResidueAndRollbackLeakDrill({
      iterations: 36,
    })

    expect(result.totalTransactionsExecuted).toBeGreaterThanOrEqual(36)
    expect(result.rolledBackFailuresInjected).toBeGreaterThan(0)
    expect(result.crossTenantBleedCount).toBe(0)
    expect(result.sessionGucResidueCount).toBe(0)
  }, 60_000)

  it('14. 多套件实例连续重入执行五大混沌演练：实例间状态严格隔离、无全局可变单例残留污染', async () => {
    const suiteAlpha = createPlatformChaosAndResilienceSuite()
    const suiteBeta = createPlatformChaosAndResilienceSuite()

    const [walletAlpha, walletBeta] = await Promise.all([
      suiteAlpha.runWalletConcurrencyDrill({
        concurrency: 20,
        initialBalanceMicros: 7_000_000,
        unitReserveMicros: 1_000_000,
      }),
      suiteBeta.runWalletConcurrencyDrill({
        concurrency: 20,
        initialBalanceMicros: 5_000_000,
        unitReserveMicros: 1_000_000,
      }),
    ])

    expect(walletAlpha.succeededReservations).toBe(7)
    expect(walletAlpha.rejectedReservations).toBe(13)
    expect(walletAlpha.finalAvailableMicros).toBe(0)
    expect(walletAlpha.invariantConserved).toBe(true)

    expect(walletBeta.succeededReservations).toBe(5)
    expect(walletBeta.rejectedReservations).toBe(15)
    expect(walletBeta.finalAvailableMicros).toBe(0)
    expect(walletBeta.invariantConserved).toBe(true)

    const [webhookAlpha, webhookBeta] = await Promise.all([
      suiteAlpha.runPaymentWebhookChaosDrill({ duplicateReplayCount: 15 }),
      suiteBeta.runPaymentWebhookChaosDrill({ duplicateReplayCount: 15 }),
    ])
    expect(webhookAlpha.ledgerEntriesRecorded).toBe(1)
    expect(webhookBeta.ledgerEntriesRecorded).toBe(1)
  }, 60_000)
})
