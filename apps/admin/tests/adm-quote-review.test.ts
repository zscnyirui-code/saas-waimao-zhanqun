// ADM-QUOTE 安全预审回归（规格 docs/engineering/adm-quote-spec.md 第 C 节 C1、C3、C5）。
// 由非实现方编写并锁定，实现者不得修改。造数据方式与锁定的 adm-quote-quotes.test.ts 相同（复制其辅助函数，不 import 那个文件）。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
//
// 假设（规格没写死的地方）：
// - quoteCurrency(db, session, { quoteId } | { lineId }) 返回报价币种字符串（三位大写代码）。权限按规格 A0 的“写草稿”档：
//   要 quote.create 写权限（所有者、管理员、业务、财务可以；编辑、只读 forbidden）。
// - C1 只在“已有 unit_price_minor 非空的行”且“币种确有变化”时拒绝；被拒的整次 patch 不生效（同一 patch 里的其他字段也不落库）。
// - C5：quoteSendChecks 返回 { key, ok }[]，币种不一致时 key = 'payout_account' 的 ok 为 false；sendQuote 与锁定测试一致报 precondition_failed。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addQuoteLine, createQuote, getQuote, quoteCurrency, quoteSendChecks, sendQuote, updateQuote, updateQuoteLine } from '../src/server/quotes.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据（复制自锁定测试）

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Kind = 'QUOTE' | 'PROFORMA' | 'SAMPLE'

const DAY = 86_400_000
const inDays = (n: number) => new Date(Date.now() + n * DAY)
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest()
const tag = () => randomBytes(4).toString('hex')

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

async function asUser<T>(tenantId: string, userId: string, fn: (q: Q, setUser: (u: string) => Promise<void>) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    const setUser = async (u: string) => {
      await tx.query(
        `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
                set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
        [tenantId, u],
      )
    }
    await setUser(userId)
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows, setUser)
  })
  return out as T
}

async function forced<T>(tables: string[], fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`)
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    await tx.query('RESET ROLE')
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`)
  })
  return out as T
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
}

async function seedOrg(opts: { salesOwnOnly?: boolean } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, sales_sees_own_inquiries_only)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0', $4)`,
      [tenantId, `qr-${tg}`, `Hanoi Lumen Export ${tg} Co., Ltd`, opts.salesOwnOnly === true],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tg}@example.com`, `成员-${tg}`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function seedInquiry(org: Org, o: { assignee?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, subject, message, status, assignee_id)
       VALUES ($1, $2, 'WEB_FORM', 'John Inquirer', $3, 'Need LED panels', 'Please quote 1000 pcs.', 'NEW', $4)`,
      [id, org.tenantId, `john-${tag()}@buyer.example`, o.assignee ?? null],
    ),
  )
  return id
}

async function seedPayout(org: Org, o: { currency?: string; status?: 'ACTIVE' | 'RETIRED' } = {}): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'ACTIVE'
  await forced(['payout_account'], (q) =>
    q(
      `INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                   status, created_by, created_mfa_at, created_at, cooling_off_until, activated_at, retired_at)
       VALUES ($1, $2, 'Main', 'Lumen Holder Ltd', 'Probe Bank HK', 'HK', $3, '4321', $4, $5, $6, $7, now() - interval '3 days', now() - interval '3 days',
               now() - interval '2 days', now() - interval '1 day', CASE WHEN $6 = 'RETIRED' THEN now() - interval '1 hour' END)`,
      [id, org.tenantId, o.currency ?? 'USD', randomBytes(32), randomBytes(32), status, org.ownerId],
    ),
  )
  return id
}

interface LineSeed {
  description?: string
  quantity?: string | number
  price?: number | null
}
interface QuoteSeed {
  kind?: Kind
  currency?: string
  createdBy?: string
  inquiryId?: string | null
  lines?: LineSeed[]
  send?: boolean
  payoutAccountId?: string | null
}

async function insertLines(q: Q, tenantId: string, quoteId: string, lines: LineSeed[]): Promise<void> {
  for (const [i, l] of lines.entries()) {
    const price = l.price === undefined ? 1500 : l.price
    await q(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
       VALUES ($1, $2, $3, 'ITEM', $4, $5, 'pcs', $6, $7)`,
      [tenantId, quoteId, i, l.description ?? `Item ${i}`, String(l.quantity ?? 10), price, price === null ? null : 'MANUAL'],
    )
  }
}

/** 按真实路径造一份报价：成员本人建草稿与行项目；send 时由所有者发出并在同一事务写发出版本 */
async function seedQuote(org: Org, o: QuoteSeed = {}): Promise<{ id: string; token: string | null }> {
  const id = randomUUID()
  const token = o.send ? randomBytes(32).toString('base64url') : null
  await asUser(org.tenantId, o.createdBy ?? org.ownerId, async (q, setUser) => {
    await q(
      `INSERT INTO quote (id, tenant_id, kind, currency, created_by, inquiry_id, valid_until, payout_account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, org.tenantId, o.kind ?? 'QUOTE', o.currency ?? 'USD', o.createdBy ?? org.ownerId, o.inquiryId ?? null, inDays(14), o.payoutAccountId ?? null],
    )
    await insertLines(q, org.tenantId, id, o.lines ?? [{}])
    if (o.send) {
      await setUser(org.ownerId)
      await q(`UPDATE quote SET status = 'SENT', approved_by = $2, public_token_hash = $3 WHERE id = $1`, [id, org.ownerId, sha256(token!)])
      await q(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seed":true}')`, [org.tenantId, id])
    }
  })
  return { id, token }
}

/** 给一份已发出的报价出新版本（默认所有者本人建）；send 时把上一版标为已修订再发出新版 */
async function seedRevision(org: Org, prevId: string, o: { send?: boolean; createdBy?: string } = {}): Promise<string> {
  const id = randomUUID()
  const by = o.createdBy ?? org.ownerId
  await asUser(org.tenantId, by, async (q, setUser) => {
    const prev = (await q(`SELECT kind, currency FROM quote WHERE id = $1`, [prevId]))[0]!
    await q(`INSERT INTO quote (id, tenant_id, kind, currency, created_by, revises_quote_id, valid_until) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id,
      org.tenantId,
      prev.kind,
      prev.currency,
      by,
      prevId,
      inDays(20),
    ])
    await insertLines(q, org.tenantId, id, [{}])
    if (o.send) {
      await setUser(org.ownerId)
      await q(`UPDATE quote SET status = 'REVISED' WHERE id = $1 AND status IN ('SENT', 'VIEWED')`, [prevId])
      await q(`UPDATE quote SET status = 'SENT', approved_by = $2 WHERE id = $1`, [id, org.ownerId])
      await q(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seed":true}')`, [org.tenantId, id])
    }
  })
  return id
}

const quoteRow = (id: string) => one(`SELECT * FROM quote WHERE id = $1`, [id])
const linesOf = (id: string) => rows(`SELECT * FROM quote_line WHERE quote_id = $1 ORDER BY position, created_at`, [id])
const versionsOf = (id: string) => rows(`SELECT id FROM quote_version WHERE quote_id = $1`, [id])

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await caught(p)
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}
const historyIds = async (s: Session, id: string) => (await getQuote(t.db, s, id))!.history.map((h: { id: string }) => h.id)
const payoutCheck = async (s: Session, id: string) => (await quoteSendChecks(t.db, s, id)).find((c: { key: string }) => c.key === 'payout_account')

// ---------------------------------------------------------------- C1 改币种

describe('C1 草稿已有带价行时不许改币种', () => {
  it('有带价行改成别的币种 → invalid_transition；同一 patch 的其他字段也不落库，币种与单价不变', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a, { currency: 'USD', lines: [{ price: 1500 }, { price: null }] })
    await expectAppError(updateQuote(t.db, a.owner, d.id, { currency: 'EUR' }), 'invalid_transition')
    await expectAppError(updateQuote(t.db, a.owner, d.id, { currency: 'EUR', notes: 'should not stick' }), 'invalid_transition')
    const row = await quoteRow(d.id)
    expect(row!.currency).toBe('USD')
    expect(row!.notes).toBeNull()
    const ls = await linesOf(d.id)
    expect(ls.map((l) => (l.unit_price_minor === null ? null : Number(l.unit_price_minor)))).toEqual([1500, null])
  })

  it('经被测接口加了带价行后改币种同样被拒；把单价清掉后才能改', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const id = await createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD', validUntil: inDays(14) })
    const line = await addQuoteLine(t.db, s, id, { description: 'LED Panel', quantity: '10', unit: 'pcs', unitPriceMinor: 1500 })
    await expectAppError(updateQuote(t.db, s, id, { currency: 'JPY' }), 'invalid_transition')
    expect((await quoteRow(id))!.currency).toBe('USD')
    await updateQuoteLine(t.db, s, line, { unitPriceMinor: null })
    await updateQuote(t.db, s, id, { currency: 'JPY' })
    expect((await quoteRow(id))!.currency).toBe('JPY')
  })

  it('同币种（重复提交多次）照常可改，其他字段生效', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a, { currency: 'USD', lines: [{ price: 1500 }] })
    await updateQuote(t.db, a.owner, d.id, { currency: 'USD', notes: 'same currency ok' })
    await updateQuote(t.db, a.owner, d.id, { currency: 'USD', notes: 'same currency ok' })
    const row = await quoteRow(d.id)
    expect(row!.currency).toBe('USD')
    expect(row!.notes).toBe('same currency ok')
  })

  it('没有行、或行都没有单价：可以改币种', async () => {
    const a = await seedOrg()
    const empty = await seedQuote(a, { currency: 'USD', lines: [] })
    const unpriced = await seedQuote(a, { currency: 'USD', lines: [{ price: null }, { price: null }] })
    await updateQuote(t.db, a.owner, empty.id, { currency: 'EUR' })
    await updateQuote(t.db, a.owner, unpriced.id, { currency: 'GBP' })
    expect((await quoteRow(empty.id))!.currency).toBe('EUR')
    expect((await quoteRow(unpriced.id))!.currency).toBe('GBP')
  })

  it('改币种被拒不影响别的报价：另一份同租户无价草稿可改', async () => {
    const a = await seedOrg()
    const priced = await seedQuote(a, { currency: 'USD', lines: [{ price: 10 }] })
    const other = await seedQuote(a, { currency: 'USD', lines: [{ price: null }] })
    await expectAppError(updateQuote(t.db, a.owner, priced.id, { currency: 'EUR' }), 'invalid_transition')
    await updateQuote(t.db, a.owner, other.id, { currency: 'EUR' })
    expect((await quoteRow(priced.id))!.currency).toBe('USD')
    expect((await quoteRow(other.id))!.currency).toBe('EUR')
  })
})

describe('C1 quoteCurrency：取库里的报价币种', () => {
  it('按 quoteId 与按 lineId 都返回库里的币种（不是表单传的）', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a, { currency: 'EUR', lines: [{ price: 100 }] })
    const line = (await linesOf(d.id))[0]!.id as string
    expect(await quoteCurrency(t.db, a.owner, { quoteId: d.id })).toBe('EUR')
    expect(await quoteCurrency(t.db, a.owner, { lineId: line })).toBe('EUR')
    const jp = await seedQuote(a, { currency: 'JPY', lines: [{ price: null }] })
    const jpLine = (await linesOf(jp.id))[0]!.id as string
    expect(await quoteCurrency(t.db, a.owner, { quoteId: jp.id })).toBe('JPY')
    expect(await quoteCurrency(t.db, a.owner, { lineId: jpLine })).toBe('JPY')
  })

  it('跨租户：别的租户的报价、行 → not_found；不存在的 id 同样 not_found', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const d = await seedQuote(a, { currency: 'EUR' })
    const line = (await linesOf(d.id))[0]!.id as string
    await expectAppError(quoteCurrency(t.db, b.owner, { quoteId: d.id }), 'not_found')
    await expectAppError(quoteCurrency(t.db, b.owner, { lineId: line }), 'not_found')
    await expectAppError(quoteCurrency(t.db, a.owner, { quoteId: randomUUID() }), 'not_found')
    await expectAppError(quoteCurrency(t.db, a.owner, { lineId: randomUUID() }), 'not_found')
  })

  it('只看自己的业务：别人的报价与行 → not_found；自己的照常返回', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s1 = await addMember(a, 'SALES')
    const s2 = await addMember(a, 'SALES')
    const other = await seedQuote(a, { createdBy: s2.userId, currency: 'GBP' })
    const otherLine = (await linesOf(other.id))[0]!.id as string
    const mine = await seedQuote(a, { createdBy: s1.userId, currency: 'AUD' })
    await expectAppError(quoteCurrency(t.db, s1, { quoteId: other.id }), 'not_found')
    await expectAppError(quoteCurrency(t.db, s1, { lineId: otherLine }), 'not_found')
    expect(await quoteCurrency(t.db, s1, { quoteId: mine.id })).toBe('AUD')
  })

  for (const role of ['EDITOR', 'VIEWER'] as const) {
    it(`${role} 没有 quote.create：forbidden`, async () => {
      const a = await seedOrg()
      const s = await addMember(a, role)
      const d = await seedQuote(a, { currency: 'EUR' })
      const line = (await linesOf(d.id))[0]!.id as string
      await expectAppError(quoteCurrency(t.db, s, { quoteId: d.id }), 'forbidden')
      await expectAppError(quoteCurrency(t.db, s, { lineId: line }), 'forbidden')
    })
  }

  it('财务（FINANCE，规格 A0 有 quote.create 写权限）可以取币种', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'FINANCE')
    const d = await seedQuote(a, { kind: 'PROFORMA', currency: 'EUR' })
    expect(await quoteCurrency(t.db, s, { quoteId: d.id })).toBe('EUR')
  })
})

// ---------------------------------------------------------------- C3 历史可见性

describe('C3 只看自己的业务：版本历史只含自己看得到的版本', () => {
  it('业务建 v1、所有者发出并出 v2（所有者建）：业务看 v1 的历史不含 v2；所有者看得到全部', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s = await addMember(a, 'SALES')
    const v1 = await seedQuote(a, { createdBy: s.userId, send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    expect(await getQuote(t.db, s, v2)).toBeNull()
    const h = await historyIds(s, v1.id)
    expect(h).not.toContain(v2)
    expect(h).toEqual([v1.id])
    expect(await historyIds(a.owner, v1.id)).toEqual([v1.id, v2])
  })

  it('再加一份所有者建的修订草稿 v3：业务仍只看到 v1', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s = await addMember(a, 'SALES')
    const v1 = await seedQuote(a, { createdBy: s.userId, send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    const v3 = await seedRevision(a, v2)
    expect(await historyIds(s, v1.id)).toEqual([v1.id])
    expect(await historyIds(a.owner, v3)).toEqual([v1.id, v2, v3])
  })

  it('经分配给自己的询盘看得到 v1（所有者建）：后续没挂询盘的 v2 不出现在历史里', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s = await addMember(a, 'SALES')
    const inq = await seedInquiry(a, { assignee: s.userId })
    const v1 = await seedQuote(a, { inquiryId: inq, send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    expect((await getQuote(t.db, s, v1.id))!.id).toBe(v1.id)
    expect(await historyIds(s, v1.id)).toEqual([v1.id])
  })

  it('业务自己建的修订草稿（还没编号）：历史不含所有者那一版 v1', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s = await addMember(a, 'SALES')
    const v1 = await seedQuote(a, { send: true })
    const v2 = await seedRevision(a, v1.id, { createdBy: s.userId })
    expect(await getQuote(t.db, s, v1.id)).toBeNull()
    const h = await historyIds(s, v2)
    expect(h).not.toContain(v1.id)
    expect(h).toEqual([v2])
    expect(await historyIds(a.owner, v2)).toEqual([v1.id, v2])
  })

  it('对照：开关关闭时业务看得到全部版本', async () => {
    const a = await seedOrg({ salesOwnOnly: false })
    const s = await addMember(a, 'SALES')
    const v1 = await seedQuote(a, { createdBy: s.userId, send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    expect(await historyIds(s, v1.id)).toEqual([v1.id, v2])
  })
})

// ---------------------------------------------------------------- C5 收款账户币种

describe('C5 形式发票的收款账户币种要与报价一致', () => {
  it('ACTIVE 账户币种不同：payout_account 核对为 false，sendQuote precondition_failed，仍是草稿、无编号、无版本', async () => {
    const a = await seedOrg()
    const eur = await seedPayout(a, { currency: 'EUR' })
    const pi = await seedQuote(a, { kind: 'PROFORMA', currency: 'USD', payoutAccountId: eur })
    expect((await payoutCheck(a.owner, pi.id))!.ok).toBe(false)
    await expectAppError(sendQuote(t.db, a.owner, pi.id), 'precondition_failed')
    await expectAppError(sendQuote(t.db, a.owner, pi.id), 'precondition_failed')
    const row = await quoteRow(pi.id)
    expect(row!.status).toBe('DRAFT')
    expect(row!.number).toBeNull()
    expect(row!.public_token_hash).toBeNull()
    expect(await versionsOf(pi.id)).toEqual([])
  })

  it('经 updateQuote 挂上币种不同的账户（允许挂），发送前核对仍拦下', async () => {
    const a = await seedOrg()
    const gbp = await seedPayout(a, { currency: 'GBP' })
    const pi = await seedQuote(a, { kind: 'PROFORMA', currency: 'USD' })
    await updateQuote(t.db, a.owner, pi.id, { payoutAccountId: gbp })
    expect((await payoutCheck(a.owner, pi.id))!.ok).toBe(false)
    await expectAppError(sendQuote(t.db, a.owner, pi.id), 'precondition_failed')
    expect((await quoteRow(pi.id))!.status).toBe('DRAFT')
  })

  it('先挂同币种账户、再把（无价草稿的）币种改掉：核对变为 false', async () => {
    const a = await seedOrg()
    const usd = await seedPayout(a, { currency: 'USD' })
    const pi = await seedQuote(a, { kind: 'PROFORMA', currency: 'USD', payoutAccountId: usd, lines: [{ price: null }] })
    expect((await payoutCheck(a.owner, pi.id))!.ok).toBe(true)
    await updateQuote(t.db, a.owner, pi.id, { currency: 'EUR' })
    expect((await payoutCheck(a.owner, pi.id))!.ok).toBe(false)
  })

  it('币种一致：核对为 true，发送成功且只发一次（再发 invalid_transition）', async () => {
    const a = await seedOrg()
    const usd = await seedPayout(a, { currency: 'USD' })
    const pi = await seedQuote(a, { kind: 'PROFORMA', currency: 'USD', payoutAccountId: usd })
    const checks = await quoteSendChecks(t.db, a.owner, pi.id)
    expect(checks.every((c: { ok: boolean }) => c.ok)).toBe(true)
    const r = await sendQuote(t.db, a.owner, pi.id)
    expect(typeof r.number).toBe('string')
    const row = await quoteRow(pi.id)
    expect(row!.status).toBe('SENT')
    expect(row!.payout_account_id).toBe(usd)
    expect((await versionsOf(pi.id)).length).toBe(1)
    await expectAppError(sendQuote(t.db, a.owner, pi.id), 'invalid_transition')
    expect((await versionsOf(pi.id)).length).toBe(1)
  })

  it('跨租户：别的租户看发送前核对 → not_found', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const eur = await seedPayout(a, { currency: 'EUR' })
    const pi = await seedQuote(a, { kind: 'PROFORMA', currency: 'USD', payoutAccountId: eur })
    await expectAppError(quoteSendChecks(t.db, b.owner, pi.id), 'not_found')
    await expectAppError(sendQuote(t.db, b.owner, pi.id), 'not_found')
    expect((await quoteRow(pi.id))!.status).toBe('DRAFT')
  })
})
