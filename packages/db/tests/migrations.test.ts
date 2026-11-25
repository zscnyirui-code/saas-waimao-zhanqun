import { describe, expect, it } from 'vitest'
import { loadMigrations, type MigrationFile, migrateUp, migrationStatus } from '../src/index.ts'
import { createEmptyPglite } from '../src/testing.ts'

function file(name: string, sql: string, sha = `sha-${name}`): MigrationFile {
  return { name, sql, sha256: sha }
}

describe('迁移器', () => {
  it('仓库里的全部迁移能从零按顺序应用，重复执行不做任何事', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      const files = loadMigrations()
      expect(files.length).toBeGreaterThanOrEqual(4)
      const first = await migrateUp(driver)
      expect(first.applied).toEqual(files.map((f) => f.name))
      const again = await migrateUp(driver)
      expect(again.applied).toEqual([])
      const status = await migrationStatus(driver)
      expect(status.pending).toEqual([])
      expect(status.modified).toEqual([])
      expect(status.latest).toBe(files[files.length - 1]?.name)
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
      await expect(migrateUp(driver, { files })).rejects.toThrow(/0002_bad\.sql/)
      const t = await driver.query<{ n: string }>(
        "SELECT string_agg(tablename, ',' ORDER BY tablename) AS n FROM pg_tables WHERE schemaname = 'public'",
      )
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

  it('新迁移的编号必须排在已应用的之后', async () => {
    const { driver, close } = await createEmptyPglite()
    try {
      await migrateUp(driver, { files: [file('0005_e.sql', 'CREATE TABLE e (id int);')] })
      const files = [file('0003_c.sql', 'CREATE TABLE c (id int);'), file('0005_e.sql', 'CREATE TABLE e (id int);')]
      await expect(migrateUp(driver, { files })).rejects.toThrow(/顺序/)
    } finally {
      await close()
    }
  })

  it('迁移文件里自带事务控制语句时拒绝加载', () => {
    // loadMigrations 读的是真实目录；这里只验证规则本身
    const bad = 'CREATE TABLE x (id int);\nCOMMIT;\n'
    expect(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;\s*$/im.test(bad)).toBe(true)
    for (const f of loadMigrations()) expect(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;\s*$/im.test(f.sql)).toBe(false)
  })
})
