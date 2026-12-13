// D4-02 / A2-02 / A2-05：游标只表示上次读到的位置，不延续当时的商机归属或权限。
// 用完整迁移的合成库分隔请求，直接调用 GET；不模拟浏览器、远程服务或生产会话。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/crm/deals/edit-baselines/route'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

let fixture: TestDb
const network = vi.fn(() => {
  throw new Error('unexpected external call')
})
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  vi.stubGlobal('fetch', network)
}, 120_000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
  expect(network).not.toHaveBeenCalled()
})

// 每次 GET 前后对比业务行与审计行的版本，排除将改派、角色调整等夹具写入算作读取的副作用。
async function versions() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(id, ':', xmin::text) FROM deal ORDER BY id) AS deals,
      ARRAY(SELECT concat(id, ':', xmin::text) FROM membership ORDER BY id) AS members,
      ARRAY(SELECT concat(id, ':', xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

async function session(tenantId: string, userId: string) {
  const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  return async (after?: string, status = 200) => {
    cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
    const url = new URL('https://merchant.example.invalid/api/crm/deals/edit-baselines?limit=1')
    if (after) url.searchParams.set('after', after)
    const before = await versions()
    const response = await GET(new Request(url))
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await versions()).toStrictEqual(before)
    return response.json()
  }
}

async function prepare() {
  const prefix = randomUUID().slice(0, 24)
  const id = (n: number) => prefix + String(n).padStart(12, '0')
  const first = id(1),
    second = id(2),
    seller = id(3),
    peer = id(4)
  const original = id(5),
    successor = id(6),
    alternate = id(7)
  const blank = (n: number) => ({ id: id(n), expectedNextFollowUpOn: null, expected: null })
  const wide = { id: id(40), expectedNextFollowUpOn: '2032-02-29', expected: { amountMinor: '9007199254740993', currency: 'USD' } }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const tenant of [first, second]) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Demo','样例','MY','lighting','1.0','ACTIVE')",
        [tenant, 'qa-' + tenant.slice(0, 8) + '-' + tenant.slice(-1)],
      )
    }
    for (const user of [seller, peer]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sales')", [user, user + '@example.test'])
    }
    await tx.query(
      `INSERT INTO membership(id,tenant_id,user_id,role)
      VALUES ($1,$4,$6,'SALES'),($2,$4,$7,'SALES'),($3,$5,$6,'SALES')`,
      [original, successor, alternate, first, second, seller, peer],
    )
    // 20 是原第一页的预读项；30 属于另一租户；40 起初归同租户的另一位销售。
    await tx.query(
      `INSERT INTO deal(id,tenant_id,title,owner_membership_id,stage,next_follow_up_on,amount_minor,currency) VALUES
      ($1,$6,'A',$8,'NEW',NULL,NULL,NULL), ($2,$6,'B',$8,'NEW',NULL,NULL,NULL),
      ($3,$7,'C',$10,'QUOTED',NULL,NULL,NULL), ($4,$6,'D',$9,'NEGOTIATING','2032-02-29',9007199254740993,'USD'),
      ($5,$6,'E',$8,'IN_PROGRESS',NULL,NULL,NULL)`,
      [id(10), id(20), id(30), id(40), id(50), first, second, original, successor, alternate],
    )
  })

  const read = await session(first, seller)
  const page = await read()
  expect(page).toStrictEqual({ items: [blank(10)], nextCursor: id(10) })
  return { id, blank, wide, first, second, seller, peer, original, successor, read, cursor: page.nextCursor as string }
}

it('边界行和预读行改派后，原会话跳过两项并接收刚转入的商机，新负责人可见转入项', async () => {
  const { id, blank, wide, first, peer, original, successor, read, cursor } = await prepare()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE deal SET owner_membership_id=$1 WHERE tenant_id=$2 AND id IN ($3,$4)', [successor, first, id(10), id(20)])
    await tx.query('UPDATE deal SET owner_membership_id=$1 WHERE tenant_id=$2 AND id=$3', [original, first, id(40)])
  })
  const handoff = await read(cursor)
  expect(handoff).toStrictEqual({ items: [wide], nextCursor: id(40) })
  expect(await read(handoff.nextCursor)).toStrictEqual({ items: [blank(50)], nextCursor: null })
  const other = await session(first, peer)
  const theirs = await other()
  expect(theirs).toStrictEqual({ items: [blank(10)], nextCursor: id(10) })
  expect(await other(theirs.nextCursor)).toStrictEqual({ items: [blank(20)], nextCursor: null })
})

it('首次读取后角色降为只读，同一会话续页返回拒绝而非空页；恢复销售角色后才可续读', async () => {
  const { id, blank, original, read, cursor } = await prepare()
  async function changeRole(role: 'SALES' | 'VIEWER') {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE membership SET role=$1 WHERE id=$2', [role, original])
    })
  }
  await changeRole('VIEWER')
  expect(await read(cursor, 403)).toStrictEqual({ code: 'forbidden' })
  await changeRole('SALES')
  expect(await read(cursor)).toStrictEqual({ items: [blank(20)], nextCursor: id(20) })
})

it('同一账号切租户沿用相同位置，各自仅见当前成员的后续商机，空尾页不串租户', async () => {
  const { id, blank, second, seller, read, cursor } = await prepare()
  const switched = await session(second, seller)
  expect(await switched(cursor)).toStrictEqual({ items: [blank(30)], nextCursor: null })
  const original = await read(cursor)
  expect(original).toStrictEqual({ items: [blank(20)], nextCursor: id(20) })
  expect(await switched(original.nextCursor)).toStrictEqual({ items: [blank(30)], nextCursor: null })
  expect(await read(original.nextCursor)).toStrictEqual({ items: [blank(50)], nextCursor: null })
  expect(await switched(id(30))).toStrictEqual({ items: [], nextCursor: null })
})
