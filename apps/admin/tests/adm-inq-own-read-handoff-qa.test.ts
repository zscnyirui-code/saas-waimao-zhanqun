// D2-01/02：从 #869 真实分页动作取位置和编号，交给 #903 真实原文动作。
// 不替换 #841 / #864 的查询。只有隔离库夹具写入；动作在销售本人只读事务中执行。
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { readAssignedAction } from '../src/app/inquiries/assigned-action'
import { readMessageAction } from '../src/app/inquiries/message-action'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/server/auth', () => ({ readSession: session, SESSION_COOKIE: 'fixture' }))
vi.mock('@/server/db', () => ({ getDb }))
const network = vi.fn(() => {
  throw Error('Unexpected network request')
})
let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  vi.stubGlobal('fetch', network)
}, 120000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
  expect(network).not.toHaveBeenCalled()
})

// 19、20、21 两时间戳完全相同；22 早一创建微秒，23 早一收件微秒，编号反向。
// 展示时间都为同一毫秒，只有原始游标能准确延续。逆序入库，预期顺序独立列出。
const first = [...Array.from({ length: 18 }, (_, i) => 101 + i), 300, 310]
const tail = [320, 51, 49]
const literal = (n: number) => '  样例 ' + n + ' · A & B\nCafe\u0301 📦  '
async function setup(sample: number) {
  const id = (n: number) => 'd2020' + String(sample).padStart(3, '0') + '-0000-4000-8000-' + String(n).padStart(12, '0')
  const tenantId = id(1),
    userId = id(2),
    colleague = id(3)
  const summary = (n: number) => ({
    id: id(n),
    status: n === 320 ? 'IN_PROGRESS' : 'NEW',
    channel: n % 2 === 0 ? 'WEB_FORM' : 'EMAIL',
    receivedAtIso: '2026-12-02T08:16:01.123Z',
  })
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES($1,$2,'Fixture','样例','CN','lighting','1.0','ACTIVE',true)",
      [tenantId, 'inbox-handoff-' + sample],
    )
    for (const user of [userId, colleague]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [user, user + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'SALES')", [tenantId, user])
    }
    for (const n of [...first, ...tail].reverse()) {
      const row = summary(n)
      const received = n === 49 ? '123455' : n < 300 && n !== 51 ? '123457' : '123456'
      const created = n === 51 ? '234566' : '234567'
      await tx.query('INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,message,received_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
        row.id,
        tenantId,
        userId,
        row.channel,
        row.status,
        literal(n),
        '2026-12-02T08:16:01.' + received + 'Z',
        '2026-12-02T08:17:02.' + created + 'Z',
      ])
    }
  })
  session.mockReset().mockResolvedValue({ tenantId, userId })
  const scopes: TenantCtx[] = []
  const readOnly: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  getDb.mockReset().mockResolvedValue(readOnly)

  async function read<T>(invoke: () => Promise<T>) {
    session.mockClear()
    scopes.length = 0
    const result = await invoke()
    expect(session).toHaveBeenCalledTimes(1)
    expect(scopes).toStrictEqual([{ tenantId, userId, actor: 'MEMBER', readOnly: true }])
    return result
  }

  async function head(expected = first) {
    const page = await read(() => readAssignedAction())
    expect(page).toStrictEqual({ kind: 'page', items: expected.map(summary), nextCursor: expect.any(String) })
    if (page.kind !== 'page' || !page.nextCursor) throw Error('Missing continuation')
    return { items: page.items, cursor: page.nextCursor }
  }
  async function more(cursor: string, expected = tail) {
    const page = await read(() => readAssignedAction(cursor))
    expect(page).toStrictEqual({ kind: 'page', items: expected.map(summary), nextCursor: null })
    if (page.kind !== 'page') throw Error('Missing second page')
    return page.items
  }
  async function original(item: { id: string } | undefined, n: number | null) {
    if (!item) throw Error('Missing assigned summary')
    const result = await read(() => readMessageAction(item.id))
    expect(result).toStrictEqual(n === null ? { kind: 'missing' } : { kind: 'ready', text: literal(n) })
  }
  // 两次动作之间，夹具模拟同一租户的普通改派。会话、成员与角色均不变。
  async function move(item: { id: string } | undefined) {
    if (!item) throw Error('Missing fixture summary')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const changed = await tx.query('UPDATE inquiry SET assignee_id=$1 WHERE tenant_id=$2 AND id=$3 AND assignee_id=$4 RETURNING id', [
        colleague,
        tenantId,
        item.id,
        userId,
      ])
      expect(changed.rows).toStrictEqual([{ id: item.id }])
    })
  }
  return { head, more, original, move }
}

it('同毫秒的 20 + 3 条四字段摘要，首尾及次页原文均与被选编号逐字相符', async () => {
  const inbox = await setup(1)
  const { items, cursor } = await inbox.head()
  await inbox.original(items[0], 101)
  await inbox.original(items[19], 310)
  const next = await inbox.more(cursor)
  await inbox.original(next[0], 320)
  await inbox.original(next[1], 51)
  await inbox.original(next[2], 49)
})

it('第 20 条改派：旧摘要不再提供原文，原游标继续到同刻第 21 条，刷新补齐首批', async () => {
  const inbox = await setup(2)
  const { items, cursor } = await inbox.head()
  const selected = items[19]
  await inbox.original(selected, 310)
  await inbox.move(selected)
  await inbox.original(selected, null)
  const next = await inbox.more(cursor)
  await inbox.original(next[0], 320)
  const refreshed = await inbox.head([...first.slice(0, 19), 320])
  await inbox.more(refreshed.cursor, [51, 49])
})

it('第 21 条改派：再次续页在同毫秒内跳过移出项，保留其余顺序，原首批末项仍可读', async () => {
  const inbox = await setup(3)
  const { items, cursor } = await inbox.head()
  const selected = (await inbox.more(cursor))[0]
  await inbox.original(selected, 320)
  await inbox.move(selected)
  await inbox.original(selected, null)
  const remaining = await inbox.more(cursor, [51, 49])
  await inbox.original(remaining[0], 51)
  await inbox.original(items[19], 310)
})
