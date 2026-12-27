// #4 /analytics 与 #24 /dashboard-summary：数字与库里记录一致（超过 100 条、垃圾询盘、按收到时间），且只给有查看权的角色。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET } from '@/app/api/merchant/home/summary/route'
import { readOverviewFigures } from '@/server/analytics-measurements'

const id = (kind: number, n: number) => `b404000${kind}-0000-4000-8000-00000000000${n}`
const [A, B] = [id(1, 1), id(1, 2)]
const [OWNER, EDITOR, OWNER_B] = [id(2, 1), id(2, 2), id(2, 3)]
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  ctx.getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
  await db.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${A}','home-a','A','A','MY','lighting','1.0','ACTIVE'), ('${B}','home-b','B','B','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES ('${OWNER}','o@h.test','O'), ('${EDITOR}','e@h.test','E'), ('${OWNER_B}','b@h.test','B');
    INSERT INTO membership (tenant_id, user_id, role, status)
      VALUES ('${A}','${OWNER}','OWNER','ACTIVE'), ('${A}','${EDITOR}','EDITOR','ACTIVE'), ('${B}','${OWNER_B}','OWNER','ACTIVE');
    INSERT INTO inquiry (tenant_id, channel, status, message, received_at)
      SELECT '${A}','WEB_FORM','NEW','recent', now() - interval '1 hour' FROM generate_series(1, 103);
    INSERT INTO inquiry (tenant_id, channel, status, message, received_at)
      VALUES ('${A}','WEB_FORM','SPAM','spam', now()), ('${A}','WEB_FORM','NEW','old', now() - interval '40 days');
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await db?.close()
})

const summary = async (tenantId: string, userId: string) => {
  ctx.session = { tenantId, userId }
  const res = await GET(new Request('https://admin.example.test/api/merchant/home/summary'))
  return (await res.json()) as { todos: { unrepliedInquiries: number | null }; stats: { inquiriesTotal: number | null } }
}

describe('home and analytics figures', () => {
  it('count every stored inquiry except spam on the home summary, per workspace and role', async () => {
    const own = await summary(A, OWNER)
    expect([own.todos.unrepliedInquiries, own.stats.inquiriesTotal]).toEqual([104, 103])
    const other = await summary(B, OWNER_B)
    expect([other.todos.unrepliedInquiries, other.stats.inquiriesTotal]).toEqual([0, 0])
    const editor = await summary(A, EDITOR)
    expect([editor.todos.unrepliedInquiries, editor.stats.inquiriesTotal]).toEqual([null, null])
  })

  it('counts /analytics inquiries by the day they were received and hides figures the role may not view', async () => {
    const own = await readOverviewFigures({ tenantId: A, userId: OWNER } as never)
    expect([own['30d'].inquiries, own['90d'].inquiries]).toEqual([103, 104])
    const editor = await readOverviewFigures({ tenantId: A, userId: EDITOR } as never)
    expect(editor['90d']).toMatchObject({ visits: 0, inquiries: null, quotes: null, deals: null, wonDeals: null })
  })
})
