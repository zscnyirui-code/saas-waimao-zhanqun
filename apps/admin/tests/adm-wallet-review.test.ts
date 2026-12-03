// ADM-WALLET 安全预审修复的回归测试（规格 docs/engineering/adm-wallet-spec.md #9 declareTransfer 与第 54 行“已修（应用层）”）。
// 由非实现方编写并锁定，实现者不得修改。造数与会话写法照抄已锁定的 adm-wallet-wallet.test.ts（那份文件不动）。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移），本文件独占一个库。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db；入账由库所有者连接（t.admin）切到 app_platform，按真实流转 PENDING → CREDITED 直接写，员工记在本文件建的 staff_account 名下。
//
// 覆盖的三处修复：
// 1. 上下限用整数算：最低主单位 = ceil(10 × rate)，最高主单位 = floor(1,000,000 × rate)，rate 最多 8 位小数，按精确十进制取整。
//    这里断言边界那一分（锁定的验收测试有意不断言），专门挡住浮点：floor(1e6 × 4.10) 在浮点里是 4,099,999，floor(1e6 × 2.01) 是 2,009,999。
//    fx_rate 是平台表、每日每币种一行、只增不改（以 app_platform 插入）。为了互不依赖，三个汇率放在三个币种上：
//      MYR：旧版 2026-01-01 = 9.00000000、最新 2026-06-01 = 4.10000000（同时验证只取 effective_date 最大的那一版）
//      CNY：2026-06-01 = 2.01000000
//      SGD：2026-06-01 = 4.12345678（8 位小数：上限 floor(4,123,456.78) = 4,123,456，下限 ceil(41.2345678) = 42）
// 2. 计数“待入账最多 5 笔”前锁钱包行：PGlite 单连接下并发无法交错，只测串行语义不变（第 6 笔 precondition_failed，入账一笔后能再申报，别家不受影响）。
// 3. 金额从数据库读出时超过 JS 安全整数直接报 AppError('internal')，不返回失真的数字：
//    越南盾钱包入账 99 亿盾 = 9.9e15 micros（> Number.MAX_SAFE_INTEGER ≈ 9.007e15）。topup.amount_minor 只有 > 0 的约束，造得出来。
//    钱包行不再 SELECT *（扣款授权密文不进内存）：返回值本来就是映射过的，从外部观察不到，这一条不测。
//
// 错误码：超过上限 invalid_input（规格通则）；低于最低额 invalid_input 与 precondition_failed 都接受（与锁定测试一致，规格没给码）。
// declareTransfer 按规格不是幂等写入（每次申报都是一笔新的 PENDING），没有“重放只生效一次”的语义可测；拒绝的申报断言库里与审计都不留痕。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { declareTransfer, getWallet, listLedger } from '../src/server/wallet'

let t: TestDb

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Cur = 'USD' | 'MYR' | 'SGD' | 'VND' | 'CNY'
// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const STAFF = randomUUID()
const tag = () => randomBytes(4).toString('hex')
const MIN_CODES = ['invalid_input', 'precondition_failed'] as const

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}
const one = async (sql: string, params: unknown[] = []) => (await asPlat((q) => q(sql, params)))[0]
const rows = (sql: string, params: unknown[] = []) => asPlat((q) => q(sql, params))

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string | readonly string[]): Promise<AppError> {
  const err = await caught(p)
  const codes = typeof code === 'string' ? [code] : code
  expect(err, `应当抛出 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes).toContain((err as AppError).code)
  return err as AppError
}
const sess = (m: Member | Session): Session => ({ tenantId: m.tenantId, userId: m.userId })
const idOf = (r: unknown): string => (typeof r === 'string' ? r : ((r as Any)?.id as string))

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
  currency?: Cur
}

async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0')`,
      [tenantId, `wr-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function orgWithWallet(currency: Cur): Promise<Org> {
  const org = await seedOrg()
  await one(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, currency, org.ownerId])
  org.currency = currency
  return org
}

/** 转账充值按真实流程入账：PENDING（MANUAL、created_by 成员）→ CREDITED（员工填流水号） */
async function seedCreditedTopup(org: Org, amountMinor: number | string): Promise<string> {
  const id = randomUUID()
  await asPlat(async (q) => {
    await q(`INSERT INTO topup (id, tenant_id, currency, method, amount_minor, created_by) VALUES ($1, $2, $3, 'MANUAL', $4, $5)`, [
      id,
      org.tenantId,
      org.currency,
      amountMinor,
      org.ownerId,
    ])
    await q(`UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1`, [id, `BR-${tag()}${tag()}`, STAFF])
  })
  return id
}

const countOf = async (sql: string, params: unknown[]) => Number((await one(sql, params))!.n)
const topupCount = (org: Org) => countOf(`SELECT count(*) AS n FROM topup WHERE tenant_id = $1`, [org.tenantId])
const pendingManual = (org: Org) => countOf(`SELECT count(*) AS n FROM topup WHERE tenant_id = $1 AND method = 'MANUAL' AND status = 'PENDING'`, [org.tenantId])
const declareAudits = (org: Org) => rows(`SELECT id FROM audit_log WHERE tenant_id = $1 AND action = 'topup.declare'`, [org.tenantId])
const amountOf = async (id: string) => String((await one(`SELECT amount_minor::text AS a FROM topup WHERE id = $1`, [id]))!.a)

beforeAll(async () => {
  t = await createTestDb()
  await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '运营小周')`, [STAFF, `staff-${tag()}@platform.example`])
    await q(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
    const put = (date: string, cur: string, rate: string) =>
      q(`INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ($1, $2, $3, 'test')`, [date, cur, rate])
    await put('2026-01-01', 'MYR', '9.00000000')
    await put('2026-06-01', 'MYR', '4.10000000')
    await put('2026-06-01', 'CNY', '2.01000000')
    await put('2026-06-01', 'SGD', '4.12345678')
    // 越南盾：25000，最高 250 亿盾，99 亿盾的入账在上限之内
    await put('2026-06-01', 'VND', '25000.00000000')
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 1. 上下限按精确十进制取整

describe('declareTransfer 上下限：汇率按 8 位小数精确取整，不受浮点误差影响', () => {
  it('令吉 4.10（只取最新一版，不是旧的 9.0）：4,100,000.00 通过、4,100,000.01 invalid_input；41 通过、40.99 拒绝', async () => {
    const org = await orgWithWallet('MYR')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '4100000.01' }), 'invalid_input')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '40.99' }), MIN_CODES)
    expect(await topupCount(org)).toBe(0)
    expect(await declareAudits(org)).toHaveLength(0)

    const hi = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '4100000.00' }))
    expect(await amountOf(hi)).toBe('410000000')
    const lo = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '41' }))
    expect(await amountOf(lo)).toBe('4100')
    expect(await pendingManual(org)).toBe(2)
    expect(await declareAudits(org)).toHaveLength(2)
  })

  it('人民币 2.01：2,010,000.00 通过、2,010,000.01 invalid_input；21 通过、20.99 拒绝', async () => {
    const org = await orgWithWallet('CNY')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '2010000.01' }), 'invalid_input')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '20.99' }), MIN_CODES)
    expect(await topupCount(org)).toBe(0)

    const hi = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '2010000.00' }))
    expect(await amountOf(hi)).toBe('201000000')
    const lo = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '21.00' }))
    expect(await amountOf(lo)).toBe('2100')
    expect(await pendingManual(org)).toBe(2)
  })

  it('新元 4.12345678（8 位小数）：上限 floor(4,123,456.78) = 4,123,456 通过、4,123,456.01 拒绝；下限 ceil(41.2345678) = 42 通过、41.99 拒绝', async () => {
    const org = await orgWithWallet('SGD')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '4123456.01' }), 'invalid_input')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '4123456.78' }), 'invalid_input')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '41.99' }), MIN_CODES)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '41.24' }), MIN_CODES)
    expect(await topupCount(org)).toBe(0)

    const hi = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '4123456' }))
    expect(await amountOf(hi)).toBe('412345600')
    const lo = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '42' }))
    expect(await amountOf(lo)).toBe('4200')
    expect(await pendingManual(org)).toBe(2)
  })
})

// ---------------------------------------------------------------- 2. 加锁后“最多 5 笔待入账”的串行语义不变

describe('declareTransfer 待入账上限：锁钱包行后串行语义不变', () => {
  it('第 6 笔 precondition_failed 且不留痕；别家租户不受影响；入账一笔后能再申报一笔，再多一笔又拒绝', async () => {
    const org = await orgWithWallet('MYR')
    for (const a of ['41', '50', '60', '70', '80']) await declareTransfer(t.db, sess(org.owner), { amount: a })
    expect(await pendingManual(org)).toBe(5)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '90' }), 'precondition_failed')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '90' }), 'precondition_failed')
    expect(await pendingManual(org)).toBe(5)
    expect(await declareAudits(org)).toHaveLength(5)

    // 别家租户（同币种）不受影响，名额各算各的
    const other = await orgWithWallet('MYR')
    await declareTransfer(t.db, sess(other.owner), { amount: '41' })
    expect(await pendingManual(other)).toBe(1)
    expect(await pendingManual(org)).toBe(5)

    // 运营入账一笔，腾出一个名额
    const first = await one(`SELECT id FROM topup WHERE tenant_id = $1 AND status = 'PENDING' ORDER BY created_at, id LIMIT 1`, [org.tenantId])
    await asPlat((q) => q(`UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1`, [first!.id, `BR-${tag()}`, STAFF]))
    expect(await pendingManual(org)).toBe(4)
    await declareTransfer(t.db, sess(org.owner), { amount: '90' })
    expect(await pendingManual(org)).toBe(5)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '100' }), 'precondition_failed')
    expect(await pendingManual(org)).toBe(5)
    expect(await topupCount(org)).toBe(6)
    expect(await declareAudits(org)).toHaveLength(6)
  })
})

// ---------------------------------------------------------------- 3. 超过安全整数的金额读出时报错

describe('金额超过 JS 安全整数：读出时报 internal，不返回失真的数字', () => {
  let big: Org

  beforeAll(async () => {
    big = await orgWithWallet('VND')
    // 99 亿盾 = 9,900,000,000 × 1,000,000 micros = 9.9e15 micros > Number.MAX_SAFE_INTEGER
    await seedCreditedTopup(big, '9900000000')
  })

  it('前提：库里余额闸确实超过 Number.MAX_SAFE_INTEGER micros', async () => {
    const g = await one(`SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1`, [big.tenantId])
    expect(g!.b).toBe('9900000000000000')
    expect(BigInt(g!.b as string) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true)
  })

  it('getWallet 抛 AppError(internal)', async () => {
    await expectAppError(getWallet(t.db, sess(big.owner)), 'internal')
  })

  it('listLedger 读到这条流水时同样抛 AppError(internal)', async () => {
    await expectAppError(listLedger(t.db, sess(big.owner)), 'internal')
  })

  it('对照：同为越南盾、金额在安全范围内的钱包照常返回精确数字（报错不是一刀切）', async () => {
    const ok = await orgWithWallet('VND')
    await seedCreditedTopup(ok, '9000000000') // 9e15 micros < 9.007e15
    const w = (await getWallet(t.db, sess(ok.owner))) as Any
    expect(w.balanceMicros).toBe(9_000_000_000_000_000)
    expect(w.availableMicros).toBe(9_000_000_000_000_000)
  })
})
