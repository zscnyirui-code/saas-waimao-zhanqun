// G4-03：周报建议只按本工作区已落库的记录给出，带依据数字；数据不够时一条也不给，别的工作区读不到。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { GET } from '@/app/api/merchant/analytics/weekly-suggestions/route'
import { readWeeklySuggestions } from '@/server/weekly-suggestions'

const A = 'b4030000-0000-4000-8000-000000000001'
const B = 'b4030000-0000-4000-8000-000000000002'
const user = (n: number) => `b4031000-0000-4000-8000-00000000000${n}`
const session = (tenantId: string, userId: string) => ({ tenantId, userId }) as Parameters<typeof readWeeklySuggestions>[0]
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  env.getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, tenantId] of [A, B].entries()) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [tenantId, `sug-${i}`],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'U')", [user(i + 1), `sug${i + 1}@example.test`])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, user(i + 1)])
    }
    // A: 三条满 24 小时的询盘，两条没回复；B: 只有一条没回复，样本不够。
    for (const [tenantId, replied] of [
      [A, false],
      [A, false],
      [A, true],
      [B, false],
    ] as const) {
      await tx.query(
        `INSERT INTO inquiry(tenant_id,channel,message,status,received_at,first_replied_at)
         VALUES ($1,'WEB_FORM','hello','NEW', now() - interval '3 days', CASE WHEN $2 THEN now() - interval '3 days' + interval '1 hour' END)`,
        [tenantId, replied],
      )
    }
    await tx.query(
      "INSERT INTO product(tenant_id,name_zh,slug,status) VALUES ($1,'灯','lamp','ACTIVE'), ($1,'灯二','lamp-2','ACTIVE'), ($1,'草稿','draft','DRAFT')",
      [A],
    )
  })
}, 120_000)
afterAll(async () => {
  await db?.close()
})

// 一个工作区：浏览 views 次、没有询盘；每个 daysAgo 走真实流程发出一份报价，再只把发出时间往前挪。
async function workspace(n: number, views: number, daysAgo: readonly number[]) {
  const tenantId = `b4030000-0000-4000-8000-00000000000${n}`
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
      [tenantId, `sug-${n}`],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'U')", [user(n), `sug${n}@example.test`])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, user(n)])
    await tx.query(
      `INSERT INTO analytics_event(tenant_id,event_type,visitor_hash,page_path)
       SELECT $1, 'PAGE_VIEW', repeat('a', 64), '/' FROM generate_series(1, $2::int)`,
      [tenantId, views],
    )
  })
  for (const [i, days] of daysAgo.entries()) {
    const quote = `b4032000-0000-4000-8000-0000000000${n}${i}`
    await db.admin.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId, user(n)])
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query("INSERT INTO quote(id,tenant_id,kind,currency) VALUES ($1,$2,'QUOTE','USD')", [quote, tenantId])
      await tx.query("INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit_price_minor,price_source) VALUES ($1,$2,'Panel',1,100,'MANUAL')", [
        tenantId,
        quote,
      ])
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days', public_token_hash = sha256(convert_to($3::text, 'UTF8')) WHERE id = $1`,
        [quote, user(n), quote],
      )
      await tx.query("INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ($1,$2,'{}')", [tenantId, quote])
    })
    await db.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE quote SET sent_at = now() - make_interval(days => $2::int) WHERE id = $1', [quote, days])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
    })
  }
  return session(tenantId, user(n))
}

describe('weekly report suggestions', () => {
  it('returns at most three suggestions with the stored numbers behind them', async () => {
    env.session = session(A, user(1))
    const body = (await (await GET()).json()) as { suggestions: unknown }
    expect(body.suggestions).toEqual([
      { key: 'slowReplies', value: 2, total: 3 },
      { key: 'productsNoImage', value: 2, total: 2 },
      { key: 'productsNoPrice', value: 2, total: 2 },
    ])
  })

  it('forces nothing on a workspace with too little data and refuses another workspace', async () => {
    expect(await readWeeklySuggestions(session(B, user(2)))).toEqual([])
    await expect(readWeeklySuggestions(session(A, user(2)))).rejects.toThrow()
  })

  it('raises page views without inquiries and waiting quotes at the threshold, not below it', async () => {
    const at = await workspace(3, 100, [8, 6])
    const below = await workspace(4, 99, [6])
    expect(await readWeeklySuggestions(at)).toEqual([
      { key: 'visitsNoInquiry', value: 0, total: 100 },
      { key: 'quotesWaiting', value: 1, total: 2 },
    ])
    expect(await readWeeklySuggestions(below)).toEqual([])
  })
})
