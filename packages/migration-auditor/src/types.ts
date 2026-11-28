// FRZ-04 数据库迁移只读静态审计器契约（严禁修改 packages/db/migrations/* 任何字节，纯静态解析与整合核验）。

export interface SqlMigrationFileSummary {
  readonly fileName: string
  readonly numericPrefix: number
  readonly segment: 'BASELINE' | 'BUSINESS'
  readonly sha256: string
  readonly createdTables: readonly string[]
  readonly registeredTables: readonly string[]
  readonly rlsEnabledTables: readonly string[]
  readonly rlsForcedTables: readonly string[]
  readonly appendOnlyRevokedTables: readonly string[]
  readonly legacyNullUserChecksCount: number
  readonly hardcodedLocaleListCount: number
  readonly securityDefinerWithoutSearchPath: readonly string[]
}

export interface Frz04PrerequisiteCheck {
  readonly id: string
  readonly targetFile: string
  readonly rulingRef: string
  readonly description: string
  readonly alreadyPresentInSql: boolean
}

export interface MigrationDirectoryAuditReport {
  readonly migrationsDir: string
  readonly totalFiles: number
  readonly baselineFilesCount: number
  readonly businessFilesCount: number
  readonly totalCreatedTables: number
  readonly unregisteredTables: readonly string[]
  readonly securityDefinerViolations: readonly string[]
  /** 0100..0940 内部违规提前声明的跨段外键（应保持为 0，统一留给 0950） */
  readonly prematureCrossDomainForeignKeys: readonly string[]
  readonly legacyAppUserNullCount: number
  readonly hardcodedLocaleLiteralCount: number
  readonly frz04Prerequisites: readonly Frz04PrerequisiteCheck[]
  readonly files: readonly SqlMigrationFileSummary[]
}

export interface MigrationAuditor {
  auditMigrationsDirectory(migrationsDir: string): MigrationDirectoryAuditReport
  formatAuditMarkdown(report: MigrationDirectoryAuditReport): string
}
