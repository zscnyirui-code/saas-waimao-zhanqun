import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

/** B2-11/B3：直接查询 0340 的真实表核验结果，不以 recorder 的返回值作为成功依据。 */
describe('B2-FACT-USAGE-SQL — 持久化非页面消费方引用', () => {
  let t: TestDb
  const a = randomUUID(),
    b = randomUUID()
  const a1 = randomUUID(),
    a2 = randomUUID(),
    b1 = randomUUID()

  beforeAll(async () => {
    // 本包常规测试把范围缩至 0001–0006；本组必须真正包含 0340。
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0340' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${a}', 'fixture-fact-a', 'Fixture A', '测试甲', 'CN', 'lighting', '1.0'),
        ('${b}', 'fixture-fact-b', 'Fixture B', '测试乙', 'CN', 'lighting', '1.0');
      INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
        ('${a1}', '${a}', 'COMPANY', 'employees', '{"n":120}', 'OWNER_INPUT'),
        ('${a2}', '${a}', 'COMPANY', 'employees', '{"n":180}', 'OWNER_INPUT'),
        ('${b1}', '${b}', 'COMPANY', 'employees', '{"n":55}', 'OWNER_INPUT');
      RESET ROLE;
    `)
  }, 150_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  function recorder(tenantId: string) {
    return createPgDatabaseRepositories(t.db).factUsageRecorderForTenant(tenantId)
  }
  async function rows(tenantId: string, consumerId: string) {
    return t.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const r = await tx.query<{ consumer_type: string; json_pointer: string; fact_id: string }>(
        'SELECT consumer_type, json_pointer, fact_id FROM fact_usage WHERE tenant_id = $1 AND consumer_id = $2 ORDER BY consumer_type, json_pointer',
        [tenantId, consumerId],
      )
      return r.rows.map((row) => [row.consumer_type, row.json_pointer, row.fact_id])
    })
  }

  it('报价、回复、帖子同编号互不覆盖；同类替换/清空不波及另一租户、另一编号', async () => {
    const id = randomUUID(),
      other = randomUUID()
    for (const type of ['QUOTE', 'REPLY', 'SOCIAL_POST'] as const) {
      await recorder(a).replaceUsages({ type, id }, [{ factId: a1, pointer: '/old' }])
    }
    await recorder(b).replaceUsages({ type: 'QUOTE', id }, [{ factId: b1, pointer: '/other-tenant' }])
    await recorder(a).replaceUsages({ type: 'QUOTE', id: other }, [{ factId: a1, pointer: '/other-document' }])
    await recorder(a).replaceUsages({ type: 'QUOTE', id }, [
      { factId: a2, pointer: '' },
      { factId: a1, pointer: '/body/1' },
    ])
    expect(await rows(a, id)).toEqual([
      ['QUOTE', '', a2],
      ['QUOTE', '/body/1', a1],
      ['REPLY', '/old', a1],
      ['SOCIAL_POST', '/old', a1],
    ])
    await recorder(a).replaceUsages({ type: 'QUOTE', id }, [])
    expect(await rows(a, id)).toEqual([
      ['REPLY', '/old', a1],
      ['SOCIAL_POST', '/old', a1],
    ])
    expect(await rows(a, other)).toEqual([['QUOTE', '/other-document', a1]])
    expect(await rows(b, id)).toEqual([['QUOTE', '/other-tenant', b1]])
  })

  it('无效 JSON Pointer 与外租户的事实均拒绝；失败时整份引用不变', async () => {
    const consumer = { type: 'REPLY', id: randomUUID() } as const
    await recorder(a).replaceUsages(consumer, [{ factId: a1, pointer: '/original' }])
    for (const invalid of [
      { factId: a1, pointer: 'no-leading-slash' },
      { factId: b1, pointer: '/foreign' },
    ]) {
      await expect(recorder(a).replaceUsages(consumer, [{ factId: a2, pointer: '/tentative' }, invalid])).rejects.toThrow()
      expect(await rows(a, consumer.id)).toEqual([['REPLY', '/original', a1]])
    }
  })
})
