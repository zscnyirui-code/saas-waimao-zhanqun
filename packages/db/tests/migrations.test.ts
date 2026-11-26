import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
