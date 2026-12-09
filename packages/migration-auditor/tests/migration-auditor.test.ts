import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createMigrationAuditor, type Frz04PrerequisiteCheck, type MigrationDirectoryAuditReport } from '../src/index.ts'

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url))
const REAL_MIGRATIONS_DIR = resolve(CURRENT_DIR, '../../db/migrations')

const tempDirs: string[] = []

function createTempMigrationsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'migration-auditor-test-'))
  tempDirs.push(dir)
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, 'utf8')
  }
  return dir
}

function hashDirectorySqlFiles(dir: string): Map<string, string> {
  const hashes = new Map<string, string>()
  const entries = readdirSync(dir).sort()
  for (const entry of entries) {
    const content = readFileSync(join(dir, entry))
    const digest = createHash('sha256').update(content).digest('hex')
    hashes.set(entry, digest)
  }
  return hashes
}

function hasRulingRef(checks: readonly Frz04PrerequisiteCheck[], rulingCode: string): boolean {
  return checks.some((item) => item.rulingRef.includes(rulingCode) || item.id.includes(rulingCode))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('FRZ-04 migration-auditor 真实仓库只读审计', () => {
  // 裁定（FRZ-04 负责人 + 所有者 2026-12-08 批准）：FRZ-04 整合基线为 72 份（7 基线 + 65 业务），后续只增不改迁移（如 0980+）按实际文件数校验且不低于基线
  it('1. 真实迁移目录应包含 >= 72 份脚本（7 份基线 + 其余业务）且分段归类准确', () => {
    const actualTotal = hashDirectorySqlFiles(REAL_MIGRATIONS_DIR).size
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(actualTotal).toBeGreaterThanOrEqual(72)
    expect(report.migrationsDir).toBe(REAL_MIGRATIONS_DIR)
    expect(report.totalFiles).toBe(actualTotal)
    expect(report.baselineFilesCount).toBe(7)
    expect(report.businessFilesCount).toBe(actualTotal - 7)
    expect(report.files).toHaveLength(actualTotal)

    const baselineFiles = report.files.filter((file) => file.segment === 'BASELINE')
    const businessFiles = report.files.filter((file) => file.segment === 'BUSINESS')
    expect(baselineFiles).toHaveLength(7)
    expect(businessFiles).toHaveLength(actualTotal - 7)
    for (const file of baselineFiles) {
      expect(file.numericPrefix).toBeLessThan(100)
    }
    for (const file of businessFiles) {
      expect(file.numericPrefix).toBeGreaterThanOrEqual(100)
    }
  })

  it('2. 审计前后 packages/db/migrations 所有文件 SHA-256 应 100% 保持不变（零字节改动）', () => {
    const beforeHashes = hashDirectorySqlFiles(REAL_MIGRATIONS_DIR)
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)
    const afterHashes = hashDirectorySqlFiles(REAL_MIGRATIONS_DIR)

    expect(afterHashes.size).toBe(beforeHashes.size)
    expect(afterHashes.size).toBeGreaterThanOrEqual(72)
    for (const [fileName, beforeDigest] of beforeHashes.entries()) {
      expect(afterHashes.get(fileName)).toBe(beforeDigest)
    }

    for (const summary of report.files) {
      expect(summary.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(summary.sha256).toBe(beforeHashes.get(summary.fileName))
    }
  })

  it('3. 真实仓库所有新建表均已登记至 table_registry（unregisteredTables 为空且总表数 >= 190）', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(report.unregisteredTables).toEqual([])
    expect(report.totalCreatedTables).toBeGreaterThanOrEqual(190)
  })

  it('4. 真实仓库所有 SECURITY DEFINER 函数均显式带 SET search_path（securityDefinerViolations 为空）', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(report.securityDefinerViolations).toEqual([])
    const analyticsSummary = report.files.find((file) => file.fileName === '0800_g1_analytics.sql')
    expect(analyticsSummary).toBeDefined()
    expect(analyticsSummary?.securityDefinerWithoutSearchPath).toEqual([])
  })

  it('5. 真实仓库 0100..0940 内部不应存在违规提前声明的跨段外键', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(report.prematureCrossDomainForeignKeys).toEqual([])
  })

  it('6. 0154_a6_notification.sql 不再遗留 app_user_id() IS NULL（已收敛为 app_is_program_session()）', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    const notificationFile = report.files.find((file) => file.fileName === '0154_a6_notification.sql')
    expect(notificationFile).toBeDefined()
    expect(notificationFile?.legacyNullUserChecksCount).toBe(0)
  })

  it('7. 真实仓库已消除硬编码 15 种语言列表字面量（hardcodedLocaleLiteralCount === 0）', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(report.hardcodedLocaleLiteralCount).toBe(0)
    const profileFile = report.files.find((file) => file.fileName === '0350_b3_profile.sql')
    const analyticsFile = report.files.find((file) => file.fileName === '0800_g1_analytics.sql')
    expect(profileFile?.hardcodedLocaleListCount).toBe(0)
    expect(analyticsFile?.hardcodedLocaleListCount).toBe(0)
  })

  it('8. frz04Prerequisites 全部 9/9 项均已在 SQL 中满足（pendingChecks 为空）', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    expect(report.frz04Prerequisites).toHaveLength(9)
    expect(hasRulingRef(report.frz04Prerequisites, 'R-035')).toBe(true)
    expect(hasRulingRef(report.frz04Prerequisites, 'R-051')).toBe(true)
    expect(hasRulingRef(report.frz04Prerequisites, 'R-094')).toBe(true)
    expect(hasRulingRef(report.frz04Prerequisites, 'R-123')).toBe(true)
    expect(hasRulingRef(report.frz04Prerequisites, 'R-131')).toBe(true)

    const priceTierCheck = report.frz04Prerequisites.find((item) => item.targetFile === '0330_b4_products.sql' || item.description.includes('price_tier'))
    expect(priceTierCheck).toBeDefined()
    expect(priceTierCheck?.alreadyPresentInSql).toBe(true)

    const pendingChecks = report.frz04Prerequisites.filter((item) => !item.alreadyPresentInSql)
    expect(pendingChecks).toEqual([])
  })

  it('9. 准确识别只增不改表（0151_a5_wallet_ledger.sql 与 0900_i3_audit_log.sql）与 RLS 保护表', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)

    const walletFile = report.files.find((file) => file.fileName === '0151_a5_wallet_ledger.sql')
    const auditFile = report.files.find((file) => file.fileName === '0900_i3_audit_log.sql')
    expect(walletFile?.appendOnlyRevokedTables).toEqual(expect.arrayContaining(['wallet_ledger', 'credit_grant', 'usage_charge']))
    expect(auditFile?.appendOnlyRevokedTables).toEqual(expect.arrayContaining(['audit_log', 'audit_digest']))

    const totalRlsCount = report.files.reduce((acc, file) => acc + file.rlsEnabledTables.length, 0)
    expect(totalRlsCount).toBeGreaterThan(0)
  })

  it('10. 真实目录 report 经 formatAuditMarkdown 应输出结构化中文 Markdown 表格与核验结论', () => {
    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(REAL_MIGRATIONS_DIR)
    const markdown = auditor.formatAuditMarkdown(report)

    expect(markdown).toContain('#')
    expect(markdown).toContain('|')
    expect(markdown).toMatch(/\|[\s:-]+\|/)
    expect(markdown).toContain(String(report.totalFiles))
    expect(markdown).toContain(String(report.businessFilesCount))
    expect(markdown).toContain('R-131')
    expect(markdown).toMatch(/结论|核验|审计/)
  })
})

describe('FRZ-04 migration-auditor 合成临时目录违规拦截', () => {
  it('11. 漏登记 table_registry 的建表应精确列入 unregisteredTables', () => {
    const dir = createTempMigrationsDir({
      '0001_init.sql': [
        'CREATE TABLE table_registry (table_name text PRIMARY KEY, kind text, module text, append_only boolean, public_read boolean, note text);',
        'CREATE TABLE tenant (id uuid PRIMARY KEY);',
        "INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES ('tenant', 'TENANT', 'BASE', false, false, 'ok');",
      ].join('\n'),
      '0300_b1_intake.sql': [
        'CREATE TABLE source_file (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id));',
        'CREATE TABLE unregistered_temp_doc (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id));',
        "INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES ('source_file', 'TENANT', 'B1', false, false, 'registered');",
      ].join('\n'),
    })

    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(dir)

    expect(report.unregisteredTables).toEqual(['unregistered_temp_doc'])
    const intakeSummary = report.files.find((file) => file.fileName === '0300_b1_intake.sql')
    expect(intakeSummary?.createdTables).toEqual(expect.arrayContaining(['source_file', 'unregistered_temp_doc']))
    expect(intakeSummary?.registeredTables).toContain('source_file')
    expect(intakeSummary?.registeredTables).not.toContain('unregistered_temp_doc')
  })

  it('12. 写有 SECURITY DEFINER 但缺失 SET search_path 的函数应列入 securityDefinerViolations', () => {
    const dir = createTempMigrationsDir({
      '0001_init.sql': 'CREATE TABLE table_registry (table_name text PRIMARY KEY);',
      '0800_g1_analytics.sql': [
        'CREATE FUNCTION safe_maintenance() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN END $$;',
        'CREATE FUNCTION unsafe_definer_fn(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN END $$;',
      ].join('\n'),
    })

    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(dir)

    expect(report.securityDefinerViolations.length).toBe(1)
    expect(report.securityDefinerViolations[0]).toContain('unsafe_definer_fn')
    const analyticsSummary = report.files.find((file) => file.fileName === '0800_g1_analytics.sql')
    expect(analyticsSummary?.securityDefinerWithoutSearchPath).toHaveLength(1)
    expect(analyticsSummary?.securityDefinerWithoutSearchPath[0]).toContain('unsafe_definer_fn')
  })

  it('13. 在 0300_*.sql 中直接 REFERENCES quote(id) 跨段引用 0610 的表应列入 prematureCrossDomainForeignKeys', () => {
    const dir = createTempMigrationsDir({
      '0001_init.sql': [
        'CREATE TABLE table_registry (table_name text PRIMARY KEY);',
        'CREATE TABLE tenant (id uuid PRIMARY KEY);',
        "INSERT INTO table_registry (table_name) VALUES ('tenant');",
      ].join('\n'),
      '0300_b1_intake.sql': [
        'CREATE TABLE intake_item (',
        '  id uuid PRIMARY KEY,',
        '  tenant_id uuid NOT NULL REFERENCES tenant(id),',
        '  quote_id uuid REFERENCES quote(id)',
        ');',
        "INSERT INTO table_registry (table_name) VALUES ('intake_item');",
      ].join('\n'),
      '0610_e1_quote.sql': [
        'CREATE TABLE quote (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id));',
        "INSERT INTO table_registry (table_name) VALUES ('quote');",
      ].join('\n'),
    })

    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(dir)

    expect(report.prematureCrossDomainForeignKeys.length).toBeGreaterThanOrEqual(1)
    const hit = report.prematureCrossDomainForeignKeys.find((entry) => entry.includes('quote'))
    expect(hit).toBeDefined()
    expect(report.prematureCrossDomainForeignKeys.some((entry) => entry.includes('tenant'))).toBe(false)
  })

  it('14. 合成目录应精确统计 app_user_id() IS NULL 与硬编码 15 语言数组，并忽略非 .sql 文件', () => {
    const dir = createTempMigrationsDir({
      'README.md': '# ignore me\napp_user_id() IS NULL',
      '0001_init.sql': 'CREATE TABLE table_registry (table_name text PRIMARY KEY);',
      '0154_a6_notification.sql': [
        'CREATE POLICY p1 ON notification FOR SELECT USING (app_user_id() IS NULL OR user_id = app_user_id());',
        'CREATE POLICY p2 ON notification FOR UPDATE USING (app_user_id() IS NULL OR user_id = app_user_id());',
      ].join('\n'),
      '0350_b3_profile.sql': [
        "ALTER TABLE company_profile ADD COLUMN names jsonb CHECK (b_locale_map_ok(names, ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko']));",
      ].join('\n'),
    })

    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(dir)

    expect(report.totalFiles).toBe(3)
    expect(report.baselineFilesCount).toBe(1)
    expect(report.businessFilesCount).toBe(2)
    expect(report.legacyAppUserNullCount).toBe(2)
    expect(report.hardcodedLocaleLiteralCount).toBe(1)
  })

  it('15. 合成目录应正确抽取 appendOnlyRevokedTables、rlsEnabledTables 与 rlsForcedTables', () => {
    const dir = createTempMigrationsDir({
      '0001_init.sql': 'CREATE TABLE table_registry (table_name text PRIMARY KEY);',
      '0900_i3_audit_log.sql': [
        'CREATE TABLE custom_ledger (id uuid PRIMARY KEY);',
        'ALTER TABLE custom_ledger ENABLE ROW LEVEL SECURITY;',
        'ALTER TABLE custom_ledger FORCE ROW LEVEL SECURITY;',
        'REVOKE UPDATE, DELETE ON custom_ledger FROM app_user;',
        'CREATE TABLE second_log (id uuid PRIMARY KEY);',
        "SELECT app_make_append_only('second_log');",
        "INSERT INTO table_registry (table_name) VALUES ('custom_ledger'), ('second_log');",
      ].join('\n'),
    })

    const auditor = createMigrationAuditor()
    const report = auditor.auditMigrationsDirectory(dir)
    const fileSummary = report.files.find((file) => file.fileName === '0900_i3_audit_log.sql')

    expect(fileSummary?.rlsEnabledTables).toContain('custom_ledger')
    expect(fileSummary?.rlsForcedTables).toContain('custom_ledger')
    expect(fileSummary?.appendOnlyRevokedTables).toEqual(expect.arrayContaining(['custom_ledger', 'second_log']))
  })

  it('16. formatAuditMarkdown 应针对违规报告输出包含违规明细表格与阻断/告警提示的中文 Markdown', () => {
    const sampleReport: MigrationDirectoryAuditReport = {
      migrationsDir: '/tmp/synthetic-migrations',
      totalFiles: 3,
      baselineFilesCount: 1,
      businessFilesCount: 2,
      totalCreatedTables: 3,
      unregisteredTables: ['ghost_table'],
      securityDefinerViolations: ['0800_g1_analytics.sql: unsafe_definer_fn'],
      prematureCrossDomainForeignKeys: ['0300_b1_intake.sql: intake_item -> quote'],
      legacyAppUserNullCount: 4,
      hardcodedLocaleLiteralCount: 2,
      frz04Prerequisites: [
        {
          id: 'R-131-price-tier',
          targetFile: '0330_b4_products.sql',
          rulingRef: 'R-131',
          description: 'price_tier UNIQUE (tenant_id, product_id, id)',
          alreadyPresentInSql: true,
        },
        {
          id: 'R-123-quote',
          targetFile: '0610_e1_quote.sql',
          rulingRef: 'R-123',
          description: 'quote UNIQUE (tenant_id, id, payout_account_id)',
          alreadyPresentInSql: false,
        },
      ],
      files: [],
    }

    const auditor = createMigrationAuditor()
    const markdown = auditor.formatAuditMarkdown(sampleReport)

    expect(markdown).toContain('ghost_table')
    expect(markdown).toContain('unsafe_definer_fn')
    expect(markdown).toContain('quote')
    expect(markdown).toContain('R-131')
    expect(markdown).toContain('R-123')
    expect(markdown).toMatch(/\|[\s:-]+\|/)
    expect(markdown).toMatch(/未登记|违规|不通过|需修复|失败/)
  })
})
