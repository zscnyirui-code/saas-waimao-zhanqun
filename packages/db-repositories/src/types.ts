// 基于 @platform/db (0001..0006 基线 schema + RLS app_user / app_platform) 的真实 SQL 持久化仓储契约。

import type { Actor, AuditSink, FactReader, FactRecord, FactSubjectType, FactUsageRecorder, FactValue } from '@platform/core'
import type { Queryable, Tx } from '@platform/db'

export interface PgTenantSeedInput {
  readonly tenantId: string
  readonly slug: string
  readonly legalName: string
  readonly displayNameZh: string
  readonly country: string
  readonly industryPack: string
  readonly industryPackVersion: string
  readonly ownerUserId: string
  readonly ownerEmail: string
  readonly ownerDisplayName: string
}

export interface PgPersistedFactRow extends FactRecord {
  readonly tenantId: string
  readonly origin: 'EXTRACTED' | 'OWNER_INPUT' | 'CONSULTANT_INPUT'
  readonly sourceFileId: string | null
  readonly confirmedBy: string | null
  readonly confirmedAtIso: string | null
}

export interface PgPersistedInquiryRow {
  readonly id: string
  readonly tenantId: string
  readonly channel: 'WEB_FORM' | 'EMAIL' | 'WHATSAPP' | 'ZALO' | 'TRADE_SHOW' | 'MANUAL'
  readonly externalRef: string | null
  readonly buyerName: string | null
  readonly buyerEmail: string | null
  readonly buyerCountry: string | null
  readonly message: string
  readonly status: 'NEW' | 'TRIAGED' | 'REPLIED' | 'FOLLOW_UP' | 'QUOTED' | 'WON' | 'LOST' | 'SPAM'
}

export interface PgSiteReleaseSummary {
  readonly siteId: string
  readonly specVersionId: string
  readonly releaseId: string
  readonly status: 'BUILDING' | 'READY' | 'LIVE' | 'SUPERSEDED' | 'FAILED'
  readonly storagePrefix: string | null
}

export interface PgDatabaseRepositories {
  /** 运营侧开户建档（使用 asPlatform 事务写入 tenant + user_account + membership 并写审计） */
  provisionTenantInDb(input: PgTenantSeedInput & { readonly staffId: string; readonly reason: string }): Promise<{ readonly tenantId: string }>

  /** 登记进件源文件（用于 EXTRACTED 事实的外键出处校验） */
  registerSourceFileInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly fileName: string
    readonly mimeType: string
    readonly sizeBytes: number
    readonly sha256: string
    readonly storageKey: string
  }): Promise<{ readonly sourceFileId: string }>

  /** B2 真实 SQL 事实账本仓储（受 Postgres RLS tenant_isolation 与 fact_one_confirmed 唯一索引双重保护；严禁 AI 置 CONFIRMED） */
  createDraftFactInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly subjectType: FactSubjectType
    readonly subjectId: string | null
    readonly attributeKey: string
    readonly value: FactValue
    readonly origin: 'EXTRACTED' | 'OWNER_INPUT' | 'CONSULTANT_INPUT'
    readonly sourceFileId?: string | null
    /** the quoted line of a file, or the reference a member typed */
    readonly sourceQuote?: string | null
    readonly validUntil?: string | null
  }): Promise<PgPersistedFactRow>

  confirmFactInDb(input: {
    readonly tenantId: string
    readonly actor: Actor
    readonly factId: string
    /** runs in the confirming transaction with the fact row locked; throwing keeps the draft and everything it wrote is undone */
    readonly beforeConfirm?: (tx: Tx) => Promise<void>
  }): Promise<{ readonly confirmed: PgPersistedFactRow; readonly supersededFactId: string | null }>

  /** 对接 @platform/core 的标准 FactReader 与 FactUsageRecorder（底层走真实 SQL asTenant 查询与 fact_usage 表写入） */
  factReaderForTenant(tenantId: string, userId?: string): FactReader
  factUsageRecorderForTenant(tenantId: string, userId?: string): FactUsageRecorder

  /** C6 成员发起的站点发布（全量迁移走 1012 受控状态机 BUILDING→质检→READY→LIVE，0001–0006 基线保持兼容） */
  publishSiteReleaseInDb(input: {
    readonly releaseId?: string
    readonly tenantId: string
    readonly userId: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly specJson: Record<string, unknown>
    readonly factCheckJson: Record<string, unknown>
    readonly storagePrefix: string
    /** 可选：质检通过推进 LIVE 后、数据库事务提交前执行的静态编译上传与边缘切流钩子；抛错将整体回滚发布事务 */
    /** Runs last in the publish transaction, with its connection: a second one cannot be opened from here. */
    readonly beforeCommitLive?: (summary: PgSiteReleaseSummary, tx: Queryable) => Promise<void>
  }): Promise<PgSiteReleaseSummary>

  /**
   * @deprecated 仅为兼容 0001–0006 基线测试保留。应用和工作进程请改用 publishSiteReleaseInDb，
   * 不得直接接入旧名入口。发布路径与质检要求见本包 README.md。
   */
  publishApprovedSiteReleaseInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly specJson: Record<string, unknown>
    readonly factCheckJson: Record<string, unknown>
    readonly storagePrefix: string
  }): Promise<PgSiteReleaseSummary>

  /** D1/D2 真实 SQL 询盘幂等落库（UNIQUE(tenant_id, channel, external_ref)）与 RLS 租户隔离列表读取 */
  insertInquiryInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly channel: PgPersistedInquiryRow['channel']
    readonly externalRef: string
    readonly buyerName: string
    readonly buyerEmail: string
    readonly buyerCountry: string | null
    readonly message: string
  }): Promise<{ readonly inquiry: PgPersistedInquiryRow; readonly deduplicated: boolean }>
  listTenantInquiriesFromDb(tenantId: string, userId?: string): Promise<readonly PgPersistedInquiryRow[]>

  /** I3 对接真实 SQL audit_log 只增不改表的 AuditSink，以及租户/平台侧审计查询 */
  readonly sqlAuditSink: AuditSink
  listTenantAuditLogsFromDb(tenantId: string, userId?: string): Promise<readonly { readonly id: string; readonly action: string; readonly actorType: string }[]>
}
