import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb, type Db } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const A = '13000000-0000-4000-8000-000000000001'
const B = '13000000-0000-4000-8000-000000000002'
const EMPTY = '13000000-0000-4000-8000-000000000003'
const BOUNDARY = '13000000-0000-4000-8000-000000000004'
const MISSING = '13000000-0000-4000-8000-000000000005'

const load = () => import('../src/inquiry-first-response-preview.ts')
const ctx = (tenantId: string) => ({ tenantId, actor: 'SYSTEM', readOnly: true }) as const

describe('D2-05 首次响应超时预览（全量迁移、真实租户事务）', () => {
  let t: TestDb
  let worker: Db
  beforeAll(async () => {
    t = await createTestDb({ files: loadMigrations(), cache: false })
    worker = createDb(t.appDriver, { entry: 'worker' })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${A}', 'preview-a', 'Tenant A', '甲', 'VN', 'lighting', '1.0'),
             ('${B}', 'preview-b', 'Tenant B', '乙', 'VN', 'lighting', '1.0'),
             ('${EMPTY}', 'preview-empty', 'Empty', '空', 'VN', 'lighting', '1.0'),
             ('${BOUNDARY}', 'preview-boundary', 'Boundary', '边界', 'VN', 'lighting', '1.0');
      INSERT INTO inquiry_setting (tenant_id,first_response_target_minutes) VALUES ('${A}',30);
      INSERT INTO inquiry (tenant_id,channel,message,status,received_at,first_replied_at,is_test)
      VALUES
        ('${A}','WEB_FORM','fixture','NEW',now()-interval '45 min',NULL,false),
        ('${A}','WEB_FORM','fixture','NEW',now()-interval '90 min',NULL,false),
        ('${A}','WEB_FORM','fixture','NEW',now()-interval '1 min',NULL,false),
        ('${A}','WEB_FORM','fixture','NEW',now()-interval '5 hours',now()-interval '4 hours',false),
        ('${A}','WEB_FORM','fixture','IN_PROGRESS',now()-interval '5 hours',NULL,false),
        ('${A}','WEB_FORM','fixture','NEW',now()-interval '5 hours',NULL,true),
        ('${B}','WEB_FORM','fixture','NEW',now()-interval '90 min',NULL,false),
        ('${B}','WEB_FORM','fixture','NEW',now()-interval '130 min',NULL,false);
      INSERT INTO inquiry (tenant_id,channel,message,received_at)
      SELECT '${BOUNDARY}', 'WEB_FORM', 'fixture', TIMESTAMPTZ '2035-01-10 10:00:00+00' + delta
      FROM unnest(ARRAY[interval '-1 microsecond',interval '0',interval '1 microsecond',interval '1 microsecond']) AS delta;
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    if (t) await t.close()
  })

  it('租户自己的 30 分钟目标；排除已回复、非 NEW、测试、未到期和其他租户，只返回计数', async () => {
    const { previewOverdueFirstResponses } = await load()
    await expect(previewOverdueFirstResponses(worker, { tenantId: A })).resolves.toStrictEqual({ overdueCount: '2' })
  })

  it('没有设置行时按 120 分钟，不借用另一租户的目标', async () => {
    const { previewOverdueFirstResponses } = await load()
    await expect(previewOverdueFirstResponses(worker, { tenantId: B })).resolves.toStrictEqual({ overdueCount: '1' })
  })

  it('空租户为零；不存在的租户是 not_found，不伪装成零', async () => {
    const { previewOverdueFirstResponses } = await load()
    await expect(previewOverdueFirstResponses(worker, { tenantId: EMPTY })).resolves.toStrictEqual({ overdueCount: '0' })
    await expect(previewOverdueFirstResponses(worker, { tenantId: MISSING })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('恰好到期也计入；前后 1 微秒不四舍五入', async () => {
    const { previewOverdueFirstResponses } = await load()
    // 仅这个用例冻结 SQL 时钟表达式；不模拟查询结果、连接身份、RLS 或事务。
    const db: Db = {
      ...worker,
      asTenant: (scope, run) =>
        worker.asTenant(scope, (tx) =>
          run({
            ...tx,
            query: (sql, params) =>
              tx.query(
                sql.replace(
                  /\b(?:(?:pg_catalog\.)?(?:statement_timestamp|transaction_timestamp|now|clock_timestamp)\(\)|current_timestamp\b)/gi,
                  "TIMESTAMPTZ '2035-01-10 12:00:00+00'",
                ),
                params,
              ),
          }),
        ),
    }
    await expect(previewOverdueFirstResponses(db, { tenantId: BOUNDARY })).resolves.toStrictEqual({ overdueCount: '2' })
  })

  it('重复预览只开指定租户的 SYSTEM 只读事务，不写询盘、设置或时间线', async () => {
    const { previewOverdueFirstResponses } = await load()
    const db = createDb(t.appDriver, { entry: 'worker' })
    const scoped = vi.spyOn(db, 'asTenant')
    const elevated = vi.spyOn(db, 'asSystem')
    const platform = vi.spyOn(db, 'asPlatform')
    const snapshot = () =>
      worker.asTenant(
        ctx(B),
        async (tx) =>
          (
            await tx.query(`SELECT
         (SELECT array_agg(md5(i::text) ORDER BY i.id) FROM inquiry i) AS inquiries,
         (SELECT count(*) FROM inquiry_setting) AS settings,
         (SELECT count(*) FROM inquiry_event) AS events`)
          ).rows,
      )
    const before = await snapshot()
    for (let i = 0; i < 2; i++) {
      expect(await previewOverdueFirstResponses(db, { tenantId: B })).toStrictEqual({ overdueCount: '1' })
    }
    expect(scoped.mock.calls.map(([scope]) => scope)).toEqual([ctx(B), ctx(B)])
    expect(elevated).not.toHaveBeenCalled()
    expect(platform).not.toHaveBeenCalled()
    expect(await snapshot()).toEqual(before)
  })
})
