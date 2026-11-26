// 迁移器：按文件名顺序应用 migrations/*.sql。每个文件连同登记记录在同一个事务里，
// 要么整个生效，要么整个回滚。已应用的文件不许修改（按内容哈希核对），不许删除或改名，
// 新文件的编号必须比已应用的都大。并发执行时靠一把咨询锁排队。
import { createHash, randomBytes } from 'node:crypto'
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
  /** 数据库里登记了、仓库里却没有的文件（被删或被改名） */
  missing: string[]
  latest: string | null
}

const NAME_RE = /^\d{4}_[a-z0-9_]+\.sql$/
const numberOf = (name: string): number => Number(name.slice(0, 4))

/**
 * 只取“基线 + 某一段编号”的迁移，供各域并行建表时单独验证自己的那一段。
 * range 形如 "0300-0399"；基线是编号小于 0100 的文件。只有测试入口会传这个参数，
 * 对真实库执行迁移的脚本永远取全部。
 */
export function inRange(fileName: string, range: string | null | undefined): boolean {
  if (!range) return true
  const m = /^(\d{4})-(\d{4})$/.exec(range)
  if (!m) throw new Error(`编号段写法不对（应为 0300-0399）：${range}`)
  const n = numberOf(fileName)
  return n < 100 || (n >= Number(m[1]) && n <= Number(m[2]))
}

/** 把注释、字符串、美元引号里的内容抹掉，只留下语句骨架，供下面查事务控制语句用 */
function skeleton(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const rest = sql.slice(i)
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end
    } else if (rest.startsWith('/*')) {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        if (sql.startsWith('/*', i)) {
          depth++
          i += 2
        } else if (sql.startsWith('*/', i)) {
          depth--
          i += 2
        } else i++
      }
      out += ' '
    } else if (sql[i] === "'") {
      // E'…' 里反斜杠是转义符；普通字符串里只有两个单引号表示一个单引号
      const escapes = /(^|[^A-Za-z0-9_])[eE]$/.test(sql.slice(Math.max(0, i - 2), i))
      i++
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') i += 2
        else if (sql[i] === "'" && sql[i + 1] === "'") i += 2
        else if (sql[i] === "'") break
        else i++
      }
      i++
      out += "''"
    } else if (sql[i] === '"') {
      const end = sql.indexOf('"', i + 1)
      i = end === -1 ? sql.length : end + 1
      out += '""'
    } else {
      // 美元引号：$$ 或 $标签$，标签是标识符（字母或下划线开头，后面可以有数字）。
      // 紧跟在标识符字符后面的 $ 不是美元引号的开头（标识符里可以有 $，例如 a$b$），$1 这类是参数占位符。
      const prev = i > 0 ? (sql[i - 1] as string) : ''
      // PostgreSQL 把任何非 ASCII 字符都当作标识符字符（不只是字母），标签里也可以有：这里与它保持一致
      const tag = sql[i] === '$' && !/[A-Za-z0-9_$\u{80}-\u{10FFFF}]/u.test(prev) ? /^\$(?:[A-Za-z_\u{80}-\u{10FFFF}][A-Za-z0-9_\u{80}-\u{10FFFF}]*)?\$/u.exec(rest)?.[0] : undefined
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length)
        i = end === -1 ? sql.length : end + tag.length
        out += ' $$ '
      } else {
        out += sql[i]
        i++
      }
    }
  }
  return out
}

/** 迁移文件自己不能结束或开启事务：那样文件的前半部分会被提前提交，失败时回滚不掉 */
export function hasTransactionControl(sql: string): boolean {
  return skeleton(sql)
    .split(';')
    .some((statement) => /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE\s+TRANSACTION)\b/i.test(statement))
}

export function loadMigrations(dir: string = MIGRATIONS_DIR, opts: { range?: string | null } = {}): MigrationFile[] {
  const all = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()
  const numbers = new Map<number, string>()
  for (const n of all) {
    if (!NAME_RE.test(n)) throw new Error(`迁移文件名不合规范（应为 0001_xxx.sql）：${n}`)
    const prev = numbers.get(numberOf(n))
    if (prev) throw new Error(`迁移编号重复：${prev} 与 ${n}`)
    numbers.set(numberOf(n), n)
  }
  return all
    .filter((n) => inRange(n, opts.range))
    .map((name) => {
      const sql = readFileSync(join(dir, name), 'utf8')
      if (hasTransactionControl(sql)) throw new Error(`迁移文件里不要自己写事务控制语句（迁移器会包裹）：${name}`)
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
  const res = await driver.query<{ name: string; sha256: string; applied_at: string }>('SELECT name, sha256, applied_at::text AS applied_at FROM schema_migration')
  // 排序在这里做，不依赖数据库的排序规则
  const applied = res.rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const byName = new Map(applied.map((r) => [r.name, r]))
  const fileNames = new Set(files.map((f) => f.name))
  return {
    applied,
    pending: files.filter((f) => !byName.has(f.name)).map((f) => f.name),
    modified: files.filter((f) => byName.has(f.name) && byName.get(f.name)?.sha256 !== f.sha256).map((f) => f.name),
    missing: applied.filter((r) => !fileNames.has(r.name)).map((r) => r.name),
    latest: applied.at(-1)?.name ?? null,
  }
}

export interface MigrateResult {
  applied: string[]
  latest: string | null
}

export interface MigrateOptions {
  files?: MigrationFile[]
  onApply?: (name: string, ms: number) => void
  /**
   * 库里登记过、仓库里却找不到的迁移，默认拒绝继续（多半是文件被删或被改名）。
   * 只验证某一段编号时，别的段的文件本来就不在清单里，这时才传 true。
   */
  allowMissing?: boolean
}

/** 迁移器之间互斥用的咨询锁键（随便定的常数，全项目只此一处） */
const MIGRATION_LOCK_KEY = 7_420_250_001

export async function migrateUp(driver: Driver, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const files = opts.files ?? loadMigrations()
  return driver.withSessionLock(MIGRATION_LOCK_KEY, async () => {
    // 拿到锁之后再读状态：另一个迁移器可能刚刚做完
    const status = await migrationStatus(driver, files)
    if (status.modified.length) {
      throw new Error(`已应用的迁移被修改过：${status.modified.join('、')}。请恢复原文件，改动另写新迁移。`)
    }
    if (status.missing.length && !opts.allowMissing) {
      throw new Error(`库里登记过的迁移在仓库里找不到：${status.missing.join('、')}。已应用的迁移不许删除或改名。`)
    }
    // 只许往后加：待应用的文件编号必须比已应用的都大
    const lastApplied = status.applied.reduce((max, r) => Math.max(max, numberOf(r.name)), -1)
    const outOfOrder = status.pending.filter((n) => numberOf(n) <= lastApplied)
    if (outOfOrder.length) {
      throw new Error(`迁移顺序错误：${outOfOrder.join('、')} 的编号不大于已应用的最大编号 ${String(lastApplied).padStart(4, '0')}。新迁移的编号必须更大。`)
    }
    const done: string[] = []
    for (const f of files) {
      if (!status.pending.includes(f.name)) continue
      const t0 = performance.now()
      // 事务内的暗号：文件要是自己结束了事务，暗号就没了，登记之前会被查出来
      const token = randomBytes(12).toString('hex')
      const tag = `$mig_${token}$`
      try {
        await driver.exec(
          [
            'BEGIN;',
            `SELECT set_config('app.migration_token', ${lit(token)}, true);`,
            f.sql,
            ';',
            `DO ${tag} BEGIN IF current_setting('app.migration_token', true) IS DISTINCT FROM ${lit(token)} THEN RAISE EXCEPTION 'MIGRATION_TX_BROKEN'; END IF; END ${tag};`,
            `INSERT INTO schema_migration (name, sha256) VALUES (${lit(f.name)}, ${lit(f.sha256)});`,
            'COMMIT;',
          ].join('\n'),
        )
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (msg.includes('MIGRATION_TX_BROKEN')) {
          throw new Error(`迁移 ${f.name} 自己结束了事务：文件的前半部分可能已经提交、没有登记，需要人工核对数据库后再处理。`, { cause: e })
        }
        throw new Error(`迁移 ${f.name} 失败，已回滚：${msg}`, { cause: e })
      }
      done.push(f.name)
      opts.onApply?.(f.name, Math.round(performance.now() - t0))
    }
    const after = await migrationStatus(driver, files)
    return { applied: done, latest: after.latest }
  })
}
