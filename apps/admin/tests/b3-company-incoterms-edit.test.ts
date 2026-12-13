// 真正的 GET/PUT、成员角色、RLS 及完整迁移；只有会话来源及连接工厂替换为隔离夹具。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (k: number, n: number) => `b300000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n),
  user = (n: number) => id(2, n)
const origin = 'http://localhost'
const url = origin + '/api/merchant/company/trade-terms/incoterms'
const all = ['CIF', 'FOB', 'CFR', 'EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS']
const initial = ['FCA', 'CPT']
const privateTerms = { ports: ['fixture-port'], payment_methods: ['fixture-method'], warranty: 'fixture-warranty', after_sales: { fixture: 'private' } }
const token = '0'.repeat(64)
let t: TestDb
function login(tn: number, un = tn) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function handler(method: 'PUT' | 'GET', req: Request) {
  const path = '../src/app/api/merchant/company/trade-terms/incoterms/route'
  const route = (await import(path)) as Record<'GET' | 'PUT', (request: Request) => Promise<Response>>
  return route[method](req)
}
const get = () => handler('GET', new Request(url))
const putRaw = (body: string, from = origin, mime = 'application/json') =>
  handler('PUT', new Request(url, { method: 'PUT', headers: { origin: from, 'content-type': mime }, body }))
const body = (expectedRevision: string, incoterms: string[]) => JSON.stringify({ expectedRevision, incoterms })
const put = (expectedRevision: string, incoterms: string[]) => putRaw(body(expectedRevision, incoterms))
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
async function content(r: Response, incoterms: readonly string[]) {
  check(r, 200)
  const value = (await r.json()) as { revision: string }
  expect(value).toEqual({ incoterms, revision: expect.stringMatching(/^[0-9a-f]{64}$/) })
  return value.revision
}
async function snapshot(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const profile =
      (
        await tx.query<{ terms: Record<string, unknown>; rest: Record<string, unknown>; stamp: string; xid: string }>(
          `SELECT trade_terms AS terms,to_jsonb(p)-'trade_terms'-'updated_at' AS rest, updated_at::text AS stamp,xmin::text AS xid FROM company_profile p WHERE tenant_id=$1`,
          [tenant(n)],
        )
      ).rows[0] ?? null
    const audit = (
      await tx.query<{ tenant_id: string; actor_type: string; actor_id: string; action: string; target_type: string; target_id: string; metadata: unknown }>(
        `SELECT tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY created_at,id`,
        [tenant(n)],
      )
    ).rows
    const effects = (
      await tx.query(
        `SELECT (SELECT count(*)::int FROM fact WHERE tenant_id=$1) AS facts,
      (SELECT count(*)::int FROM quote WHERE tenant_id=$1) AS quotes,(SELECT count(*)::int FROM payment_plan WHERE tenant_id=$1) AS plans,
      (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events`,
        [tenant(n)],
      )
    ).rows
    return { profile, audit, effects }
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (let n = 1; n <= 13; n++) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [tenant(n), `b3-incoterms-${n}`, n === 2 ? 'ONBOARDING' : n === 4 ? 'SUSPENDED' : 'ACTIVE'],
      )
      await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')`, [user(n), `b3-owner-${n}@example.invalid`])
      await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')`, [tenant(n), user(n)])
      if (n !== 3)
        await tx.query(
          `INSERT INTO company_profile(tenant_id, intro_zh,business_models,trade_terms)
        VALUES ($1,'其他档案字段',ARRAY['OEM'],$2::jsonb)`,
          [tenant(n), JSON.stringify(n === 2 ? privateTerms : { ...privateTerms, incoterms: n === 1 ? ['FOB', 'EXW'] : initial })],
        )
    }
    for (const [n, role, inactive] of [
      [101, 'VIEWER', false],
      [102, 'EDITOR', false],
      [103, 'SALES', false],
      [104, 'FINANCE', false],
      [105, 'ADMIN', true],
      [106, 'ADMIN', false],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user(n), `b3-member-${n}@example.invalid`])
      await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() END)`, [
        tenant(n === 102 || n === 106 ? 13 : 1),
        user(n),
        role,
        inactive ? 'SUSPENDED' : 'ACTIVE',
        inactive,
      ])
    }
  })
  expect((await snapshot(2)).profile?.terms).toEqual(privateTerms)
  expect((await snapshot(3)).profile).toBe(null)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1)
})
describe('B3 商户公司档案 /trade-terms/incoterms', () => {
  it('两种方法都要求登录', async () => {
    currentSession.mockResolvedValue(null)
    check(await get(), 401)
    check(await put(token, []), 401)
  })
  it.each([
    [1, 103],
    [1, 104],
    [1, 105],
    [1, 2],
    [4, 4],
  ] as const)('真实成员/权限/租户状态不足则两种方法都拒绝 (%i,%i)', async (tn, un) => {
    login(tn, un)
    const before = await snapshot(tn)
    check(await get(), 403)
    check(await put(token, []), 403)
    expect(await snapshot(tn)).toEqual(before)
  })
  it('VIEWER 只能读自己租户的有序术语，不写入，不返回档案其他字段', async () => {
    login(1, 101)
    const before = await snapshot(1)
    const rev = await content(await get(), ['FOB', 'EXW'])
    check(await put(rev, ['DAP']), 403)
    expect(await snapshot(1)).toEqual(before)
  })
  it('ONBOARDING 档案存在但无术语键：读空列表，重放空列表不补键、不新增审计', async () => {
    login(2)
    const before = await snapshot(2)
    const rev = await content(await get(), [])
    expect(await content(await put(rev, []), [])).toBe(rev)
    expect(await snapshot(2)).toEqual(before)
  })
  it('确实没有档案时 GET/PUT 均 404，不自动建档', async () => {
    login(3)
    const before = await snapshot(3)
    check(await get(), 404)
    check(await put(token, ['CIF']), 404)
    expect(await snapshot(3)).toEqual(before)
  })
  it('编辑可按客户指定的非字母顺序写全部十一个术语；只改目标键，只留一条没有业务正文的当前用户审计', async () => {
    login(13, 102)
    const before = await snapshot(13),
      other = await snapshot(2)
    const rev = await content(await get(), initial)
    const next = await content(await put(rev, all), all)
    expect(next).not.toBe(rev)
    expect(await content(await get(), all)).toBe(next)
    const after = await snapshot(13)
    expect(after.profile?.terms).toEqual({ ...privateTerms, incoterms: all })
    expect(after.profile?.rest).toEqual(before.profile?.rest)
    expect(after.effects).toEqual(before.effects)
    expect(await snapshot(2)).toEqual(other)
    expect(after.audit).toHaveLength(before.audit.length + 1)
    const entry = after.audit.at(-1)
    expect(entry).toMatchObject({
      tenant_id: tenant(13),
      actor_type: 'USER',
      actor_id: user(102),
      action: 'brand.trade_terms.set',
      target_type: 'trade_terms',
      target_id: tenant(13),
    })
    expect([null, {}]).toContainEqual(entry?.metadata)
    login(13, 106)
    expect(await content(await put(next, all), all)).toBe(next)
    expect(await snapshot(13)).toEqual(after)
  })
  it('顺序改变是实际修改；旧 token 重试相同顺序为成功，无第二次触碰或审计，不同请求则冲突', async () => {
    login(5)
    const rev = await content(await get(), initial),
      reversed = [...initial].reverse()
    const newer = await content(await put(rev, reversed), reversed)
    expect(newer).not.toBe(rev)
    const first = await snapshot(5)
    expect(await content(await put(rev, reversed), reversed)).toBe(newer)
    check(await put(rev, ['FAS']), 409)
    expect(await snapshot(5)).toEqual(first)
  })
  it('显式空数组可清除已设术语；不能影响港口等相邻字段', async () => {
    login(6)
    const original = await content(await get(), initial)
    const cleared = await content(await put(original, []), [])
    expect(cleared).not.toBe(original)
    expect(await content(await get(), [])).toBe(cleared)
    expect((await snapshot(6)).profile?.terms).toEqual({ ...privateTerms, incoterms: [] })
  })
  it('拒绝不合法的术语、版本和其他请求字段，不改变档案或审计', async () => {
    login(7)
    const rev = await content(await get(), initial),
      before = await snapshot(7)
    const invalid: unknown[] = [
      {},
      null,
      [],
      { expectedRevision: rev },
      { incoterms: [] },
      { expectedRevision: 'A'.repeat(64), incoterms: [] },
      { expectedRevision: 'short', incoterms: [] },
      { expectedRevision: rev, incoterms: ['FOB', 'FOB'] },
      { expectedRevision: rev, incoterms: ['fob'] },
      { expectedRevision: rev, incoterms: ['XYZ'] },
      { expectedRevision: rev, incoterms: 'FOB' },
      { expectedRevision: rev, incoterms: [7] },
      { expectedRevision: rev, incoterms: [], tenantId: tenant(1) },
    ]
    for (const value of invalid) check(await putRaw(JSON.stringify(value)), 400)
    check(await putRaw('{not-json'), 400)
    expect(await snapshot(7)).toEqual(before)
  })
  it('拒绝跨源、非 JSON 和超过 2048 字节的合法 JSON；恰好 2048 字节仍接受', async () => {
    login(8)
    const rev = await content(await get(), initial),
      before = await snapshot(8)
    const raw = body(rev, ['CIF'])
    for (const response of [await putRaw(raw, 'https://elsewhere.invalid'), await putRaw(raw, origin, 'text/plain')]) {
      expect([400, 403, 415]).toContain(response.status)
      expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    }
    const padded = raw.padEnd(2048, ' ')
    expect(Buffer.byteLength(padded, 'utf8')).toBe(2048)
    const tooBig = await putRaw(padded + ' ')
    expect([400, 413]).toContain(tooBig.status)
    expect(tooBig.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    expect(await snapshot(8)).toEqual(before)
    await content(await putRaw(padded), ['CIF'])
  })
  it('同版本的不同并发写只允许一个获胜，依次核对实际行和审计；原生 PostgreSQL 使用独立池连接', async () => {
    for (const tn of [9, 10, 11]) {
      login(tn)
      const rev = await content(await get(), initial)
      const options = [['DPU'], ['CFR']] as const
      const [a, b] = await Promise.all([put(rev, ['DPU']), put(rev, ['CFR'])])
      expect([a.status, b.status].sort()).toEqual([200, 409])
      const [winner, loser, desired] = a.status === 200 ? ([a, b, options[0]] as const) : ([b, a, options[1]] as const)
      check(loser, 409)
      const first = await content(winner, desired)
      expect(await content(await get(), desired)).toBe(first)
      const state = await snapshot(tn)
      expect(state.profile?.terms).toEqual({ ...privateTerms, incoterms: desired })
      expect(state.audit).toHaveLength(1)
    }
  })
  it('同版本相同并发写都取到同一 revision，数据库只记一次修改', async () => {
    login(12)
    const rev = await content(await get(), initial)
    const [a, b] = await Promise.all([put(rev, ['CIP']), put(rev, ['CIP'])])
    const first = await content(a, ['CIP'])
    expect(await content(b, ['CIP'])).toBe(first)
    expect((await snapshot(12)).audit).toHaveLength(1)
  })
})
