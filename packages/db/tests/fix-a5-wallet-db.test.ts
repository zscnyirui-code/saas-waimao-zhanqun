// FIX-A5-WALLET-DB 验收：转账充值申报（topup 的 MANUAL + PENDING）每个租户同时最多 5 笔，数据库层兜底（app_user 直接写库也拦得住）。
//
// 期望值来自任务规格（不取自实现）：
//   1. 商户（app_user，本租户在任成员，钱包写权限的角色：packages/core/src/authz.ts 里 wallet.manage 为 W 的 OWNER、FINANCE）
//      已有 5 笔 MANUAL + PENDING 时，再插第 6 笔报 P0001，数量仍为 5；只有 4 笔时第 5 笔成功。
//   2. 只数 MANUAL + PENDING：ONLINE 方式、非 PENDING（CANCELLED / FAILED / EXPIRED）的不计入，ONLINE 也不受此上限。
//      商户只能以 PENDING 新建充值（0151 的 merchant_pending_only），非 PENDING 的由平台造出。
//   3. app_platform 插入不受此上限。
//   4. 跨租户：乙的 5 笔不影响甲。
//   5. 原有错误类型不变：给别的租户插 topup 仍是行级安全错误（42501），不是 P0001。
//
// 造数参考 tests/sql/0151_a5_wallet_ledger.sql 与 apps/admin/src/server/dev-preview.ts 的 seedPreviewWallet：钱包由平台代开（美元）。
// 每条探测在最后回滚的事务里，以 SET LOCAL ROLE app_user 加 set_config 模拟成员会话直接写库。
// 夹具写法复制自 fix-a2-member-rls.test.ts / fix-b4-price-rls.test.ts（不 import）。
// 并发（两个会话同时插第 5、6 笔）在 PGlite 单连接上无法验证，未覆盖；只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fa500000-0000-4000-8000-00000000000a'
const B = 'fa500000-0000-4000-8000-00000000000b'
const U = {
  owner: 'fa500000-1111-4000-8000-000000000001',
  finance: 'fa500000-1111-4000-8000-000000000002',
  ownerB: 'fa500000-1111-4000-8000-0000000000b1',
  staff: 'fa500000-1111-4000-8000-00000000000f',
}
type Who = keyof typeof U
const WALLET_WRITERS = ['owner', 'finance'] as const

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
  const name = `a5w_${++sp}`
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

function expectOk(o: Outcome, what: string): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
}
function expectCode(o: Outcome, code: string, what: string): void {
  expect(o.ok ? 'ok（应当被拒）' : o.code, `${what}${o.ok ? '' : `（${o.message}）`}`).toBe(code)
}

/** 成员以 app_user 申报一笔转账充值（MANUAL + PENDING） */
const declareManual = (tx: Queryable, who: Who, tenant: string = A, amount = 10000): Promise<Outcome> =>
  attempt(tx, `INSERT INTO topup (tenant_id, currency, method, amount_minor, note, created_by) VALUES ($1, 'USD', 'MANUAL', $2, 'probe', $3)`, [
    tenant,
    amount,
    U[who],
  ])
/** 成员以 app_user 发起一笔在线充值（ONLINE + PENDING） */
const startOnline = (tx: Queryable, who: Who, tenant: string = A): Promise<Outcome> =>
  attempt(tx, `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, created_by) VALUES ($1, 'USD', 'ONLINE', 20000, 'sandbox_pay', $2)`, [
    tenant,
    U[who],
  ])
/** 平台直接造 n 笔 MANUAL + PENDING，返回编号；status 不是 PENDING 时随后改成该状态 */
async function platformSeedManual(
  tx: Queryable,
  tenant: string,
  n: number,
  status: 'PENDING' | 'CANCELLED' | 'FAILED' | 'EXPIRED' = 'PENDING',
): Promise<string[]> {
  await asPlatform(tx)
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', $2, 'seed') RETURNING id::text AS id`,
      [tenant, 5000 + i],
    )
    const id = r.rows[0]?.id
    if (!id) throw new Error('造数失败：没有返回编号')
    ids.push(id)
  }
  if (status !== 'PENDING') await tx.query(`UPDATE topup SET status = $2 WHERE id = ANY($1::uuid[])`, [ids, status])
  await tx.query('RESET ROLE')
  return ids
}
async function pendingManual(tx: Queryable, tenant: string): Promise<number> {
  await asPlatform(tx)
  const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM topup WHERE tenant_id = $1 AND method = 'MANUAL' AND status = 'PENDING'`, [tenant])
  await tx.query('RESET ROLE')
  return Number(r.rows[0]?.n)
}
async function topupCount(tx: Queryable, tenant: string): Promise<number> {
  await asPlatform(tx)
  const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM topup WHERE tenant_id = $1`, [tenant])
  await tx.query('RESET ROLE')
  return Number(r.rows[0]?.n)
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-a5w-a', 'A5W A Co', '钱包甲', 'MY', 'lighting', '1.0'),
         ($2, 'fix-a5w-b', 'A5W B Co', '钱包乙', 'VN', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `a5w-${k.toLowerCase()}@example.com`, `a5w ${k}`])
    }
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [U.staff])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($1, $3, 'FINANCE'), ($4, $5, 'OWNER')`, [
      A,
      U.owner,
      U.finance,
      B,
      U.ownerB,
    ])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [A, B])
    await tx.query('RESET ROLE')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A5-WALLET-DB · 转账充值申报同时最多 5 笔待入账', () => {
  it.each(WALLET_WRITERS)('%s：已有 5 笔待入账的转账申报时，第 6 笔报 P0001，数量仍为 5', async (who) => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 5)
      await asMember(tx, who)
      expectCode(await declareManual(tx, who), 'P0001', `${who} 申报第 6 笔`)
      expect(await pendingManual(tx, A)).toBe(5)
    })
  })

  it.each(WALLET_WRITERS)('%s：只有 4 笔时第 5 笔成功', async (who) => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 4)
      await asMember(tx, who)
      expectOk(await declareManual(tx, who), `${who} 申报第 5 笔`)
      expect(await pendingManual(tx, A)).toBe(5)
    })
  })

  it('商户自己连续申报：前 5 笔成功，第 6、7 笔都报 P0001，数量停在 5', async () => {
    await rolledBack(async (tx) => {
      for (let i = 1; i <= 5; i++) {
        await asMember(tx, i % 2 === 0 ? 'finance' : 'owner')
        expectOk(await declareManual(tx, i % 2 === 0 ? 'finance' : 'owner', A, 1000 + i), `第 ${i} 笔`)
      }
      for (const n of [6, 7]) {
        await asMember(tx, 'owner')
        expectCode(await declareManual(tx, 'owner', A, 2000 + n), 'P0001', `第 ${n} 笔`)
      }
      expect(await pendingManual(tx, A)).toBe(5)
    })
  })

  it('满 5 笔后平台把其中一笔标为已取消：商户又能申报 1 笔，再多一笔又报 P0001', async () => {
    await rolledBack(async (tx) => {
      const ids = await platformSeedManual(tx, A, 5)
      await asPlatform(tx)
      await tx.query(`UPDATE topup SET status = 'CANCELLED' WHERE id = $1`, [ids[0]])
      await asMember(tx, 'owner')
      expectOk(await declareManual(tx, 'owner'), '腾出一个名额后申报')
      await asMember(tx, 'owner')
      expectCode(await declareManual(tx, 'owner'), 'P0001', '再多申报一笔')
      expect(await pendingManual(tx, A)).toBe(5)
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A5-WALLET-DB · 只数 MANUAL + PENDING', () => {
  it('已结束的转账申报（CANCELLED、FAILED、EXPIRED 各 2 笔）不计入：商户仍能申报 5 笔，第 6 笔才报 P0001', async () => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 2, 'CANCELLED')
      await platformSeedManual(tx, A, 2, 'FAILED')
      await platformSeedManual(tx, A, 2, 'EXPIRED')
      for (let i = 1; i <= 5; i++) {
        await asMember(tx, 'owner')
        expectOk(await declareManual(tx, 'owner', A, 3000 + i), `第 ${i} 笔`)
      }
      await asMember(tx, 'owner')
      expectCode(await declareManual(tx, 'owner'), 'P0001', '第 6 笔')
      expect(await pendingManual(tx, A)).toBe(5)
      expect(await topupCount(tx, A)).toBe(11)
    })
  })

  it('待入账的在线充值（ONLINE + PENDING）不计入：商户已发起 6 笔在线充值后仍能申报 5 笔转账', async () => {
    await rolledBack(async (tx) => {
      for (let i = 1; i <= 6; i++) {
        await asMember(tx, 'owner')
        expectOk(await startOnline(tx, 'owner'), `在线充值第 ${i} 笔`)
      }
      for (let i = 1; i <= 5; i++) {
        await asMember(tx, 'finance')
        expectOk(await declareManual(tx, 'finance', A, 4000 + i), `转账申报第 ${i} 笔`)
      }
      await asMember(tx, 'finance')
      expectCode(await declareManual(tx, 'finance'), 'P0001', '转账申报第 6 笔')
      expect(await pendingManual(tx, A)).toBe(5)
    })
  })

  it('在线充值不受此上限：已有 5 笔待入账的转账申报时，商户仍能发起在线充值', async () => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 5)
      await asMember(tx, 'owner')
      expectOk(await startOnline(tx, 'owner'), '满 5 笔转账申报后发起在线充值')
      await asMember(tx, 'finance')
      expectOk(await startOnline(tx, 'finance'), '再发起一笔在线充值')
      expect(await pendingManual(tx, A)).toBe(5)
      expect(await topupCount(tx, A)).toBe(7)
    })
  })
})

// ---------------------------------------------------------------------
describe.skipIf(!FULL)('FIX-A5-WALLET-DB · 平台不受限、跨租户互不影响、原有错误类型不变', () => {
  it('app_platform 插入不受上限：已有 5 笔时平台再代录 2 笔成功（共 7 笔）；之后商户申报仍报 P0001', async () => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 5)
      await asPlatform(tx)
      for (const n of [6, 7]) {
        expectOk(
          await attempt(tx, `INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', $2, 'staff')`, [A, 6000 + n]),
          `平台代录第 ${n} 笔`,
        )
      }
      expect(await pendingManual(tx, A)).toBe(7)
      await asMember(tx, 'owner')
      expectCode(await declareManual(tx, 'owner'), 'P0001', '平台代录后商户再申报')
      expect(await pendingManual(tx, A)).toBe(7)
    })
  })

  it('跨租户：乙已有 5 笔待入账的转账申报，甲的商户仍能申报 5 笔', async () => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, B, 5)
      for (let i = 1; i <= 5; i++) {
        await asMember(tx, 'owner')
        expectOk(await declareManual(tx, 'owner', A, 7000 + i), `甲第 ${i} 笔`)
      }
      expect(await pendingManual(tx, A)).toBe(5)
      expect(await pendingManual(tx, B)).toBe(5)
    })
  })

  it('跨租户：甲满 5 笔不影响乙的商户申报', async () => {
    await rolledBack(async (tx) => {
      await platformSeedManual(tx, A, 5)
      await asMember(tx, 'ownerB', B)
      expectOk(await declareManual(tx, 'ownerB', B), '乙申报')
      expect(await pendingManual(tx, B)).toBe(1)
    })
  })

  it('给别的租户插转账申报仍是行级安全错误 42501（乙已满 5 笔、甲也满 5 笔时都一样），不是 P0001', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await declareManual(tx, 'owner', B), '42501', '甲给乙插（乙 0 笔）')
      await platformSeedManual(tx, B, 5)
      await platformSeedManual(tx, A, 5)
      await asMember(tx, 'owner')
      const o = await declareManual(tx, 'owner', B)
      expectCode(o, '42501', '甲给乙插（双方都满 5 笔）')
      if (!o.ok) expect(o.message).toMatch(/row-level security|行级安全/i)
      expect(await pendingManual(tx, B)).toBe(5)
    })
  })
})
