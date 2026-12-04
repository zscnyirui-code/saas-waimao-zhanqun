// FIX-E1-COMMENT-RLS 验收：报价留言（quote_comment）对买家端（app_public）的读写必须绑定报价令牌。
//
// 期望值来自任务规格（不取自实现）：
//   买家只能读、写“凭当前事务交出的令牌能看到的那张报价”的留言，等价于 quote 表 buyer_read 策略能看见该报价：
//   tenant_id = app_tenant_id()、令牌哈希匹配，且状态 ACCEPTED，或 SENT / VIEWED 且 valid_until 未过。
//   其余（没交令牌、令牌不足 20 字符、令牌错误、过期、草稿、已标过期、令牌被换掉、别家租户）一律读到 0 行、插入以 42501 被拒。
//   商户（app_user）照旧读写本租户全部留言；app_public 仍只有 SELECT 与 (tenant_id, quote_id, body) 的 INSERT 列权限，没有 UPDATE / DELETE。
//
// 做法：库所有者（t.admin）在事务里临时 DISABLE TRIGGER USER，以 app_platform 直接造出各状态的报价与留言（状态机造不出“已过期”这类数据）。
// 每条探测都在最后回滚的事务里跑，探测之间互不污染；以 SET LOCAL ROLE 切换角色，set_config(…, true) 交出租户与令牌。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fe1c0000-0000-4000-8000-00000000000a'
const B = 'fe1c0000-0000-4000-8000-00000000000b'
const UA = 'fe1c0000-1111-4000-8000-00000000000a'
const UB = 'fe1c0000-1111-4000-8000-00000000000b'

// 令牌：都不短于 20 个字符（SHORT 除外）
const tok = (s: string): string => `tok-${s}-`.padEnd(43, 'x')
const T = {
  q1: tok('sent-1'),
  q2: tok('sent-2'),
  acc: tok('accepted'),
  late: tok('sent-past-valid'),
  draft: tok('draft'),
  viewed: tok('viewed'),
  viewedNew: tok('viewed-rotated'),
  expired: tok('expired-status'),
  qb: tok('tenant-b'),
  wrong: tok('nobody-has-this'),
}
/** 19 个字符：库里确有报价的哈希正好等于它，但长度不足 20，不能放行 */
const SHORT = 'short-token-19chars'
const sha = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

const Q = {
  q1: 'fe1c0000-7000-4000-8000-000000000001', // SENT，有效期未过
  q2: 'fe1c0000-7000-4000-8000-000000000002', // SENT，有效期未过（同租户另一张）
  acc: 'fe1c0000-7000-4000-8000-000000000003', // ACCEPTED（有效期早已过，仍可访问）
  late: 'fe1c0000-7000-4000-8000-000000000004', // SENT，有效期已过（系统还没标过期）
  draft: 'fe1c0000-7000-4000-8000-000000000005', // DRAFT，带着令牌哈希
  viewed: 'fe1c0000-7000-4000-8000-000000000006', // VIEWED，有效期未过（用来换令牌）
  expired: 'fe1c0000-7000-4000-8000-000000000007', // EXPIRED
  short: 'fe1c0000-7000-4000-8000-000000000008', // SENT，令牌是 19 个字符的那个
  qb: 'fe1c0000-7000-4000-8000-0000000000b1', // 乙租户，SENT，有效期未过
}
const A_QUOTES = ['q1', 'q2', 'acc', 'late', 'draft', 'viewed', 'expired', 'short'] as const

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
  const name = `e1c_${++sp}`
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

/** 切到买家端：租户上下文 + 令牌（token 为 null 时不交令牌） */
async function asBuyer(tx: Queryable, tenant: string, token: string | null): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_public')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true), set_config('app.staff_id', '', true),
            set_config('app.initiator', '', true), set_config('app.buyer_token', $2, true)`,
    [tenant, token ?? ''],
  )
}
async function asMember(tx: Queryable, tenant: string, user: string): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
            set_config('app.staff_id', '', true), set_config('app.buyer_token', '', true)`,
    [tenant, user],
  )
}
/** 库里真实有多少条（app_platform 的 platform_all 策略看得到全部） */
async function platformCount(tx: Queryable, where: string, params: unknown[]): Promise<number> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_platform')
  const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM quote_comment WHERE ${where}`, params)
  await tx.query('RESET ROLE')
  return Number(r.rows[0]?.n)
}

const visibleQuoteIds = async (tx: Queryable): Promise<string[]> =>
  (await tx.query<{ quote_id: string }>(`SELECT DISTINCT quote_id::text AS quote_id FROM quote_comment ORDER BY 1`)).rows.map((r) => r.quote_id)
const countFor = async (tx: Queryable, quoteId: string): Promise<number> =>
  Number((await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM quote_comment WHERE quote_id = $1`, [quoteId])).rows[0]?.n)
const insertComment = (tx: Queryable, tenant: string, quoteId: string, body: string): Promise<Outcome> =>
  attempt(tx, `INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ($1, $2, $3)`, [tenant, quoteId, body])

/** 插入必须以行级安全（或权限）被拒：42501 */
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

/** 买家凭 token（在 tenant 上下文下）访问 quoteId 的留言被完全拒绝：读 0 行、插入 42501、库里没多出行 */
async function expectBuyerLockedOut(tenant: string, token: string | null, quoteId: string, quoteTenant: string, label: string): Promise<void> {
  await rolledBack(async (tx) => {
    const before = await platformCount(tx, 'quote_id = $1', [quoteId])
    expect(before, `造数据：${label} 那张报价原本就有留言`).toBeGreaterThan(0)
    await asBuyer(tx, tenant, token)
    expect(await countFor(tx, quoteId), `${label}：读到了留言`).toBe(0)
    expect(await visibleQuoteIds(tx), `${label}：整表读到了留言`).not.toContain(quoteId)
    expectRlsDenied(await insertComment(tx, quoteTenant, quoteId, `probe ${label}`), `${label}：插入留言`)
    expect(await platformCount(tx, 'quote_id = $1', [quoteId]), `${label}：库里多出了留言`).toBe(before)
  })
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-e1c-a', 'E1C A Co', '留言甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-e1c-b', 'E1C B Co', '留言乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'e1c-a@example.com', '甲老板'), ($2, 'e1c-b@example.com', '乙老板')`, [
      UA,
      UB,
    ])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($3, $4, 'OWNER')`, [A, UA, B, UB])
    await tx.query('RESET ROLE')

    // 报价：状态机造不出“有效期已过”的数据，临时停掉用户触发器直接写
    await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
    await tx.query('ALTER TABLE quote_comment DISABLE TRIGGER USER')
    await tx.query('SET LOCAL ROLE app_platform')
    const ins = (id: string, tenant: string, approver: string, status: string, seq: number | null, validSql: string, token: string | null) =>
      tx.query(
        `INSERT INTO quote (id, tenant_id, kind, status, number_year, number_seq, currency, approved_by, sent_at, valid_until,
                            first_viewed_at, accepted_at, expired_at, public_token_hash, created_by)
         VALUES ($1, $2, 'QUOTE', $3, CASE WHEN $4::int IS NULL THEN NULL ELSE 2026 END, $4::int, 'USD',
                 CASE WHEN $3 = 'DRAFT' THEN NULL ELSE $5::uuid END,
                 CASE WHEN $3 = 'DRAFT' THEN NULL ELSE now() - interval '10 days' END,
                 ${validSql},
                 CASE WHEN $3 IN ('VIEWED', 'ACCEPTED') THEN now() - interval '5 days' END,
                 CASE WHEN $3 = 'ACCEPTED' THEN now() - interval '4 days' END,
                 CASE WHEN $3 = 'EXPIRED' THEN now() - interval '1 day' END,
                 $6, $5::uuid)`,
        [id, tenant, status, seq, approver, token === null ? null : sha(token)],
      )
    await ins(Q.q1, A, UA, 'SENT', 1, `now() + interval '30 days'`, T.q1)
    await ins(Q.q2, A, UA, 'SENT', 2, `now() + interval '30 days'`, T.q2)
    await ins(Q.acc, A, UA, 'ACCEPTED', 3, `now() - interval '2 days'`, T.acc)
    await ins(Q.late, A, UA, 'SENT', 4, `now() - interval '1 hour'`, T.late)
    await ins(Q.draft, A, UA, 'DRAFT', null, 'NULL', T.draft)
    await ins(Q.viewed, A, UA, 'VIEWED', 6, `now() + interval '30 days'`, T.viewed)
    await ins(Q.expired, A, UA, 'EXPIRED', 7, `now() - interval '2 days'`, T.expired)
    await ins(Q.short, A, UA, 'SENT', 8, `now() + interval '30 days'`, SHORT)
    await ins(Q.qb, B, UB, 'SENT', 1, `now() + interval '30 days'`, T.qb)
    for (const k of A_QUOTES) {
      await tx.query(`INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ($1, $2, $3)`, [A, Q[k], `seed comment on ${k}`])
    }
    await tx.query(`INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ($1, $2, 'seed comment on qb')`, [B, Q.qb])
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
    await tx.query('ALTER TABLE quote_comment ENABLE TRIGGER USER')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

describe.skipIf(!FULL)('FIX-E1-COMMENT-RLS · 买家端留言绑定报价令牌', () => {
  it('造数据自检：凭令牌在 quote 表上恰好看得到 q1、q2、acc、viewed（buyer_read 的基准）', async () => {
    const seen: string[] = []
    for (const k of A_QUOTES) {
      const token = k === 'short' ? SHORT : T[k]
      const n = await rolledBack(async (tx) => {
        await asBuyer(tx, A, token)
        return (await tx.query(`SELECT id FROM quote WHERE id = $1`, [Q[k]])).rowCount
      })
      if (n === 1) seen.push(k)
    }
    expect(seen.sort()).toEqual(['acc', 'q1', 'q2', 'viewed'])
  })

  it('凭 q1 的令牌：只读得到 q1 的留言，同租户其他报价（q2、已接受、过期、草稿……）的留言一条也读不到', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.q1)
      expect(await visibleQuoteIds(tx)).toEqual([Q.q1])
      expect(await countFor(tx, Q.q1)).toBe(1)
      expect(await countFor(tx, Q.q2)).toBe(0)
      expect(await countFor(tx, Q.acc)).toBe(0)
    })
  })

  it('凭 q1 的令牌给 q1 留言成功，之后凭同一令牌读得到这条新留言', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.q1)
      expectOk(await insertComment(tx, A, Q.q1, 'Can you do 500 pcs?'), '凭 q1 令牌给 q1 留言')
      const bodies = (await tx.query<{ body: string }>(`SELECT body FROM quote_comment WHERE quote_id = $1 ORDER BY body`, [Q.q1])).rows.map((r) => r.body)
      expect(bodies).toContain('Can you do 500 pcs?')
      expect(await platformCount(tx, 'quote_id = $1', [Q.q1])).toBe(2)
    })
  })

  it('用 q1 的令牌给同租户的 q2 插留言：以 42501 被拒，q2 的留言数不变', async () => {
    await expectBuyerLockedOut(A, T.q1, Q.q2, A, '凭 q1 令牌访问 q2')
  })

  it('没交令牌：读到 0 行，插入被拒', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, null)
      expect(await visibleQuoteIds(tx)).toEqual([])
      expectRlsDenied(await insertComment(tx, A, Q.q1, 'no token'), '没交令牌插留言')
    })
    await expectBuyerLockedOut(A, null, Q.q1, A, '没交令牌访问 q1')
  })

  it('令牌不足 20 个字符：即使库里报价的哈希正好等于它，也读不到、插不进', async () => {
    expect(SHORT.length).toBe(19)
    await expectBuyerLockedOut(A, SHORT, Q.short, A, '19 字符令牌访问对应报价')
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, SHORT)
      expect(await visibleQuoteIds(tx)).toEqual([])
    })
  })

  it('错误令牌：整表读到 0 行，给任何一张报价插留言都被拒', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.wrong)
      expect(await visibleQuoteIds(tx)).toEqual([])
    })
    await expectBuyerLockedOut(A, T.wrong, Q.q1, A, '错误令牌访问 q1')
    await expectBuyerLockedOut(A, T.wrong, Q.acc, A, '错误令牌访问已接受的报价')
  })

  it('报价已过期（SENT 且有效期已过）：凭它自己的令牌读不到、插不进', async () => {
    await expectBuyerLockedOut(A, T.late, Q.late, A, '有效期已过的报价')
  })

  it('状态已标 EXPIRED：凭它自己的令牌读不到、插不进', async () => {
    await expectBuyerLockedOut(A, T.expired, Q.expired, A, '已标过期的报价')
  })

  it('草稿：即使带着令牌哈希，凭这个令牌也读不到、插不进', async () => {
    await expectBuyerLockedOut(A, T.draft, Q.draft, A, '草稿报价')
  })

  it('已接受（ACCEPTED，有效期已过）：凭令牌仍可读留言、可插留言', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.acc)
      expect(await visibleQuoteIds(tx)).toEqual([Q.acc])
      expectOk(await insertComment(tx, A, Q.acc, 'Paid the deposit today'), '凭令牌给已接受的报价留言')
      expect(await countFor(tx, Q.acc)).toBe(2)
    })
  })

  it('令牌被换掉后：旧令牌读不到也插不进；新令牌可读可写（VIEWED 有效期内）', async () => {
    await rolledBack(async (tx) => {
      // 换之前：旧令牌可读可写
      await asBuyer(tx, A, T.viewed)
      expect(await visibleQuoteIds(tx)).toEqual([Q.viewed])
      expectOk(await insertComment(tx, A, Q.viewed, 'before rotation'), '换令牌前凭旧令牌留言')

      // 商户换链接：库里存新令牌的哈希
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      expect((await tx.query(`UPDATE quote SET public_token_hash = $2 WHERE id = $1`, [Q.viewed, sha(T.viewedNew)])).rowCount).toBe(1)
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
      const before = await platformCount(tx, 'quote_id = $1', [Q.viewed])

      await asBuyer(tx, A, T.viewed)
      expect(await countFor(tx, Q.viewed), '旧令牌仍读得到留言').toBe(0)
      expectRlsDenied(await insertComment(tx, A, Q.viewed, 'after rotation, old token'), '换令牌后凭旧令牌留言')
      expect(await platformCount(tx, 'quote_id = $1', [Q.viewed])).toBe(before)

      await asBuyer(tx, A, T.viewedNew)
      expect(await countFor(tx, Q.viewed)).toBe(before)
      expectOk(await insertComment(tx, A, Q.viewed, 'after rotation, new token'), '换令牌后凭新令牌留言')
    })
  })

  it('跨租户：乙的令牌放在甲的租户上下文里读不到乙的留言，也插不进（写着乙或甲的租户都不行）', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.qb)
      expect(await visibleQuoteIds(tx)).toEqual([])
    })
    await expectBuyerLockedOut(A, T.qb, Q.qb, B, '甲上下文 + 乙令牌访问乙报价')
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.qb)
      const o = await insertComment(tx, A, Q.qb, 'tenant mismatch')
      expect(o.ok, '甲上下文给乙的报价插一行写着甲的留言').toBe(false)
    })
  })

  it('跨租户：甲的令牌放在乙的租户上下文里读不到甲的留言，也插不进', async () => {
    await expectBuyerLockedOut(B, T.q1, Q.q1, A, '乙上下文 + 甲令牌访问甲报价')
    await rolledBack(async (tx) => {
      await asBuyer(tx, B, T.q1)
      expect(await visibleQuoteIds(tx)).toEqual([])
      expectRlsDenied(await insertComment(tx, B, Q.q1, 'tenant spoof'), '乙上下文给甲报价插写着乙的留言')
    })
  })

  it('乙自己的买家凭乙的令牌在乙的上下文里照常可读可写（隔离不是“全关”）', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, B, T.qb)
      expect(await visibleQuoteIds(tx)).toEqual([Q.qb])
      expectOk(await insertComment(tx, B, Q.qb, 'Hello from buyer B'), '乙买家给乙报价留言')
    })
  })

  it('商户（甲的所有者，app_user）照旧读得到本租户全部留言、读不到乙的，并能给任意本租户报价插留言', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, UA)
      const ids = await visibleQuoteIds(tx)
      expect(ids.sort()).toEqual(A_QUOTES.map((k) => Q[k]).sort())
      expect(await countFor(tx, Q.qb)).toBe(0)
      expectOk(await insertComment(tx, A, Q.draft, 'internal note on draft'), '商户给草稿插留言')
      expectOk(await insertComment(tx, A, Q.late, 'internal note on late quote'), '商户给过期报价插留言')
      expectRlsDenied(await insertComment(tx, B, Q.qb, 'cross tenant'), '商户给乙的报价插留言')
    })
  })

  it('契约不回退：app_public 只有 SELECT 与 (tenant_id, quote_id, body) 的 INSERT 列权限，没有 UPDATE / DELETE；表仍强制行级安全', async () => {
    const r = await t.admin.query<Record<string, boolean>>(
      `SELECT has_table_privilege('app_public', 'quote_comment', 'SELECT') AS sel,
              has_table_privilege('app_public', 'quote_comment', 'UPDATE') AS upd,
              has_table_privilege('app_public', 'quote_comment', 'DELETE') AS del,
              has_table_privilege('app_public', 'quote_comment', 'TRUNCATE') AS trunc,
              has_any_column_privilege('app_public', 'quote_comment', 'UPDATE') AS upd_any,
              has_column_privilege('app_public', 'quote_comment', 'tenant_id', 'INSERT') AS ins_tenant,
              has_column_privilege('app_public', 'quote_comment', 'quote_id', 'INSERT') AS ins_quote,
              has_column_privilege('app_public', 'quote_comment', 'body', 'INSERT') AS ins_body,
              has_column_privilege('app_public', 'quote_comment', 'id', 'INSERT') AS ins_id,
              has_column_privilege('app_public', 'quote_comment', 'created_at', 'INSERT') AS ins_created,
              (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'quote_comment'::regclass) AS forced,
              has_table_privilege('app_user', 'quote_comment', 'SELECT') AS user_sel,
              has_table_privilege('app_user', 'quote_comment', 'INSERT') AS user_ins`,
    )
    expect(r.rows[0]).toEqual({
      sel: true,
      upd: false,
      del: false,
      trunc: false,
      upd_any: false,
      ins_tenant: true,
      ins_quote: true,
      ins_body: true,
      ins_id: false,
      ins_created: false,
      forced: true,
      user_sel: true,
      user_ins: true,
    })
  })

  it('契约不回退：持有效令牌的买家也改不了、删不了留言，也不能自带 id / created_at 插入（42501）', async () => {
    await rolledBack(async (tx) => {
      await asBuyer(tx, A, T.q1)
      const upd = await attempt(tx, `UPDATE quote_comment SET body = 'tampered' WHERE quote_id = $1`, [Q.q1])
      expect(upd.ok ? 'ok' : upd.code).toBe('42501')
      const del = await attempt(tx, `DELETE FROM quote_comment WHERE quote_id = $1`, [Q.q1])
      expect(del.ok ? 'ok' : del.code).toBe('42501')
      const withId = await attempt(tx, `INSERT INTO quote_comment (id, tenant_id, quote_id, body) VALUES (gen_random_uuid(), $1, $2, 'x')`, [A, Q.q1])
      expect(withId.ok ? 'ok' : withId.code).toBe('42501')
      const withTs = await attempt(tx, `INSERT INTO quote_comment (tenant_id, quote_id, body, created_at) VALUES ($1, $2, 'x', now() - interval '1 year')`, [
        A,
        Q.q1,
      ])
      expect(withTs.ok ? 'ok' : withTs.code).toBe('42501')
      expect(await platformCount(tx, `quote_id = $1 AND body = 'seed comment on q1'`, [Q.q1])).toBe(1)
    })
  })
})
