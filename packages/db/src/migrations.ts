// 迁移器：按文件名顺序应用 migrations/*.sql。每个文件连同登记记录在同一个事务里，
// 要么整个生效，要么整个回滚。已应用的文件不许修改（按内容哈希核对）。
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Driver } from './driver.ts'

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')

export interface MigrationFile {
  name: string
  sha256: string
  sql: string
}
export interface MigrationStatus {
  applied: { name: string; sha256: string; applied_at: string }[]
  pending: string[]
  /** 已应用但内容被改过的文件：必须恢复原样，改动另写新迁移 */
  modified: string[]
  /** 数据库里登记了、仓库里却没有的文件 */
  missing: string[]
  latest: string | null
}

const NAME_RE = /^\d{4}_[a-z0-9_]+\.sql$/

/**
 * 只取“基线 + 某一段编号”的迁移，供各域并行开发时单独验证自己的那一段。
 * 环境变量 PLATFORM_DB_ONLY_RANGE 形如 "0300-0399"；不设则取全部。基线是编号小于 0100 的文件。
 */
export function inActiveRange(fileName: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const range = env.PLATFORM_DB_ONLY_RANGE
  if (!range) return true
  const m = /^(\d{4})-(\d{4})$/.exec(range)
  if (!m) throw new Error(`PLATFORM_DB_ONLY_RANGE 写法不对（应为 0300-0399）：${range}`)
  const n = Number(fileName.slice(0, 4))
  return n < 100 || (n >= Number(m[1]) && n <= Number(m[2]))
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const all = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()
  for (const n of all) {
    if (!NAME_RE.test(n)) throw new Error(`迁移文件名不合规范（应为 0001_xxx.sql）：${n}`)
  }
  const names = all.filter((n) => inActiveRange(n))
  return names.map((name) => {
    const sql = readFileSync(join(dir, name), 'utf8')
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;\s*$/im.test(sql)) {
      throw new Error(`迁移文件里不要自己写事务控制语句（迁移器会包裹）：${name}`)
    }
    return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') }
  })
}

const META_DDL = `CREATE TABLE IF NOT EXISTS schema_migration (
  name       text PRIMARY KEY,
  sha256     text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`

function lit(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

export async function migrationStatus(driver: Driver, files: MigrationFile[] = loadMigrations()): Promise<MigrationStatus> {
  await driver.exec(META_DDL)
  const res = await driver.query<{ name: string; sha256: string; applied_at: string }>(
    'SELECT name, sha256, applied_at::text AS applied_at FROM schema_migration ORDER BY name',
  )
  const applied = res.rows
  const byName = new Map(applied.map((r) => [r.name, r]))
  const fileNames = new Set(files.map((f) => f.name))
  return {
    applied,
    pending: files.filter((f) => !byName.has(f.name)).map((f) => f.name),
    modified: files.filter((f) => byName.has(f.name) && byName.get(f.name)?.sha256 !== f.sha256).map((f) => f.name),
    missing: applied.filter((r) => !fileNames.has(r.name)).map((r) => r.name),
    latest: applied.length ? (applied[applied.length - 1]?.name ?? null) : null,
  }
}

export interface MigrateResult {
  applied: string[]
  latest: string | null
}

export async function migrateUp(
  driver: Driver,
  opts: { files?: MigrationFile[]; onApply?: (name: string, ms: number) => void } = {},
): Promise<MigrateResult> {
  const files = opts.files ?? loadMigrations()
  const status = await migrationStatus(driver, files)
  if (status.modified.length) {
    throw new Error(`已应用的迁移被修改过：${status.modified.join('、')}。请恢复原文件，改动另写新迁移。`)
  }
  // 只许往后加：待应用的文件不能排在已应用的最后一个之前
  const lastApplied = status.latest
  const outOfOrder = lastApplied ? status.pending.filter((n) => n < lastApplied) : []
  if (outOfOrder.length) {
    throw new Error(`迁移顺序错误：${outOfOrder.join('、')} 排在已应用的 ${lastApplied} 之前。新迁移的编号必须更大。`)
  }
  const done: string[] = []
  for (const f of files) {
    if (!status.pending.includes(f.name)) continue
    const t0 = performance.now()
    try {
      await driver.exec(
        `BEGIN;\n${f.sql}\n;\nINSERT INTO schema_migration (name, sha256) VALUES (${lit(f.name)}, ${lit(f.sha256)});\nCOMMIT;`,
      )
    } catch (e) {
      await driver.exec('ROLLBACK').catch(() => {})
      const msg = e instanceof Error ? e.message : String(e)
      throw new Error(`迁移 ${f.name} 失败，已回滚：${msg}`, { cause: e })
    }
    done.push(f.name)
    opts.onApply?.(f.name, Math.round(performance.now() - t0))
  }
  const after = await migrationStatus(driver, files)
  return { applied: done, latest: after.latest }
}
