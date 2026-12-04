// FIX-B4-PRICE-RLS 安全审查补充验收：product_revision 的读取按 product.manage 读权限收紧；程序会话按发起者区分能否看内部价；
// 程序会话不能写价格和版本。
//
// 期望值来自审查结论、任务规格与 packages/core/src/authz.ts 的权限矩阵（不取自实现）：
//   product.manage：OWNER W、ADMIN W、EDITOR W、SALES R、FINANCE -、VIEWER R。
//   1. FINANCE（product.manage 无权限）读 product_revision 得 0 行；OWNER、EDITOR、SALES、VIEWER 照旧能读本租户的版本。
//   2. 系统程序会话（app_user、无用户号、app.initiator = 'SYSTEM'，app_is_program_session 为真）读得到 COST / FLOOR；
//      买家发起的程序会话（app.initiator = 'BUYER'）读不到 COST / FLOOR，读得到 TIER / RANGE。程序会话也只看得到本租户。
//   3. 程序会话（SYSTEM）INSERT price_tier、product_revision 被拒（42501）。
//
// 夹具复制自 fix-b4-price-rls.test.ts（不 import），换了编号；探测在最后回滚的事务里以 app_user 直接读写库。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fb490000-0000-4000-8000-00000000000a'
const B = 'fb490000-0000-4000-8000-00000000000b'
const U = {
  owner: 'fb490000-1111-4000-8000-000000000001',
  admin: 'fb490000-1111-4000-8000-000000000002',
  editor: 'fb490000-1111-4000-8000-000000000003',
  sales: 'fb490000-1111-4000-8000-000000000004',
  viewer: 'fb490000-1111-4000-8000-000000000005',
  finance: 'fb490000-1111-4000-8000-000000000006',
  suspended: 'fb490000-1111-4000-8000-000000000007', // 被停用的 EDITOR
  ownerB: 'fb490000-1111-4000-8000-0000000000b1',
}
type Who = keyof typeof U

const PA = 'fb490000-5000-4000-8000-00000000000a' // 甲的产品
const PB = 'fb490000-5000-4000-8000-00000000000b' // 乙的产品
const TIER = {
  aTier: 'fb490000-6000-4000-8000-000000000001',
  aRange: 'fb490000-6000-4000-8000-000000000002',
  aCost: 'fb490000-6000-4000-8000-000000000003',
  aFloor: 'fb490000-6000-4000-8000-000000000004',
  bTier: 'fb490000-6000-4000-8000-0000000000b1',
  bCost: 'fb490000-6000-4000-8000-0000000000b3',
}
const REV_A = 'fb490000-7000-4000-8000-000000000001'
const REV_B = 'fb490000-7000-4000-8000-0000000000b1'

let t: TestDb

class Rollback extends Error {}
async function rolledBack<R>(fn: (tx: Queryable) => Promise<R>): Promise<R> {
  let out: R | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as R
}

let sp = 0
type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string; message: string }
async function attempt(tx: Queryable, sql: string, params: unknown[] = []): Promise<Outcome> {
  const name = `b4r_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return { ok: true, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    return { ok: false, code: (e as { code?: string }).code ?? '?', message: (e as Error).message }
  }
}

async function asMember(tx: Queryable, who: Who, tenant: string = A): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant, U[who]],
  )
}
async function asPlatform(tx: Queryable): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_platform')
}
async function platformCount(tx: Queryable, sql: string, params: unknown[] = []): Promise<number> {
  await asPlatform(tx)
  const r = await tx.query<{ n: number }>(sql, params)
  await tx.query('RESET ROLE')
  return Number(r.rows[0]?.n)
}

function expectRlsDenied(o: Outcome, what: string): void {
  expect(o.ok, `${what}：应当被拒，实际执行成功`).toBe(false)
  if (!o.ok) {
    expect(o.code, `${what}：错误码（${o.message}）`).toBe('42501')
    expect(o.message, what).toMatch(/row-level security|permission denied|行级安全|权限/i)
  }
}

const insertTier = (tx: Queryable, tenant: string, product: string, minQty: number, price = 999): Promise<Outcome> =>
  attempt(tx, `INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor) VALUES ($1, $2, 'TIER', 'USD', $3, $4)`, [
    tenant,
    product,
    minQty,
    price,
  ])
const insertInternal = (tx: Queryable, kind: 'COST' | 'FLOOR', currency: string): Promise<Outcome> =>
  attempt(tx, `INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor) VALUES ($1, $2, $3, $4, 100)`, [A, PA, kind, currency])
const visibleKinds = async (tx: Queryable, tenant: string = A): Promise<string[]> =>
  (await tx.query<{ kind: string }>(`SELECT kind FROM price_tier WHERE tenant_id = $1 ORDER BY kind`, [tenant])).rows.map((r) => r.kind)

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-b4r-a', 'B4P A Co', '价格甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-b4r-b', 'B4P B Co', '价格乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `b4r-${k}@example.com`, `b4r ${k}`])
    }
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES
         ($1, $2, 'OWNER'), ($1, $3, 'ADMIN'), ($1, $4, 'EDITOR'), ($1, $5, 'SALES'), ($1, $6, 'VIEWER'), ($1, $7, 'FINANCE'), ($1, $8, 'EDITOR'),
         ($9, $10, 'OWNER')`,
      [A, U.owner, U.admin, U.editor, U.sales, U.viewer, U.finance, U.suspended, B, U.ownerB],
    )
    await tx.query(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2`, [A, U.suspended])
    await tx.query(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, '吸顶灯', 'b4r-ceiling'), ($3, $4, '风扇', 'b4r-fan')`, [PA, A, PB, B])
    await tx.query(
      `INSERT INTO price_tier (id, tenant_id, product_id, kind, currency, min_qty, price_minor, price_max_minor) VALUES
         ($1, $7, $8, 'TIER',  'USD', 100,  1999, NULL),
         ($2, $7, $8, 'RANGE', 'USD', NULL, 1500, 2500),
         ($3, $7, $8, 'COST',  'USD', NULL, 900,  NULL),
         ($4, $7, $8, 'FLOOR', 'USD', NULL, 1200, NULL),
         ($5, $9, $10, 'TIER', 'USD', 50,   3000, NULL),
         ($6, $9, $10, 'COST', 'USD', NULL, 1000, NULL)`,
      [TIER.aTier, TIER.aRange, TIER.aCost, TIER.aFloor, TIER.bTier, TIER.bCost, A, PA, B, PB],
    )
    await tx.query(
      `INSERT INTO product_revision (id, tenant_id, product_id, revision, snapshot, author_type) VALUES
         ($1, $2, $3, 1, '{"name_zh":"吸顶灯"}'::jsonb, 'SYSTEM'),
         ($4, $5, $6, 1, '{"name_zh":"风扇"}'::jsonb, 'SYSTEM')`,
      [REV_A, A, PA, REV_B, B, PB],
    )
    await tx.query('RESET ROLE')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

/** 程序会话：app_user、有租户、没有用户号、发起者 SYSTEM 或 BUYER（app_is_program_session 为真） */
async function asProgram(tx: Queryable, initiator: 'SYSTEM' | 'BUYER', tenant: string = A): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true), set_config('app.initiator', $2, true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant, initiator],
  )
  const p = await tx.query<{ p: boolean }>(`SELECT app_is_program_session() AS p`)
  expect(p.rows[0]?.p, `确认是程序会话（${initiator}）`).toBe(true)
}

describe.skipIf(!FULL)('审查补充 · product_revision 的读取要求 product.manage 读权限', () => {
  it('FINANCE（product.manage 无权限）读 product_revision 得 0 行（按 id 直接查也是）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'finance')
      expect((await tx.query(`SELECT id FROM product_revision`)).rowCount).toBe(0)
      expect((await tx.query(`SELECT id FROM product_revision WHERE id = $1`, [REV_A])).rowCount).toBe(0)
      expect((await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM product_revision WHERE product_id = $1`, [PA])).rows[0]?.n).toBe(0)
    })
  })

  it.each(['owner', 'editor', 'sales', 'viewer'] as Who[])('%s 照旧读得到本租户的版本（读不到乙的）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      const ids = (await tx.query<{ id: string }>(`SELECT id::text AS id FROM product_revision ORDER BY id`)).rows.map((r) => r.id)
      expect(ids).toEqual([REV_A])
    })
  })
})

describe.skipIf(!FULL)('审查补充 · 程序会话按发起者区分能否看 COST / FLOOR', () => {
  it('系统程序会话（SYSTEM）读得到本租户的 COST、FLOOR、TIER、RANGE，读不到乙的', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'SYSTEM')
      expect(await visibleKinds(tx)).toEqual(['COST', 'FLOOR', 'RANGE', 'TIER'])
      const r = await tx.query<{ id: string }>(`SELECT id::text AS id FROM price_tier WHERE id = ANY($1::uuid[]) ORDER BY id`, [[TIER.aCost, TIER.aFloor]])
      expect(r.rows.map((x) => x.id)).toEqual([TIER.aCost, TIER.aFloor].sort())
      expect(await visibleKinds(tx, B)).toEqual([])
    })
  })

  it('买家发起的程序会话（BUYER）读不到 COST / FLOOR（按 kind、id、聚合都不行），读得到 TIER / RANGE', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'BUYER')
      expect(await visibleKinds(tx)).toEqual(['RANGE', 'TIER'])
      const direct = await tx.query(`SELECT id FROM price_tier WHERE kind IN ('COST', 'FLOOR') OR id = ANY($1::uuid[])`, [[TIER.aCost, TIER.aFloor]])
      expect(direct.rowCount).toBe(0)
      const agg = await tx.query<{ m: string | null }>(`SELECT min(price_minor)::text AS m FROM price_tier WHERE product_id = $1`, [PA])
      expect(agg.rows[0]?.m, '聚合里混进了底价或成本价').toBe('1500')
    })
  })
})

describe.skipIf(!FULL)('审查补充 · 程序会话不能写价格和版本', () => {
  it('系统程序会话（SYSTEM）插入阶梯价、成本价：42501，库里没多出行', async () => {
    await rolledBack(async (tx) => {
      const before = await platformCount(tx, `SELECT count(*)::int AS n FROM price_tier WHERE tenant_id = $1`, [A])
      await asProgram(tx, 'SYSTEM')
      expectRlsDenied(await insertTier(tx, A, PA, 600), '系统程序会话插入阶梯价')
      await asProgram(tx, 'SYSTEM')
      expectRlsDenied(await insertInternal(tx, 'COST', 'EUR'), '系统程序会话插入成本价')
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM price_tier WHERE tenant_id = $1`, [A])).toBe(before)
    })
  })

  it('系统程序会话（SYSTEM）追加 product_revision：42501，版本数不变', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, 'SYSTEM')
      expectRlsDenied(
        await attempt(
          tx,
          `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, change_note)
           VALUES ($1, $2, 2, '{"name_zh":"x"}'::jsonb, 'SYSTEM', 'probe')`,
          [A, PA],
        ),
        '系统程序会话追加版本',
      )
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM product_revision WHERE tenant_id = $1`, [A])).toBe(1)
    })
  })
})
