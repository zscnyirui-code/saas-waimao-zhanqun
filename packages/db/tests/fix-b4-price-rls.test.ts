// FIX-B4-PRICE-RLS 验收：price_tier、product_revision 的行级安全按 product.manage 权限收紧（不再只按租户）。
//
// 期望值来自任务规格与 packages/core/src/authz.ts 的权限矩阵（不取自实现）：
//   product.manage：OWNER W、ADMIN W、EDITOR W、SALES R、FINANCE -、VIEWER R；数据库里对应 app_member_can(tenant, perm, mode)，
//   只认 membership.status = 'ACTIVE' 的成员。
//   * price_tier 的 INSERT / UPDATE / DELETE 只给 product.manage 写权限成员（OWNER、ADMIN、EDITOR）；
//     SALES、VIEWER、FINANCE、被停用的 EDITOR 直接写库被拒：插入 42501（行级安全）；UPDATE / DELETE 影响 0 行或报错都算拒绝，断言行未变。
//   * price_tier 中 COST、FLOOR 两类只对写权限成员可见；SALES、VIEWER、FINANCE 看不到。TIER、RANGE 对本租户成员照旧可见
//     （含 SALES、VIEWER；FINANCE 现状看得到，保持）。
//   * product_revision 的 INSERT 只给写权限成员（仍须作者为本人）；SALES、VIEWER、FINANCE 被拒。SELECT 保持本租户成员可读。
//   * 跨租户不变；app_platform 不受影响。
//
// 做法：库所有者（t.admin）以 app_platform 造数；每条探测在最后回滚的事务里，以 SET LOCAL ROLE app_user 加
// set_config(app.tenant_id / app.user_id / app.initiator=MEMBER) 模拟成员会话直接写库（绕开应用层，测的是数据库这一道）。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fb400000-0000-4000-8000-00000000000a'
const B = 'fb400000-0000-4000-8000-00000000000b'
const U = {
  owner: 'fb400000-1111-4000-8000-000000000001',
  admin: 'fb400000-1111-4000-8000-000000000002',
  editor: 'fb400000-1111-4000-8000-000000000003',
  sales: 'fb400000-1111-4000-8000-000000000004',
  viewer: 'fb400000-1111-4000-8000-000000000005',
  finance: 'fb400000-1111-4000-8000-000000000006',
  suspended: 'fb400000-1111-4000-8000-000000000007', // 被停用的 EDITOR
  ownerB: 'fb400000-1111-4000-8000-0000000000b1',
}
type Who = keyof typeof U
const WRITERS: Who[] = ['owner', 'admin', 'editor']
const NON_WRITERS: Who[] = ['sales', 'viewer', 'finance']

const PA = 'fb400000-5000-4000-8000-00000000000a' // 甲的产品
const PB = 'fb400000-5000-4000-8000-00000000000b' // 乙的产品
const TIER = {
  aTier: 'fb400000-6000-4000-8000-000000000001',
  aRange: 'fb400000-6000-4000-8000-000000000002',
  aCost: 'fb400000-6000-4000-8000-000000000003',
  aFloor: 'fb400000-6000-4000-8000-000000000004',
  bTier: 'fb400000-6000-4000-8000-0000000000b1',
  bCost: 'fb400000-6000-4000-8000-0000000000b3',
}
const REV_A = 'fb400000-7000-4000-8000-000000000001'
const REV_B = 'fb400000-7000-4000-8000-0000000000b1'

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
  const name = `b4p_${++sp}`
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
/** 库里的真实情况（app_platform 看得到全部） */
async function tierRow(tx: Queryable, id: string): Promise<{ price_minor: string } | undefined> {
  await asPlatform(tx)
  const r = await tx.query<{ price_minor: string }>(`SELECT price_minor::text AS price_minor FROM price_tier WHERE id = $1`, [id])
  await tx.query('RESET ROLE')
  return r.rows[0]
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
function expectOk(o: Outcome, what: string): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
}
/** UPDATE / DELETE 被拒：要么报错，要么影响 0 行 */
function expectNoEffect(o: Outcome, what: string): void {
  if (o.ok) expect(o.rowCount, `${what}：影响了 ${o.rowCount} 行`).toBe(0)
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
const insertRevision = (tx: Queryable, revision: number, author: string): Promise<Outcome> =>
  attempt(
    tx,
    `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id, change_note)
     VALUES ($1, $2, $3, '{"name_zh":"x"}'::jsonb, 'USER', $4, 'probe')`,
    [A, PA, revision, author],
  )

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-b4p-a', 'B4P A Co', '价格甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-b4p-b', 'B4P B Co', '价格乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `b4p-${k}@example.com`, `b4p ${k}`])
    }
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES
         ($1, $2, 'OWNER'), ($1, $3, 'ADMIN'), ($1, $4, 'EDITOR'), ($1, $5, 'SALES'), ($1, $6, 'VIEWER'), ($1, $7, 'FINANCE'), ($1, $8, 'EDITOR'),
         ($9, $10, 'OWNER')`,
      [A, U.owner, U.admin, U.editor, U.sales, U.viewer, U.finance, U.suspended, B, U.ownerB],
    )
    await tx.query(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2`, [A, U.suspended])
    await tx.query(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, '吸顶灯', 'b4p-ceiling'), ($3, $4, '风扇', 'b4p-fan')`, [PA, A, PB, B])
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

describe.skipIf(!FULL)('FIX-B4-PRICE-RLS · price_tier 写入按 product.manage 写权限', () => {
  it.each(WRITERS)('%s（写权限）可以插入、修改、删除阶梯价，也能写 COST / FLOOR', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(await insertTier(tx, A, PA, 500), `${who} 插入阶梯价`)
      expectOk(await insertInternal(tx, 'COST', 'EUR'), `${who} 插入成本价`)
      expectOk(await insertInternal(tx, 'FLOOR', 'EUR'), `${who} 插入底价`)
      const upd = await attempt(tx, `UPDATE price_tier SET price_minor = 1888 WHERE id = $1`, [TIER.aTier])
      expectOk(upd, `${who} 修改阶梯价`)
      expect(upd.ok && upd.rowCount).toBe(1)
      const updCost = await attempt(tx, `UPDATE price_tier SET price_minor = 950 WHERE id = $1`, [TIER.aCost])
      expect(updCost.ok && updCost.rowCount, `${who} 修改成本价`).toBe(1)
      const del = await attempt(tx, `DELETE FROM price_tier WHERE id = $1`, [TIER.aRange])
      expect(del.ok && del.rowCount, `${who} 删除价格区间`).toBe(1)
      expect((await tierRow(tx, TIER.aTier))?.price_minor).toBe('1888')
      expect(await tierRow(tx, TIER.aRange)).toBeUndefined()
    })
  })

  it.each(NON_WRITERS)('%s（无写权限）插入阶梯价或内部价：以 42501 行级安全被拒，库里没多出行', async (who) => {
    await rolledBack(async (tx) => {
      const before = await platformCount(tx, `SELECT count(*)::int AS n FROM price_tier WHERE tenant_id = $1`, [A])
      await asMember(tx, who)
      expectRlsDenied(await insertTier(tx, A, PA, 700), `${who} 插入阶梯价`)
      expectRlsDenied(await insertInternal(tx, 'COST', 'GBP'), `${who} 插入成本价`)
      expectRlsDenied(await insertInternal(tx, 'FLOOR', 'GBP'), `${who} 插入底价`)
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM price_tier WHERE tenant_id = $1`, [A])).toBe(before)
    })
  })

  it.each(NON_WRITERS)('%s（无写权限）修改、删除价格：不生效，行原样保留', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      for (const id of [TIER.aTier, TIER.aRange, TIER.aCost, TIER.aFloor]) {
        expectNoEffect(await attempt(tx, `UPDATE price_tier SET price_minor = 1 WHERE id = $1`, [id]), `${who} 修改 ${id}`)
        expectNoEffect(await attempt(tx, `DELETE FROM price_tier WHERE id = $1`, [id]), `${who} 删除 ${id}`)
      }
      expectNoEffect(await attempt(tx, `UPDATE price_tier SET price_minor = price_minor + 1 WHERE tenant_id = $1`, [A]), `${who} 整表改价`)
      expectNoEffect(await attempt(tx, `DELETE FROM price_tier WHERE tenant_id = $1`, [A]), `${who} 整表删除`)
      expect((await tierRow(tx, TIER.aTier))?.price_minor).toBe('1999')
      expect((await tierRow(tx, TIER.aRange))?.price_minor).toBe('1500')
      expect((await tierRow(tx, TIER.aCost))?.price_minor).toBe('900')
      expect((await tierRow(tx, TIER.aFloor))?.price_minor).toBe('1200')
    })
  })

  it('被停用（SUSPENDED）的 EDITOR：插入被拒（42501），修改、删除不生效', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'suspended')
      expectRlsDenied(await insertTier(tx, A, PA, 800), '停用的编辑插入阶梯价')
      expectNoEffect(await attempt(tx, `UPDATE price_tier SET price_minor = 1 WHERE id = $1`, [TIER.aTier]), '停用的编辑改价')
      expectNoEffect(await attempt(tx, `DELETE FROM price_tier WHERE id = $1`, [TIER.aTier]), '停用的编辑删价')
      expect((await tierRow(tx, TIER.aTier))?.price_minor).toBe('1999')
    })
  })

  it('无写权限的成员不能借 UPDATE 把阶梯价改成成本价、或把行挪到别的租户', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'sales')
      // 换成不撞唯一约束的币种：若被放行就会真的成功，失败只能来自权限
      const toCost = await attempt(tx, `UPDATE price_tier SET kind = 'COST', min_qty = NULL, currency = 'JPY' WHERE id = $1`, [TIER.aTier])
      if (!toCost.ok) expect(toCost.code, toCost.message).toBe('42501')
      expectNoEffect(toCost, '业务把阶梯价改成成本价')
      await asMember(tx, 'owner')
      const moved = await attempt(tx, `UPDATE price_tier SET tenant_id = $1 WHERE id = $2`, [B, TIER.aTier])
      if (moved.ok) expect(moved.rowCount).toBe(0)
      else expect(moved.code).toBe('42501')
      await asPlatform(tx)
      const r = await tx.query<{ tenant_id: string; kind: string }>(`SELECT tenant_id::text AS tenant_id, kind FROM price_tier WHERE id = $1`, [TIER.aTier])
      expect(r.rows[0]).toEqual({ tenant_id: A, kind: 'TIER' })
    })
  })
})

describe.skipIf(!FULL)('FIX-B4-PRICE-RLS · price_tier 的 COST / FLOOR 只对写权限成员可见', () => {
  it.each(WRITERS)('%s 看得到本租户全部四类价格', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expect(await visibleKinds(tx)).toEqual(['COST', 'FLOOR', 'RANGE', 'TIER'])
    })
  })

  it.each(['sales', 'viewer'] as Who[])('%s（读权限）只看得到 TIER、RANGE，按 kind 或 id 直接查 COST / FLOOR 也是 0 行', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expect(await visibleKinds(tx)).toEqual(['RANGE', 'TIER'])
      const direct = await tx.query(`SELECT id FROM price_tier WHERE kind IN ('COST', 'FLOOR') OR id = ANY($1::uuid[])`, [[TIER.aCost, TIER.aFloor]])
      expect(direct.rowCount).toBe(0)
      const agg = await tx.query<{ m: string | null }>(`SELECT min(price_minor)::text AS m FROM price_tier WHERE product_id = $1`, [PA])
      expect(agg.rows[0]?.m, '聚合里混进了底价或成本价').toBe('1500')
    })
  })

  it('FINANCE（product.manage 无权限）看不到 COST / FLOOR；TIER、RANGE 保持现状可见', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'finance')
      const kinds = await visibleKinds(tx)
      expect(kinds).not.toContain('COST')
      expect(kinds).not.toContain('FLOOR')
      expect(kinds).toEqual(['RANGE', 'TIER'])
    })
  })

  it('被停用的 EDITOR 看不到 COST / FLOOR', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'suspended')
      const kinds = await visibleKinds(tx)
      expect(kinds).not.toContain('COST')
      expect(kinds).not.toContain('FLOOR')
    })
  })
})

describe.skipIf(!FULL)('FIX-B4-PRICE-RLS · product_revision 追加按 product.manage 写权限', () => {
  it.each(WRITERS)('%s（写权限）能以本人为作者追加版本', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectOk(await insertRevision(tx, 2, U[who]), `${who} 追加版本`)
    })
  })

  it('写权限成员仍不能以别人为作者追加版本（原有触发器不回退）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'editor')
      const o = await insertRevision(tx, 2, U.owner)
      expect(o.ok, '编辑以所有者为作者追加版本').toBe(false)
    })
  })

  it.each(NON_WRITERS)('%s（无写权限）以本人为作者追加版本：以 42501 行级安全被拒', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      expectRlsDenied(await insertRevision(tx, 2, U[who]), `${who} 追加版本`)
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM product_revision WHERE tenant_id = $1`, [A])).toBe(1)
    })
  })

  it('被停用的 EDITOR 追加版本被拒', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'suspended')
      const o = await insertRevision(tx, 2, U.suspended)
      expect(o.ok, '停用的编辑追加版本').toBe(false)
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM product_revision WHERE tenant_id = $1`, [A])).toBe(1)
    })
  })

  it.each(['owner', 'editor', 'sales', 'viewer'] as Who[])('%s 照旧读得到本租户的版本历史（读不到乙的）', async (who) => {
    await rolledBack(async (tx) => {
      await asMember(tx, who)
      const ids = (await tx.query<{ id: string }>(`SELECT id::text AS id FROM product_revision ORDER BY id`)).rows.map((r) => r.id)
      expect(ids).toEqual([REV_A])
    })
  })

  it('契约不回退：app_user 对 product_revision 只有 SELECT、INSERT，没有 UPDATE / DELETE；两张表仍强制行级安全', async () => {
    const r = await t.admin.query<Record<string, boolean>>(
      `SELECT has_table_privilege('app_user', 'product_revision', 'SELECT') AS rev_sel,
              has_table_privilege('app_user', 'product_revision', 'INSERT') AS rev_ins,
              has_table_privilege('app_user', 'product_revision', 'UPDATE') AS rev_upd,
              has_table_privilege('app_user', 'product_revision', 'DELETE') AS rev_del,
              (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'product_revision'::regclass) AS rev_forced,
              (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'price_tier'::regclass) AS tier_forced`,
    )
    expect(r.rows[0]).toEqual({ rev_sel: true, rev_ins: true, rev_upd: false, rev_del: false, rev_forced: true, tier_forced: true })
  })
})

describe.skipIf(!FULL)('FIX-B4-PRICE-RLS · 跨租户与平台角色不变', () => {
  it('甲的所有者在甲的上下文里读不到乙的任何价格（含 TIER），也改不了、删不了、插不进', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expect(await visibleKinds(tx, B)).toEqual([])
      expectNoEffect(await attempt(tx, `UPDATE price_tier SET price_minor = 1 WHERE tenant_id = $1`, [B]), '改乙的价格')
      expectNoEffect(await attempt(tx, `DELETE FROM price_tier WHERE tenant_id = $1`, [B]), '删乙的价格')
      expectRlsDenied(await insertTier(tx, B, PB, 900), '插一行写着乙租户的价格')
      // 作者触发器（当前用户不是乙的成员）或行级安全先拦都可以：只要求被拒、乙的版本数不变
      const revB = await attempt(
        tx,
        `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id) VALUES ($1, $2, 2, '{}'::jsonb, 'USER', $3)`,
        [B, PB, U.owner],
      )
      expect(revB.ok, '给乙的产品追加版本').toBe(false)
      expect(await platformCount(tx, `SELECT count(*)::int AS n FROM product_revision WHERE tenant_id = $1`, [B])).toBe(1)
      expect((await tierRow(tx, TIER.bTier))?.price_minor).toBe('3000')
    })
  })

  it('甲的所有者把租户上下文换成乙：不是乙的成员，读不到乙的 COST，也写不进', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner', B)
      const kinds = await visibleKinds(tx, B)
      expect(kinds).not.toContain('COST')
      expectRlsDenied(await insertTier(tx, B, PB, 901), '以乙上下文插价格')
      expectNoEffect(await attempt(tx, `UPDATE price_tier SET price_minor = 1 WHERE id = $1`, [TIER.bTier]), '以乙上下文改价格')
      expect((await tierRow(tx, TIER.bTier))?.price_minor).toBe('3000')
    })
  })

  it('乙的所有者在乙的上下文里照常看得到乙的 COST、能改价（只看得到乙的）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'ownerB', B)
      expect(await visibleKinds(tx, B)).toEqual(['COST', 'TIER'])
      expect(await visibleKinds(tx, A)).toEqual([])
      const upd = await attempt(tx, `UPDATE price_tier SET price_minor = 1100 WHERE id = $1`, [TIER.bCost])
      expect(upd.ok && upd.rowCount).toBe(1)
    })
  })

  it('app_platform 不受影响：看得到两家全部价格与版本，能增改删价格', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      const kinds = (
        await tx.query<{ k: string }>(`SELECT tenant_id::text || ':' || kind AS k FROM price_tier WHERE tenant_id IN ($1, $2) ORDER BY 1`, [A, B])
      ).rows.map((r) => r.k)
      expect(kinds).toEqual([`${A}:COST`, `${A}:FLOOR`, `${A}:RANGE`, `${A}:TIER`, `${B}:COST`, `${B}:TIER`].sort())
      expect((await tx.query(`SELECT 1 FROM product_revision WHERE id IN ($1, $2)`, [REV_A, REV_B])).rowCount).toBe(2)
      expectOk(await insertTier(tx, A, PA, 1000), '平台插入阶梯价')
      const upd = await attempt(tx, `UPDATE price_tier SET price_minor = 777 WHERE id = $1`, [TIER.aFloor])
      expect(upd.ok && upd.rowCount).toBe(1)
      const del = await attempt(tx, `DELETE FROM price_tier WHERE id = $1`, [TIER.bCost])
      expect(del.ok && del.rowCount).toBe(1)
    })
  })
})
