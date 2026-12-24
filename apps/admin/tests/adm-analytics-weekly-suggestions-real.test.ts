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
})
