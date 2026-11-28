import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Frz04PrerequisiteCheck, MigrationAuditor, MigrationDirectoryAuditReport, SqlMigrationFileSummary } from './types.ts'

interface ParsedFileInternal {
  readonly summary: SqlMigrationFileSummary
  readonly commentStrippedSql: string
  readonly foreignKeyEdges: readonly { readonly sourceTable: string; readonly targetTable: string }[]
}

interface PrerequisiteRule {
  readonly id: string
  readonly targetFile: string
  readonly rulingRef: string
  readonly description: string
  readonly check: (sql: string) => boolean
}

const FRZ04_PREREQUISITE_RULES: readonly PrerequisiteRule[] = [
  {
    id: 'R-035-staff-is-system',
    targetFile: '0100_a_tenant_staff.sql',
    rulingRef: 'R-035',
    description: 'staff_account.is_system 系统员工账号标识列',
    check: (sql) => /\bis_system\b/i.test(sql),
  },
  {
    id: 'R-053-tenant-closed-at',
    targetFile: '0100_a_tenant_staff.sql',
    rulingRef: 'R-053',
    description: 'tenant.closed_at 与墓碑清理时间戳列',
    check: (sql) => /\bclosed_at\b/i.test(sql),
  },
  {
    id: 'R-059-tenant-time-zone',
    targetFile: '0100_a_tenant_staff.sql',
    rulingRef: 'R-059',
    description: 'tenant.time_zone 租户时区列',
    check: (sql) => /\btime_zone\b/i.test(sql),
  },
  {
    id: 'R-094-tenant-industry-nullable',
    targetFile: '0100_a_tenant_staff.sql',
    rulingRef: 'R-094',
    description: 'tenant.industry_pack 与 industry_pack_version 可空成对约束',
    check: (sql) => /industry_pack\s+DROP\s+NOT\s+NULL/i.test(sql) || /status\s*=\s*'ONBOARDING'\s+OR\s+industry_pack\s+IS\s+NOT\s+NULL/i.test(sql),
  },
  {
    id: 'R-051-channel-account-web-form',
    targetFile: '0146_d5_channel_account.sql',
    rulingRef: 'R-051',
    description: 'channel_account 增加 WEB_FORM 与 UNIQUE (tenant_id, id, channel)',
    check: (sql) => /\bWEB_FORM\b/.test(sql) && /UNIQUE\s*\(\s*tenant_id\s*,\s*id\s*,\s*channel\s*\)/i.test(sql),
  },
  {
    id: 'R-094-pack-version-code',
    targetFile: '0310_b6_industry_pack.sql',
    rulingRef: 'R-094',
    description: 'pack_version.pack_code 列与 UNIQUE (pack_code, version)',
    check: (sql) => /\bpack_code\b/i.test(sql) && /UNIQUE\s*\(\s*pack_code\s*,\s*version\s*\)/i.test(sql),
  },
  {
    id: 'R-131-asset-sha256-uq',
    targetFile: '0320_b5_assets.sql',
    rulingRef: 'R-131',
    description: 'asset UNIQUE (tenant_id, id, sha256) 组合唯一约束',
    check: (sql) => /UNIQUE\s*\(\s*tenant_id\s*,\s*id\s*,\s*sha256\s*\)/i.test(sql),
  },
  {
    id: 'R-131-price-tier-uq',
    targetFile: '0330_b4_products.sql',
    rulingRef: 'R-131',
    description: 'price_tier UNIQUE (tenant_id, product_id, id) 组合唯一约束',
    check: (sql) => /UNIQUE\s*\(\s*tenant_id\s*,\s*product_id\s*,\s*id\s*\)/i.test(sql),
  },
  {
    id: 'R-123-quote-payout-uq',
    targetFile: '0610_e1_quote.sql',
    rulingRef: 'R-123',
    description: 'quote UNIQUE (tenant_id, id, payout_account_id) 组合唯一约束',
    check: (sql) => /UNIQUE\s*\(\s*tenant_id\s*,\s*id\s*,\s*payout_account_id\s*\)/i.test(sql),
  },
]

function uniqueStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

function matchDollarTagAt(sql: string, index: number): string | null {
  if (sql[index] !== '$') {
    return null
  }
  if (sql[index + 1] === '$') {
    return '$$'
  }
  const rest = sql.slice(index)
  const tagMatch = /^\$[a-zA-Z_][a-zA-Z0-9_]*\$/.exec(rest)
  return tagMatch ? tagMatch[0] : null
}

/**
 * 剥离 SQL 单行注释（-- ...）与支持嵌套的块注释（/* ... *\/），完整保留单引号字符串字面量。
 */
function stripSqlComments(rawSql: string): string {
  let out = ''
  let i = 0
  const len = rawSql.length

  while (i < len) {
    const ch = rawSql[i]
    const next = rawSql[i + 1]

    if (ch === '-' && next === '-') {
      i += 2
      while (i < len && rawSql[i] !== '\n') {
        i++
      }
      continue
    }

    if (ch === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < len && depth > 0) {
        if (rawSql[i] === '/' && rawSql[i + 1] === '*') {
          depth++
          i += 2
        } else if (rawSql[i] === '*' && rawSql[i + 1] === '/') {
          depth--
          i += 2
        } else {
          i++
        }
      }
      out += ' '
      continue
    }

    if (ch === "'") {
      const start = i
      i++
      while (i < len) {
        if (rawSql[i] === "'" && rawSql[i + 1] === "'") {
          i += 2
          continue
        }
        if (rawSql[i] === "'") {
          i++
          break
        }
        i++
      }
      out += rawSql.slice(start, i)
      continue
    }

    out += ch
    i++
  }

  return out
}

/**
 * 按顶层分号切分语句（忽略单引号字面量与 $tag$...$tag$ 块内部的分号）。
 */
function splitTopLevelStatements(cleanSql: string): string[] {
  const statements: string[] = []
  let start = 0
  let i = 0
  const len = cleanSql.length

  while (i < len) {
    const ch = cleanSql[i]

    if (ch === "'") {
      i++
      while (i < len) {
        if (cleanSql[i] === "'" && cleanSql[i + 1] === "'") {
          i += 2
          continue
        }
        if (cleanSql[i] === "'") {
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === '$') {
      const tag = matchDollarTagAt(cleanSql, i)
      if (tag !== null) {
        const closeIdx = cleanSql.indexOf(tag, i + tag.length)
        if (closeIdx !== -1) {
          i = closeIdx + tag.length
          continue
        }
      }
    }

    if (ch === ';') {
      const stmt = cleanSql.slice(start, i).trim()
      if (stmt.length > 0) {
        statements.push(stmt)
      }
      start = i + 1
    }

    i++
  }

  const trailing = cleanSql.slice(start).trim()
  if (trailing.length > 0) {
    statements.push(trailing)
  }

  return statements
}

/**
 * 移除语句中的单引号字面量与 $tag$...$tag$ 函数体，仅保留纯 DDL 骨架用于结构关键字匹配。
 */
function stripLiteralsAndDollarBodies(statement: string): string {
  let out = ''
  let i = 0
  const len = statement.length

  while (i < len) {
    const ch = statement[i]

    if (ch === "'") {
      out += "''"
      i++
      while (i < len) {
        if (statement[i] === "'" && statement[i + 1] === "'") {
          i += 2
          continue
        }
        if (statement[i] === "'") {
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === '$') {
      const tag = matchDollarTagAt(statement, i)
      if (tag !== null) {
        const closeIdx = statement.indexOf(tag, i + tag.length)
        if (closeIdx !== -1) {
          out += ' '
          i = closeIdx + tag.length
          continue
        }
      }
    }

    out += ch
    i++
  }

  return out
}

/**
 * 从 INSERT INTO table_registry (...) VALUES (...), (...) 语句中提取登记的表名。
 */
function extractRegisteredTablesFromInsert(statement: string): string[] {
  const headerMatch = /^\s*INSERT\s+INTO\s+table_registry\b([\s\S]*?)\bVALUES\b([\s\S]*)$/i.exec(statement)
  if (!headerMatch) {
    return []
  }

  const colSpec = headerMatch[1] ?? ''
  const valuesPart = headerMatch[2] ?? ''

  let tableNameColIndex = 0
  const colListMatch = /\(([^)]+)\)/.exec(colSpec)
  if (colListMatch?.[1]) {
    const cols = colListMatch[1].split(',').map((c) => c.trim().toLowerCase())
    const foundIdx = cols.indexOf('table_name')
    if (foundIdx >= 0) {
      tableNameColIndex = foundIdx
    }
  }

  const names: string[] = []
  let depth = 0
  let currentCol = 0
  let capturedForTuple = false
  let i = 0
  const len = valuesPart.length

  while (i < len) {
    const ch = valuesPart[i]

    if (ch === "'") {
      const literalStart = i + 1
      i++
      let literal = ''
      while (i < len) {
        if (valuesPart[i] === "'" && valuesPart[i + 1] === "'") {
          literal += "'"
          i += 2
          continue
        }
        if (valuesPart[i] === "'") {
          i++
          break
        }
        literal += valuesPart[i]
        i++
      }
      if (depth === 1 && currentCol === tableNameColIndex && !capturedForTuple && literalStart > 0) {
        const trimmed = literal.trim().toLowerCase()
        if (/^[a-z_][a-z0-9_]*$/.test(trimmed)) {
          names.push(trimmed)
          capturedForTuple = true
        }
      }
      continue
    }

    if (ch === '(') {
      depth++
      if (depth === 1) {
        currentCol = 0
        capturedForTuple = false
      }
    } else if (ch === ')') {
      if (depth > 0) {
        depth--
      }
    } else if (ch === ',' && depth === 1) {
      currentCol++
    }

    i++
  }

  return names
}

function parseNumericPrefix(fileName: string): number {
  const match = /^(\d+)/.exec(fileName)
  if (!match?.[1]) {
    return 0
  }
  return Number.parseInt(match[1], 10)
}

function parseSingleSqlFile(fileName: string, rawBuffer: Buffer): ParsedFileInternal {
  const sha256 = createHash('sha256').update(rawBuffer).digest('hex')
  const numericPrefix = parseNumericPrefix(fileName)
  const segment: 'BASELINE' | 'BUSINESS' = numericPrefix < 100 ? 'BASELINE' : 'BUSINESS'
  const rawSql = rawBuffer.toString('utf8')
  const commentStrippedSql = stripSqlComments(rawSql)
  const statements = splitTopLevelStatements(commentStrippedSql)

  const createdTables: string[] = []
  const registeredTables: string[] = []
  const rlsEnabledTables: string[] = []
  const rlsForcedTables: string[] = []
  const appendOnlyRevokedTables: string[] = []
  const securityDefinerWithoutSearchPath: string[] = []
  const foreignKeyEdges: { readonly sourceTable: string; readonly targetTable: string }[] = []

  for (const stmt of statements) {
    const ddlSkeleton = stripLiteralsAndDollarBodies(stmt)

    // 1. CREATE TABLE [IF NOT EXISTS] <name>（排除分区子表 PARTITION OF）
    const createTableMatch = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\b(?!\s+PARTITION\s+OF\b)/i.exec(ddlSkeleton)
    if (createTableMatch?.[1]) {
      const tblName = createTableMatch[1].toLowerCase()
      createdTables.push(tblName)
      for (const refMatch of ddlSkeleton.matchAll(/\bREFERENCES\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/gi)) {
        if (refMatch[1]) {
          foreignKeyEdges.push({ sourceTable: tblName, targetTable: refMatch[1].toLowerCase() })
        }
      }
    }

    // 2. ALTER TABLE ... ENABLE / FORCE ROW LEVEL SECURITY 与外键引用
    const alterTableMatch = /^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\b/i.exec(ddlSkeleton)
    if (alterTableMatch?.[1]) {
      const targetTbl = alterTableMatch[1].toLowerCase()
      if (/\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(ddlSkeleton)) {
        rlsEnabledTables.push(targetTbl)
      }
      if (/\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(ddlSkeleton)) {
        rlsForcedTables.push(targetTbl)
      }
      for (const refMatch of ddlSkeleton.matchAll(/\bREFERENCES\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/gi)) {
        if (refMatch[1]) {
          foreignKeyEdges.push({ sourceTable: targetTbl, targetTable: refMatch[1].toLowerCase() })
        }
      }
    }

    // 3. DO $$ ... FOREACH t IN ARRAY ARRAY[...] LOOP ... ENABLE / FORCE ROW LEVEL SECURITY
    if (/^\s*DO\b/i.test(stmt) && /\bFOREACH\b/i.test(stmt)) {
      const arrayBlockMatch = /\bFOREACH\s+[a-zA-Z_][a-zA-Z0-9_]*\s+IN\s+ARRAY\s+ARRAY\s*\[([\s\S]*?)\]\s*LOOP\b/i.exec(stmt)
      if (arrayBlockMatch?.[1]) {
        const hasEnable = /\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(stmt)
        const hasForce = /\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(stmt)
        if (hasEnable || hasForce) {
          for (const itemMatch of arrayBlockMatch[1].matchAll(/'([a-zA-Z_][a-zA-Z0-9_]*)'/g)) {
            const tbl = itemMatch[1]?.toLowerCase()
            if (tbl) {
              if (hasEnable) {
                rlsEnabledTables.push(tbl)
              }
              if (hasForce) {
                rlsForcedTables.push(tbl)
              }
            }
          }
        }
      }
    }

    // 4. 统一保护辅助函数调用：app_secure_tenant_table / app_secure_platform_table / app_make_append_only
    if (!/^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i.test(ddlSkeleton)) {
      for (const secMatch of stmt.matchAll(/\bapp_secure_(?:tenant|platform)_table\s*\(\s*'([a-zA-Z_][a-zA-Z0-9_]*)'/gi)) {
        if (secMatch[1]) {
          const tbl = secMatch[1].toLowerCase()
          rlsEnabledTables.push(tbl)
          rlsForcedTables.push(tbl)
        }
      }
      for (const appendMatch of stmt.matchAll(/\bapp_make_append_only\s*\(\s*'([a-zA-Z_][a-zA-Z0-9_]*)'/gi)) {
        if (appendMatch[1]) {
          appendOnlyRevokedTables.push(appendMatch[1].toLowerCase())
        }
      }
    }

    // 5. 直接 REVOKE UPDATE, DELETE ON [TABLE] <tables> FROM <roles>
    const revokeMatch = /^\s*REVOKE\s+([\s\S]+?)\s+ON\s+(?:TABLE\s+)?([\s\S]+?)\s+FROM\b/i.exec(ddlSkeleton)
    if (revokeMatch?.[1] && revokeMatch[2]) {
      const privs = revokeMatch[1]
      const targetObjSpec = revokeMatch[2]
      const isFunctionOrSchema = /\b(?:FUNCTION|SCHEMA|SEQUENCE|TYPE)\b/i.test(privs) || /\b(?:FUNCTION|SCHEMA|SEQUENCE|TYPE)\b/i.test(targetObjSpec)
      if (!isFunctionOrSchema && /\bUPDATE\b/i.test(privs) && /\bDELETE\b/i.test(privs) && !/\bINSERT\b/i.test(privs) && !/\bALL\b/i.test(privs)) {
        for (const rawTbl of targetObjSpec.split(',')) {
          const cleaned = rawTbl.trim().toLowerCase()
          if (/^[a-z_][a-z0-9_]*$/.test(cleaned)) {
            appendOnlyRevokedTables.push(cleaned)
          }
        }
      }
    }

    // 6. INSERT INTO table_registry
    if (/^\s*INSERT\s+INTO\s+table_registry\b/i.test(ddlSkeleton)) {
      registeredTables.push(...extractRegisteredTablesFromInsert(stmt))
    }

    // 7. CREATE [OR REPLACE] FUNCTION ... SECURITY DEFINER 缺省 SET search_path 检测
    const fnMatch = /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([a-zA-Z_][a-zA-Z0-9_.]*)/i.exec(ddlSkeleton)
    if (fnMatch?.[1]) {
      const fnName = fnMatch[1]
      if (/\bSECURITY\s+DEFINER\b/i.test(ddlSkeleton) && !/\bSET\s+search_path\b/i.test(ddlSkeleton)) {
        securityDefinerWithoutSearchPath.push(fnName)
      }
    }
  }

  // 8. 统计 app_user_id() IS NULL 遗留检查次数
  const legacyNullMatches = [...commentStrippedSql.matchAll(/\bapp_user_id\s*\(\s*\)\s+IS\s+NULL\b/gi)]
  const legacyNullUserChecksCount = legacyNullMatches.length

  // 9. 统计硬编码 15 种站点语言列表字面量次数（覆盖 ARRAY[...] 与 IN (...) 写法）
  const localeListPattern = /(?:ARRAY\s*\[[^\]]*|\([^)]*)'zh-CN'[^\])]*'zh-TW'[^\])]*'vi'[^\])]*'ko'[^\])]*[\])]/g
  const hardcodedLocaleMatches = [...commentStrippedSql.matchAll(localeListPattern)]
  const hardcodedLocaleListCount = hardcodedLocaleMatches.length

  return {
    summary: {
      fileName,
      numericPrefix,
      segment,
      sha256,
      createdTables: uniqueStrings(createdTables),
      registeredTables: uniqueStrings(registeredTables),
      rlsEnabledTables: uniqueStrings(rlsEnabledTables),
      rlsForcedTables: uniqueStrings(rlsForcedTables),
      appendOnlyRevokedTables: uniqueStrings(appendOnlyRevokedTables),
      legacyNullUserChecksCount,
      hardcodedLocaleListCount,
      securityDefinerWithoutSearchPath: uniqueStrings(securityDefinerWithoutSearchPath),
    },
    commentStrippedSql,
    foreignKeyEdges,
  }
}

export function createMigrationAuditor(): MigrationAuditor {
  return {
    auditMigrationsDirectory(migrationsDir: string): MigrationDirectoryAuditReport {
      const sqlFileNames = readdirSync(migrationsDir)
        .filter((entry) => entry.endsWith('.sql'))
        .sort()

      const parsedFiles = sqlFileNames.map((fileName) => {
        const rawBuffer = readFileSync(join(migrationsDir, fileName))
        return parseSingleSqlFile(fileName, rawBuffer)
      })

      const summaries = parsedFiles.map((item) => item.summary)
      const baselineFilesCount = summaries.filter((item) => item.segment === 'BASELINE').length
      const businessFilesCount = summaries.filter((item) => item.segment === 'BUSINESS').length

      const allCreatedTables: string[] = []
      const allRegisteredSet = new Set<string>()
      const tableOriginPrefix = new Map<string, number>()
      const sqlByFileName = new Map<string, string>()

      for (const parsed of parsedFiles) {
        sqlByFileName.set(parsed.summary.fileName, parsed.commentStrippedSql)
        for (const tbl of parsed.summary.createdTables) {
          allCreatedTables.push(tbl)
          if (!tableOriginPrefix.has(tbl)) {
            tableOriginPrefix.set(tbl, parsed.summary.numericPrefix)
          }
        }
        for (const regTbl of parsed.summary.registeredTables) {
          allRegisteredSet.add(regTbl)
        }
      }

      const uniqueCreatedTables = uniqueStrings(allCreatedTables)
      const unregisteredTables = uniqueCreatedTables.filter((tbl) => tbl !== 'table_registry' && !allRegisteredSet.has(tbl))

      const securityDefinerViolations: string[] = []
      for (const summary of summaries) {
        for (const fnName of summary.securityDefinerWithoutSearchPath) {
          securityDefinerViolations.push(`${summary.fileName}: ${fnName}`)
        }
      }

      const prematureCrossDomainForeignKeys: string[] = []
      for (const parsed of parsedFiles) {
        const { fileName, numericPrefix } = parsed.summary
        if (numericPrefix < 100 || numericPrefix >= 950) {
          continue
        }
        const sourceBand = Math.floor(numericPrefix / 100)
        for (const edge of parsed.foreignKeyEdges) {
          const targetOriginPrefix = tableOriginPrefix.get(edge.targetTable)
          if (targetOriginPrefix !== undefined && targetOriginPrefix >= 100) {
            const targetBand = Math.floor(targetOriginPrefix / 100)
            if (targetBand !== sourceBand) {
              prematureCrossDomainForeignKeys.push(`${fileName}: ${edge.sourceTable} -> ${edge.targetTable}`)
            }
          }
        }
      }

      const legacyAppUserNullCount = summaries.reduce((sum, item) => sum + item.legacyNullUserChecksCount, 0)
      const hardcodedLocaleLiteralCount = summaries.reduce((sum, item) => sum + item.hardcodedLocaleListCount, 0)

      const frz04Prerequisites: Frz04PrerequisiteCheck[] = FRZ04_PREREQUISITE_RULES.map((rule) => {
        const targetSql = sqlByFileName.get(rule.targetFile) ?? ''
        return {
          id: rule.id,
          targetFile: rule.targetFile,
          rulingRef: rule.rulingRef,
          description: rule.description,
          alreadyPresentInSql: targetSql.length > 0 ? rule.check(targetSql) : false,
        }
      })

      return {
        migrationsDir,
        totalFiles: summaries.length,
        baselineFilesCount,
        businessFilesCount,
        totalCreatedTables: uniqueCreatedTables.length,
        unregisteredTables,
        securityDefinerViolations,
        prematureCrossDomainForeignKeys: uniqueStrings(prematureCrossDomainForeignKeys),
        legacyAppUserNullCount,
        hardcodedLocaleLiteralCount,
        frz04Prerequisites,
        files: summaries,
      }
    },

    formatAuditMarkdown(report: MigrationDirectoryAuditReport): string {
      const hasViolations =
        report.unregisteredTables.length > 0 || report.securityDefinerViolations.length > 0 || report.prematureCrossDomainForeignKeys.length > 0

      const satisfiedPrereqs = report.frz04Prerequisites.filter((item) => item.alreadyPresentInSql).length
      const lines: string[] = [
        '# FRZ-04 数据库迁移只读静态审计报告',
        '',
        `- 扫描目录：\`${report.migrationsDir}\``,
        `- 核验状态：${hasViolations ? '**不通过（存在阻断级违规，需修复）**' : '**基线核验正常（零阻断违规）**'}`,
        '',
        '## 一、总体核验汇总',
        '',
        '| 审计指标 | 统计值 | 核验状态 |',
        '| --- | ---: | --- |',
        `| 迁移脚本总数 | ${report.totalFiles} | 已扫描 |`,
        `| 基线段脚本数（< 0100） | ${report.baselineFilesCount} | 基线段 |`,
        `| 业务段脚本数（>= 0100） | ${report.businessFilesCount} | 业务段 |`,
        `| 新建数据表总数 | ${report.totalCreatedTables} | 已统计 |`,
        `| 未登记 table_registry 表数 | ${report.unregisteredTables.length} | ${report.unregisteredTables.length === 0 ? '合规' : '未登记违规（需修复）'} |`,
        `| SECURITY DEFINER 缺 search_path 数 | ${report.securityDefinerViolations.length} | ${report.securityDefinerViolations.length === 0 ? '合规' : '安全违规（需修复）'} |`,
        `| 0100..0940 提前跨段外键数 | ${report.prematureCrossDomainForeignKeys.length} | ${report.prematureCrossDomainForeignKeys.length === 0 ? '合规' : '跨段违规（需修复）'} |`,
        `| app_user_id() IS NULL 遗留数 | ${report.legacyAppUserNullCount} | 待整合收敛（R-035） |`,
        `| 硬编码 15 语言列表字面量数 | ${report.hardcodedLocaleLiteralCount} | 待整合收敛（0007） |`,
        `| FRZ-04 前置条件满足度 | ${satisfiedPrereqs} / ${report.frz04Prerequisites.length} | 待整合补齐 |`,
        '',
        '## 二、FRZ-04 前置条件核验表',
        '',
        '| 检查编号 | 裁定引用 | 目标迁移文件 | 前置要求说明 | 当前状态 |',
        '| --- | --- | --- | --- | --- |',
      ]

      for (const item of report.frz04Prerequisites) {
        lines.push(`| ${item.id} | ${item.rulingRef} | \`${item.targetFile}\` | ${item.description} | ${item.alreadyPresentInSql ? '已具备' : '待补齐'} |`)
      }

      lines.push('', '## 三、阻断级违规明细', '')

      if (!hasViolations) {
        lines.push('当前迁移目录未检出漏登记表、`SECURITY DEFINER` 搜索路径缺失或提前声明的跨段外键。')
      } else {
        lines.push('| 违规类别 | 违规详情 | 处置要求 |')
        lines.push('| --- | --- | --- |')
        for (const tbl of report.unregisteredTables) {
          lines.push(`| 未登记数据表 | \`${tbl}\` | 必须在同迁移脚本 \`table_registry\` 补齐登记（需修复） |`)
        }
        for (const fnViolation of report.securityDefinerViolations) {
          lines.push(`| SECURITY DEFINER 违规 | \`${fnViolation}\` | 必须显式声明 \`SET search_path = public, pg_temp\`（需修复） |`)
        }
        for (const fkViolation of report.prematureCrossDomainForeignKeys) {
          lines.push(`| 跨段外键违规 | \`${fkViolation}\` | 跨百位段外键禁止提前声明，须移入 \`0950_cross_domain_fks.sql\`（需修复） |`)
        }
      }

      lines.push('', '## 四、审计核验结论', '')
      if (hasViolations) {
        lines.push('核验结论：**不通过**。检测到未登记数据表、函数安全定义违规或跨段外键违规，阻断合入，请按上表明细逐项修复后重新执行静态审计。')
      } else {
        lines.push(
          '核验结论：**静态防线核验正常**。全部新建表均已登记至 `table_registry`，`SECURITY DEFINER` 函数均已固定 `search_path`，业务段内部零违规跨段外键；后续进入 FRZ-04 整合阶段时按前置表补齐待补项即可。',
        )
      }

      return lines.join('\n')
    },
  }
}
