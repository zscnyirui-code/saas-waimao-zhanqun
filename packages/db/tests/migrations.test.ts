import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { CommitOutcomeUnknownError, pgDriver } from '../src/driver.ts'
import { hasTransactionControl, inRange, loadMigrations, type MigrationFile, migrateUp, migrationStatus } from '../src/migrations.ts'
import { createEmptyPglite } from '../src/testing.ts'

function file(name: string, sql: string, sha = `sha-${name}`): MigrationFile {
  return { name, sql, sha256: sha }
}

const dirs: string[] = []
/** 在临时目录里摆几个迁移文件，交给真正的 loadMigrations 去读 */
function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'))
  dirs.push(dir)
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('迁移器', () => {
  it('仓库里的全部迁移能由不带超级权限的库所有者从零按顺序应用，重复执行不做任何事', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      const who = await driver.query<{ s: string; super: boolean }>('SELECT session_user::text AS s, r.rolsuper AS super FROM pg_roles r WHERE r.rolname = session_user')
      expect(who.rows[0]).toEqual({ s: 'app_owner', super: false })
      const files = loadMigrations()
      expect(files.length).toBeGreaterThanOrEqual(6)
      const first = await migrateUp(driver)
      expect(first.applied).toEqual(files.map((f) => f.name))
      const again = await migrateUp(driver)
      expect(again.applied).toEqual([])
      const status = await migrationStatus(driver)
      expect(status.pending).toEqual([])
      expect(status.modified).toEqual([])
      expect(status.missing).toEqual([])
      expect(status.latest).toBe(files.at(-1)?.name)
    } finally {
      await close()
    }
  })

  it('迁移失败时整个文件回滚，不留半截结构，也不登记', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      const files = [
        file('0001_ok.sql', 'CREATE TABLE a (id int primary key);'),
        file('0002_bad.sql', 'CREATE TABLE b (id int primary key); INSERT INTO no_such_table VALUES (1);'),
      ]
      await expect(migrateUp(driver, { files })).rejects.toThrow(/0002_bad\.sql 失败，已回滚/)
      const t = await driver.query<{ n: string }>("SELECT string_agg(tablename, ',' ORDER BY tablename) AS n FROM pg_tables WHERE schemaname = 'public'")
      expect(t.rows[0]?.n).toBe('a,schema_migration')
      const s = await migrationStatus(driver, files)
      expect(s.applied.map((r) => r.name)).toEqual(['0001_ok.sql'])
      expect(s.pending).toEqual(['0002_bad.sql'])
      // 修好之后能接着跑
      const fixed = [files[0] as MigrationFile, file('0002_bad.sql', 'CREATE TABLE b (id int primary key);', 'sha-fixed')]
      const r = await migrateUp(driver, { files: fixed })
      expect(r.applied).toEqual(['0002_bad.sql'])
    } finally {
      await close()
    }
  })

  it('已应用的迁移被改动时拒绝继续', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      await migrateUp(driver, { files: [file('0001_a.sql', 'CREATE TABLE a (id int);', 'v1')] })
      const changed = [file('0001_a.sql', 'CREATE TABLE a (id bigint);', 'v2'), file('0002_b.sql', 'CREATE TABLE b (id int);')]
      const s = await migrationStatus(driver, changed)
      expect(s.modified).toEqual(['0001_a.sql'])
      await expect(migrateUp(driver, { files: changed })).rejects.toThrow(/被修改/)
    } finally {
      await close()
    }
  })

  it('已应用的迁移被删掉或改名时拒绝继续：改个文件名绕不过“已应用的不许改”', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      await migrateUp(driver, { files: [file('0001_a.sql', 'CREATE TABLE a (id int);'), file('0004_roles.sql', 'CREATE TABLE r (id int);')] })
      const renamed = [file('0001_a.sql', 'CREATE TABLE a (id int);'), file('0005_roles_v2.sql', 'CREATE TABLE r2 (id int);')]
      const s = await migrationStatus(driver, renamed)
      expect(s.missing).toEqual(['0004_roles.sql'])
      await expect(migrateUp(driver, { files: renamed })).rejects.toThrow(/找不到.*0004_roles\.sql/)
      // 明确放行时（只验证某一段编号）才继续
      const r = await migrateUp(driver, { files: renamed, allowMissing: true })
      expect(r.applied).toEqual(['0005_roles_v2.sql'])
    } finally {
      await close()
    }
  })

  it('新迁移的编号必须比已应用的都大', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      await migrateUp(driver, { files: [file('0005_e.sql', 'CREATE TABLE e (id int);')] })
      const files = [file('0003_c.sql', 'CREATE TABLE c (id int);'), file('0005_e.sql', 'CREATE TABLE e (id int);')]
      await expect(migrateUp(driver, { files })).rejects.toThrow(/顺序/)
      const sameNumber = [file('0005_e.sql', 'CREATE TABLE e (id int);'), file('0005_f.sql', 'CREATE TABLE f (id int);')]
      await expect(migrateUp(driver, { files: sameNumber })).rejects.toThrow(/顺序/)
    } finally {
      await close()
    }
  })

  it('文件自己结束了事务时如实报告，不谎称“已回滚”', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      // 绕过加载时的检查，直接把带 COMMIT 的内容交给迁移器
      const sneaky = [file('0001_sneaky.sql', 'CREATE TABLE half (id int);\nCOMMIT;\nCREATE TABLE other_half (id int);')]
      await expect(migrateUp(driver, { files: sneaky })).rejects.toThrow(/自己结束了事务/)
      const s = await migrationStatus(driver, sneaky)
      expect(s.applied).toEqual([])
    } finally {
      await close()
    }
  })
})

// ---------------------------------------------------------------- L4：迁移最后一步 COMMIT 出错的分类（第六轮决定 7）

/** 一条“干净”的连接状态行（STATE_SQL 的各列都取没有残留的值）：万一实现在迁移路径上也查连接状态，假连接照样答得上 */
const CLEAN_ROW: Record<string, unknown> = {
  role: 'none',
  settings: '',
  prepared: 0,
  temp_objects: 0,
  cursors: 0,
  listening: 0,
  advisory_locks: 0,
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`a${i}`, ''])),
}

/**
 * 假的 pg.Pool，交给真正的 pgDriver（不管实现把 COMMIT 并在一次 exec 里发、还是单独发，都经过这里）：
 * 只有一条假连接；script 决定某条 SQL 抛什么错（返回 undefined 走默认应答）；schema_migration 一直是空的。
 * sql 记下发过的每条语句。
 */
function scriptedPool(script: (text: string) => void): { pool: pg.Pool; sql: string[] } {
  const sql: string[] = []
  const one = (stmt: string): unknown => {
    const verb = /^\s*([A-Za-z]+)/.exec(stmt)?.[1]?.toUpperCase() ?? ''
    if (['BEGIN', 'COMMIT', 'ROLLBACK', 'SET', 'CREATE', 'INSERT', 'DO'].includes(verb)) return { command: verb, rows: [], rowCount: 0 }
    if (/FROM\s+schema_migration/i.test(stmt)) return { command: 'SELECT', rows: [], rowCount: 0 }
    return { command: 'SELECT', rows: [{ ...CLEAN_ROW }], rowCount: 1 }
  }
  const reply = (text: string): unknown => {
    sql.push(text)
    script(text)
    const stmts = text
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    return stmts.length > 1 ? stmts.map(one) : one(text)
  }
  const client = Object.assign(new EventEmitter(), {
    query: async (arg: string | { text: string }) => reply(typeof arg === 'string' ? arg : arg.text),
    release: () => {},
  })
  const pool = {
    connect: async () => client,
    query: async (arg: string | { text: string }) => client.query(arg),
    end: async () => {},
    on: () => pool,
  }
  return { pool: pool as unknown as pg.Pool, sql }
}

/** 这条 SQL 的最后一句是 COMMIT：一次发完的“BEGIN; …; COMMIT;”，或单独发的 COMMIT */
const endsWithCommit = (text: string): boolean => /(^|;)\s*COMMIT\s*;?\s*$/i.test(text)

function serverError(code: string, severity: string): pg.DatabaseError {
  const e = new pg.DatabaseError(`探针：服务器返回 ${severity} ${code}`, 0, 'error')
  e.code = code
  e.severity = severity
  return e
}

describe('L4 迁移器：最后一步 COMMIT 出错，按与驱动 M1 相同的分类', () => {
  const files = [file('0001_l4.sql', 'CREATE TABLE l4_probe (id int);'), file('0002_l4_next.sql', 'CREATE TABLE l4_next_probe (id int);')]
  const commitFailsWith = async (injected: unknown): Promise<{ err: unknown; sql: string[] }> => {
    const { pool, sql } = scriptedPool((text) => {
      if (endsWithCommit(text)) throw injected
    })
    const err = await migrateUp(pgDriver(pool), { files }).then(
      () => null,
      (e: unknown) => e,
    )
    return { err, sql }
  }

  const unknownCases: [string, () => unknown][] = [
    ['连接层错误，没有 SQLSTATE', () => new Error('Connection terminated unexpectedly')],
    ['套接字被重置（ECONNRESET）', () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54, syscall: 'read' })],
    ['08 类连接异常（08006）', () => serverError('08006', 'ERROR')],
    ['57P01 管理员终止会话（FATAL）', () => serverError('57P01', 'FATAL')],
    ['57 类的其他错误（57014，严重级别 ERROR）', () => serverError('57014', 'ERROR')],
    ['FATAL，类别不在 08、57（XX000）', () => serverError('XX000', 'FATAL')],
    ['严重级别被翻译（40001，“错误”）', () => serverError('40001', '错误')],
  ]
  for (const [label, make] of unknownCases) {
    it(`L4 ${label} → CommitOutcomeUnknownError，写明“迁移 0001_l4.sql 的提交结果不明”和先运行 migrate status 核对；不再说“失败，已回滚”，后面的迁移不再执行`, async () => {
      const { err, sql } = await commitFailsWith(make())
      expect(err).toBeInstanceOf(CommitOutcomeUnknownError)
      expect((err as { committed: unknown }).committed).toBe('unknown')
      const msg = (err as Error).message
      expect(msg).toContain('迁移 0001_l4.sql 的提交结果不明')
      expect(msg).toContain('migrate status')
      expect(msg).not.toContain('失败，已回滚')
      expect(sql.some((s) => s.includes('l4_next_probe')), sql.join('\n---\n')).toBe(false)
    })
  }

  const rejectedCases: [string, () => pg.DatabaseError][] = [
    ['23505 延迟检查的唯一约束冲突', () => serverError('23505', 'ERROR')],
    ['40001 序列化失败', () => serverError('40001', 'ERROR')],
  ]
  for (const [label, make] of rejectedCases) {
    it(`L4 服务器拒绝提交（${label}）：照旧报“迁移 0001_l4.sql 失败，已回滚”，不是 CommitOutcomeUnknownError`, async () => {
      const { err } = await commitFailsWith(make())
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(CommitOutcomeUnknownError)
      expect((err as Error).message).toMatch(/迁移 0001_l4\.sql 失败，已回滚/)
    })
  }

  it('L4 PGlite 上 COMMIT 时才查出的延迟约束冲突（服务器拒绝提交）：报“失败，已回滚”，表不存在，也没有登记', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      const deferred = [file('0001_l4_deferred.sql', 'CREATE TABLE l4_deferred (k int UNIQUE DEFERRABLE INITIALLY DEFERRED); INSERT INTO l4_deferred VALUES (1), (1);')]
      const err = await migrateUp(driver, { files: deferred }).then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(CommitOutcomeUnknownError)
      expect((err as Error).message).toMatch(/0001_l4_deferred\.sql 失败，已回滚/)
      const t = await driver.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = 'l4_deferred'")
      expect(t.rows[0]?.n).toBe(0)
      expect((await migrationStatus(driver, deferred)).applied).toEqual([])
    } finally {
      await close()
    }
  })
})

describe('读取迁移文件', () => {
  it('自带事务控制语句的文件被拒绝，各种写法都认得出', () => {
    const rejected = [
      'CREATE TABLE x (id int);\nCOMMIT;\n',
      'CREATE TABLE x (id int);\nCOMMIT; -- done\n',
      'CREATE TABLE x (id int); COMMIT;',
      'BEGIN;\nCREATE TABLE x (id int);',
      'BEGIN TRANSACTION;\nCREATE TABLE x (id int);',
      'start transaction;\nCREATE TABLE x (id int);',
      'CREATE TABLE x (id int);\nEND;',
      'CREATE TABLE x (id int);\nCOMMIT WORK;',
      'CREATE TABLE x (id int);\nABORT;',
      'CREATE TABLE x (id int);\nROLLBACK;',
      '/* 说明 */ commit;',
      // 标识符里带 $（x$y$）不是美元引号的开头，后面的 COMMIT 不能被当成引号里的内容漏掉
      'CREATE TABLE x$y$ (id int);\nCOMMIT;',
      'CREATE TABLE t (a$b$ int); COMMIT;',
      // PostgreSQL 把任何非 ASCII 字符都当作标识符字符：x–$y$ 整个是一个标识符，后面的 COMMIT 不能被吞掉
      'CREATE TABLE "t" (x–$y$ int); COMMIT;',
      'CREATE TABLE t (列😀$z$ int); COMMIT;',
    ]
    for (const sql of rejected) {
      expect(hasTransactionControl(sql), sql).toBe(true)
      expect(() => loadMigrations(dirWith({ '0001_x.sql': sql })), sql).toThrow(/事务控制/)
    }
  })

  it('函数体、注释、字符串里出现这些词不算', () => {
    const accepted = [
      "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$\nBEGIN\n  NEW.x := 1;\n  RETURN NEW;\nEND $$;",
      "CREATE FUNCTION g() RETURNS void LANGUAGE plpgsql AS $body$\nBEGIN\n  PERFORM 1;\nEND;\n$body$;",
      'CREATE TABLE x (id int);\n-- COMMIT;\n',
      'CREATE TABLE x (id int);\n/*\nCOMMIT;\n*/\n',
      "CREATE TABLE x (note text DEFAULT 'run; COMMIT; later');",
      "COMMENT ON TABLE pg_class IS E'it\\'s; ROLLBACK;';",
      'CREATE TABLE "end" (id int); CREATE TABLE begin_log (id int);',
      "DO $$ BEGIN IF true THEN PERFORM 1; END IF; END $$;",
      // 标签可以带数字（$a1$），函数体里的 BEGIN、END 不算
      "DO $a1$ BEGIN PERFORM 1; END $a1$;",
      // 标签可以是非 ASCII 的
      "DO $标签$ BEGIN PERFORM 1; END $标签$;",
      "CREATE FUNCTION h() RETURNS void LANGUAGE plpgsql AS $fn_2$\nBEGIN\n  PERFORM 1;\nEND;\n$fn_2$;",
    ]
    for (const sql of accepted) {
      expect(hasTransactionControl(sql), sql).toBe(false)
      expect(loadMigrations(dirWith({ '0001_x.sql': sql }))).toHaveLength(1)
    }
  })

  // 第四轮审查 L8、L13：迁移器的静态检查要与 PostgreSQL 的词法一致，否则文件里的 COMMIT 会漏检、前半部分被提前提交
  it('L8 L13 行注释在 \\r 处也结束：只用回车结尾的行注释后面的 COMMIT 被拒绝', () => {
    for (const sql of ['-- x\rCOMMIT;', 'CREATE TABLE x (id int); -- note\rCOMMIT;\rCREATE TABLE y (id int);', 'CREATE TABLE half (id int); -- note\rCOMMIT;\nCREATE TABLE other (id int);']) {
      expect(hasTransactionControl(sql), JSON.stringify(sql)).toBe(true)
      expect(() => loadMigrations(dirWith({ '0001_x.sql': sql })), JSON.stringify(sql)).toThrow(/事务控制/)
    }
  })

  it('L8 判断 E 字符串前缀时，非 ASCII 字符算标识符字符：列e\'\\\' 是“标识符 + 普通字符串”，后面的 COMMIT 被拒绝', () => {
    const rejected = [
      // PostgreSQL 把“列e”整个当作一个标识符（这里是域名，带类型的字面量），后面的 '\' 是普通字符串，COMMIT 会真的执行
      "CREATE DOMAIN 列e AS text; SELECT 列e'\\'; COMMIT; --';",
      "CREATE DOMAIN 😀e AS text; SELECT 😀e'\\'; COMMIT; --';",
      "CREATE DOMAIN déE AS text; SELECT déE'\\'; COMMIT; --';",
      // 对照：ASCII 的 _e 一直认得出
      "CREATE DOMAIN _e AS text; SELECT _e'\\'; COMMIT; --';",
    ]
    for (const sql of rejected) {
      expect(hasTransactionControl(sql), sql).toBe(true)
      expect(() => loadMigrations(dirWith({ '0001_x.sql': sql })), sql).toThrow(/事务控制/)
    }
    // 真正的 E 字符串（前面是空白或运算符）里，\' 是转义的单引号，后面的内容仍在字符串里
    for (const sql of ["SELECT E'\\'; COMMIT; --';", "SELECT 1, e'\\'; ROLLBACK; --';", "SELECT 'a'||E'\\'; COMMIT; --';"]) {
      expect(hasTransactionControl(sql), sql).toBe(false)
    }
  })

  it('L13 骨架的其余分支各有用例：嵌套块注释、标识符里的 $、双引号标识符、SAVEPOINT 与 RELEASE', () => {
    // 块注释可以嵌套：内层的 */ 之后仍在注释里
    expect(hasTransactionControl('/* a /* b */ COMMIT; */')).toBe(false)
    expect(loadMigrations(dirWith({ '0001_x.sql': '/* a /* b */ COMMIT; */' }))).toHaveLength(1)
    for (const sql of [
      // a$$b$ 是一个标识符（$ 紧跟在标识符字符后面），不是美元引号的开头
      'CREATE TABLE a$$b$ (id int); COMMIT;',
      // 双引号标识符里的 $$ 不是美元引号
      'CREATE TABLE "$$" (id int); COMMIT;',
      'SAVEPOINT a;',
      'CREATE TABLE x (id int);\nRELEASE SAVEPOINT a;',
      'CREATE TABLE x (id int);\nRELEASE a;',
    ]) {
      expect(hasTransactionControl(sql), sql).toBe(true)
      expect(() => loadMigrations(dirWith({ '0001_x.sql': sql })), sql).toThrow(/事务控制/)
    }
  })

  it('文件名要合规范，编号不能重复', () => {
    expect(() => loadMigrations(dirWith({ '1_bad.sql': 'SELECT 1;' }))).toThrow(/文件名/)
    expect(() => loadMigrations(dirWith({ '0001_Bad.sql': 'SELECT 1;' }))).toThrow(/文件名/)
    expect(() => loadMigrations(dirWith({ '0004_a.sql': 'SELECT 1;', '0004_b.sql': 'SELECT 2;' }))).toThrow(/编号重复/)
  })

  it('默认取全部；只有显式传编号段时才只取“基线加那一段”，而且不读环境变量', () => {
    const dir = dirWith({ '0001_base.sql': 'SELECT 1;', '0100_a.sql': 'SELECT 1;', '0300_b.sql': 'SELECT 1;', '0950_x.sql': 'SELECT 1;' })
    const names = (range?: string) => loadMigrations(dir, { range }).map((f) => f.name)
    process.env.PLATFORM_DB_ONLY_RANGE = '0300-0399'
    try {
      expect(names()).toEqual(['0001_base.sql', '0100_a.sql', '0300_b.sql', '0950_x.sql'])
    } finally {
      delete process.env.PLATFORM_DB_ONLY_RANGE
    }
    expect(names('0300-0399')).toEqual(['0001_base.sql', '0300_b.sql'])
    expect(inRange('0100_a.sql', null)).toBe(true)
    expect(() => inRange('0100_a.sql', '300-399')).toThrow(/写法/)
  })
})
