// G2-04：首次回复用时分档和各档成交数只来自本工作区的询盘与商机；没有询盘查看权的成员和别的工作区读不到。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))

import { readInquiryBreakdowns, readResponseTimes } from '@/server/analytics-measurements'

const A = 'b2410000-0000-4000-8000-000000000001'
const B = 'b2410000-0000-4000-8000-000000000002'
const user = (n: number) => `b2420000-0000-4000-8000-00000000000${n}`
const session = (tenantId: string, userId: string) => ({ tenantId, userId }) as Parameters<typeof readResponseTimes>[0]
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(db.db)
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, tenantId] of [A, B].entries()) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [tenantId, `resp-${i}`],
      )
    }
    for (const [n, tenantId, role] of [
      [1, A, 'OWNER'],
      [2, A, 'EDITOR'],
      [3, B, 'OWNER'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'U')", [user(n), `resp${n}@example.test`])
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [tenantId, user(n), role])
    }
    // [收到几小时前, 回复用时小时, 是否测试, 成交阶段]
    for (const [ago, replied, test, stage] of [
      [100, 0.5, false, 'WON'],
      [100, 0.5, false, 'LOST'],
      [100, 30, false, null],
      [100, null, false, null],
      [100, 0.5, true, null],
      [24 * 120, 0.5, false, null],
    ] as const) {
      const made = await tx.query<{ id: string }>(
        `INSERT INTO inquiry(tenant_id,channel,message,is_test,received_at,first_replied_at)
         VALUES ($1,'WEB_FORM','hello',$2, now() - $3::float8 * interval '1 hour', now() - $3::float8 * interval '1 hour' + $4::float8 * interval '1 hour')
         RETURNING id`,
        [A, test, ago, replied],
      )
      if (stage) {
        await tx.query("INSERT INTO deal(tenant_id,title,inquiry_id,stage,closed_at) VALUES ($1,'D',$2,$3,now())", [A, made.rows[0]?.id, stage])
      }
    }
    await tx.query(
      `UPDATE inquiry SET buyer_country = 'DE', landing_url = 'https://shop.example.test/en/products/a?utm_source=x#top'
        WHERE tenant_id = $1 AND id IN (SELECT inquiry_id FROM deal WHERE tenant_id = $1 AND stage = 'WON')`,
      [A],
    )
  })
}, 120_000)
afterAll(async () => {
  await db?.close()
})

describe('first response time distribution', () => {
  it('buckets the last 90 days and counts won deals per bucket', async () => {
    const rows = await readResponseTimes(session(A, user(1)))
    expect(Object.fromEntries((rows ?? []).map((r) => [r.bucket, [r.inquiries, r.won]]))).toEqual({
      h1: [2, 1],
      h4: [0, 0],
      h24: [0, 0],
      d3: [1, 0],
      later: [0, 0],
      none: [1, 0],
    })
  })

  it('shows nothing to a member without inquiry access or to another workspace', async () => {
    expect(await readResponseTimes(session(A, user(2)))).toBeNull()
    expect((await readResponseTimes(session(B, user(3))))?.every((r) => r.inquiries === 0)).toBe(true)
    await expect(readResponseTimes(session(A, user(3)))).rejects.toThrow()
  })
})

describe('inquiry breakdowns', () => {
  it('splits by channel, country and landing path, keeping missing values apart', async () => {
    expect(await readInquiryBreakdowns(session(A, user(1)))).toEqual({
      channel: [{ key: 'WEB_FORM', inquiries: 4, won: 1 }],
      country: [
        { key: null, inquiries: 3, won: 0 },
        { key: 'DE', inquiries: 1, won: 1 },
      ],
      landing: [
        { key: null, inquiries: 3, won: 0 },
        { key: '/en/products/a', inquiries: 1, won: 1 },
      ],
    })
  })

  it('shows nothing to a member without inquiry access or to another workspace', async () => {
    expect(await readInquiryBreakdowns(session(A, user(2)))).toBeNull()
    expect(await readInquiryBreakdowns(session(B, user(3)))).toEqual({ channel: [], country: [], landing: [] })
    await expect(readInquiryBreakdowns(session(A, user(3)))).rejects.toThrow()
  })
})
