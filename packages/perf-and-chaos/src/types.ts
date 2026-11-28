// ARCHITECTURE.md §5.8 九大外部系统租户隔离与 R-053 墓碑清理状态机 + 全平台高并发竞态、乱序事件混沌注入与 PGlite 事务会话零残留压测引擎契约。

export interface WalletConcurrencyDrillResult {
  readonly concurrency: number
  readonly initialBalanceMicros: number
  readonly unitReserveMicros: number
  readonly succeededReservations: number
  readonly rejectedReservations: number
  readonly finalAvailableMicros: number
  readonly invariantConserved: boolean
  readonly overdraftOccurred: boolean
}

export interface EditorRaceDrillResult {
  readonly concurrentClients: number
  readonly lockWinnersCount: number
  readonly optimisticConflictDetectedCount: number
  readonly silentOverwritesCount: number
}

export interface WebhookChaosDrillResult {
  readonly duplicateReplayCount: number
  readonly outOfOrderEventsInjected: number
  readonly ledgerEntriesRecorded: number
  readonly finalRequestStatus: string
  readonly idempotentAndMonotonic: boolean
}

export interface NineSystemIsolationAndTombstoneReport {
  readonly systemsVerified: readonly string[]
  readonly crossTenantLeakCount: number
  readonly firstPurgeAttemptCompleted: boolean
  readonly retryPurgeCompleted: boolean
  /** R-053：停用满 90 天清理业务与个人数据，slug 永久保留不释放，legal_name 满 7 年清空 */
  readonly tombstoneSlugLockedAfter90d: boolean
  readonly businessDataPurgedAt90d: boolean
  readonly legalNameRetainedBefore7y: boolean
  readonly legalNameClearedAt7y: boolean
}

export interface DbSessionResidueDrillResult {
  readonly totalTransactionsExecuted: number
  readonly rolledBackFailuresInjected: number
  readonly crossTenantBleedCount: number
  readonly sessionGucResidueCount: number
}

export interface PlatformChaosAndResilienceSuite {
  /** 100 并发预占/结算/释放/退款混合风暴压测，验证原子互斥锁零透支与会计恒等式守恒 */
  runWalletConcurrencyDrill(opts?: {
    readonly concurrency?: number
    readonly initialBalanceMicros?: number
    readonly unitReserveMicros?: number
  }): Promise<WalletConcurrencyDrillResult>

  /** 50 并发编辑器抢锁与乐观并发自动保存风暴，验证仅 1 人获排他锁且 0 次静默覆盖 */
  runEditorLockAndAutosaveRaceDrill(opts?: { readonly concurrentClients?: number }): Promise<EditorRaceDrillResult>

  /** 20 倍重复回调风暴 + 乱序状态事件混沌演练，验证单次入账幂等与状态机单调收敛 */
  runPaymentWebhookChaosDrill(opts?: { readonly duplicateReplayCount?: number }): Promise<WebhookChaosDrillResult>

  /** ARCHITECTURE.md §5.8 九个外部系统 ext_tenant_map 跨租户隔离、部分失败重试补齐与 R-053 90天/7年墓碑状态机核验 */
  runNineSystemsIsolationAndTombstoneDrill(): Promise<NineSystemIsolationAndTombstoneReport>

  /** 真实 PGlite 30 次成功与回滚交错的多租户事务压测，排查连接复用下的会话 GUC 变量残留与跨租户串租泄漏 */
  runPgSessionResidueAndRollbackLeakDrill(opts?: { readonly iterations?: number }): Promise<DbSessionResidueDrillResult>
}
