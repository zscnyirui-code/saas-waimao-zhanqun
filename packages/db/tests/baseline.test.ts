import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inRange } from '../src/migrations.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

// tests/sql/*.sql 是用 SQL 写的断言脚本：任何一条不满足都会以异常中止，
// 全部满足时最后输出一条“全部测试通过”的 NOTICE。每个脚本在一个全新的库上跑。
const SQL_DIR = join(dirname(fileURLToPath(import.meta.url)), 'sql')
const scripts = readdirSync(SQL_DIR).filter((n) => n.endsWith('.sql') && inRange(n, testRange())).sort()

describe('SQL 断言脚本：行级安全与约束', () => {
  it('至少有基线脚本', () => {
    expect(scripts).toContain('0001_baseline_rls_and_constraints.sql')
  })

  for (const name of scripts) {
    describe(name, () => {
      let t: TestDb
      beforeAll(async () => {
        t = await createTestDb()
      })
      afterAll(async () => {
        await t.close()
      })
      it('全部断言通过', async () => {
        const notices = await t.execWithNotices(readFileSync(join(SQL_DIR, name), 'utf8'))
        expect(notices.at(-1)).toBe('全部测试通过')
        expect(notices.filter((n) => n.startsWith('ok ')).length).toBeGreaterThan(0)
      })
    })
  }
})
