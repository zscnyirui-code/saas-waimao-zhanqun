import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const RUN = 'g1-fixture-run'
type Aggregate = { tenant_id: string; day: string; metric: string; dimension: string; dimension_value: string; value: string }
type Calendar = { today: string; previous_month: string; current_month: string; missing_day: string }
const helper = async () => (await import('../src/analytics-rollup.ts')).rollupStoredPageviewsForUtcDay

describe('G1：只汇总单一租户、已结束 UTC 日、已存储的 PAGE_VIEW', () => {
  let t: TestDb
  let worker: Db
  let calendar: Calendar
  let day: string
  let adjacent: string

  const arg = (utcDay: string) => ({ tenantId: A, utcDay, runId: RUN })
  const snapshot = () =>
    t.admin.transaction(async (q) => {
      await q.query('SET LOCAL ROLE app_platform')
      return (
        await q.query<Aggregate>(
          `SELECT tenant_id::text, day::text, metric, dimension, dimension_value, value::text
        FROM analytics_daily WHERE tenant_id IN ($1, $2) ORDER BY tenant_id, day, metric, dimension, dimension_value`,
          [A, B],
        )
      ).rows
    })
  const isTarget = (r: Aggregate) => r.tenant_id === A && r.day === day && r.metric === 'PAGEVIEWS' && r.dimension === 'TOTAL' && r.dimension_value === ''

  beforeAll(async () => {
    // 此包默认只跑 0001–0006；此契约需要实际 G1 分区、权限和 FRZ-04 系统员工。
    t = await createTestDb({ files: loadMigrations(), cache: false })
    worker = createDb(t.appDriver, { entry: 'worker' })
    // 真实 PostgreSQL 的测试模板可能来自更早的月份。按已挂接的分区选择缺口，不改动任何已有分区。
    const dates = await t.admin.query<Calendar>(`WITH clock AS (SELECT (now() AT TIME ZONE 'UTC')::date AS d),
        candidates AS (SELECT d, (date_trunc('month', d) - make_interval(months => n))::date AS month
                         FROM clock CROSS JOIN generate_series(2, 12) AS s(n))
      SELECT d::text AS today, (date_trunc('month', d) - interval '1 month')::date::text AS previous_month,
             date_trunc('month', d)::date::text AS current_month, month::text AS missing_day
      FROM candidates WHERE NOT EXISTS (
        SELECT 1 FROM pg_inherits WHERE inhparent = 'public.analytics_event'::regclass
          AND inhrelid = to_regclass('public.analytics_event_' || to_char(month, 'YYYY_MM')))
      ORDER BY month DESC LIMIT 1`)
    const first = dates.rows[0]
    if (!first) throw new Error('测试库过去第 2 至第 12 个月均有明细分区，缺分区用例没有可用月份')
    calendar = first
    const ym = calendar.previous_month.slice(0, 7)
    day = `${ym}-15`
    adjacent = `${ym}-16`
    // 迁移只预建本月与未来两个月。只在临时测试库建上月分区，使月初运行也有完整的已结束日。
    await t.admin.exec(`
      CREATE TABLE IF NOT EXISTS analytics_event_${ym.replace('-', '_')} PARTITION OF analytics_event
        FOR VALUES FROM ('${calendar.previous_month}T00:00:00Z') TO ('${calendar.current_month}T00:00:00Z');
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${A}', 'g1-rollup-a', 'Example A', '测试甲', 'VN', 'lighting', '1.0'),
        ('${B}', 'g1-rollup-b', 'Example B', '测试乙', 'VN', 'lighting', '1.0');
      INSERT INTO analytics_event (tenant_id, occurred_at, event_type, visitor_hash, page_path) VALUES
        ('${A}', '${day}T00:00:00Z', 'PAGE_VIEW', repeat('a',64), '/fixture'),
        ('${A}', '${day}T23:59:59.999999Z', 'PAGE_VIEW', repeat('a',64), '/fixture'),
        ('${A}', '${day}T06:00:00Z', 'FORM_START', repeat('a',64), '/fixture'),
        ('${A}', '${ym}-14T23:59:59.999999Z', 'PAGE_VIEW', repeat('a',64), '/fixture'),
        ('${A}', '${adjacent}T00:00:00Z', 'PAGE_VIEW', repeat('a',64), '/fixture'),
        ('${B}', '${day}T12:00:00Z', 'PAGE_VIEW', repeat('b',64), '/fixture');
      INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value) VALUES
        ('${A}', '${day}', 'PAGEVIEWS', 'COUNTRY', 'VN', 17),
        ('${A}', '${day}', 'VISITORS', 'TOTAL', '', 23),
        ('${A}', '${adjacent}', 'PAGEVIEWS', 'TOTAL', '', 29),
        ('${B}', '${day}', 'PAGEVIEWS', 'TOTAL', '', 31),
        ('${A}', '${calendar.missing_day}', 'PAGEVIEWS', 'TOTAL', '', 37);
      RESET ROLE;
    `)
  }, 90_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('按 UTC 半开区间数事件而非访客，仅更新自己的 TOTAL；重跑不翻倍，迟到事件重新计入', async () => {
    const rollup = await helper()
    const baseline = await snapshot()
    expect(baseline.filter(isTarget)).toHaveLength(0)
    const assertTotal = async (n: string) => {
      expect(await rollup(worker, arg(day))).toEqual({ pageviews: n })
      const rows = await snapshot()
      expect(rows.filter(isTarget).map((r) => r.value)).toEqual([n])
      expect(rows.filter((r) => !isTarget(r))).toEqual(baseline)
    }
    await assertTotal('2')
    await assertTotal('2')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO analytics_event (tenant_id, occurred_at, event_type, visitor_hash, page_path)
        VALUES ('${A}', '${day}T15:30:00Z', 'PAGE_VIEW', repeat('a',64), '/late-fixture');
      RESET ROLE;`)
    await assertTotal('3')
  })

  it('不提前写入尚未结束的 UTC 日', async () => {
    const rollup = await helper()
    const before = await snapshot()
    await expect(rollup(worker, arg(calendar.today))).rejects.toThrow()
    expect(await snapshot()).toEqual(before)
  })

  it('已结束的日期若缺少源分区，拒绝用零覆盖已保存的历史结果', async () => {
    const rollup = await helper()
    const before = await snapshot()
    expect(before.find((r) => r.day === calendar.missing_day)?.value).toBe('37')
    await expect(rollup(worker, arg(calendar.missing_day))).rejects.toThrow()
    expect(await snapshot()).toEqual(before)
  })

  it('商户后台入口不能执行平台汇总', async () => {
    const rollup = await helper()
    const before = await snapshot()
    await expect(rollup(createDb(t.appDriver, { entry: 'admin' }), arg(day))).rejects.toThrow()
    expect(await snapshot()).toEqual(before)
  })
})
