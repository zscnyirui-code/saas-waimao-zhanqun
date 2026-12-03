// ADM-QUOTE 验收（规格 docs/engineering/adm-quote-spec.md 第 A 节 0～14）：报价单与形式发票的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。造数据与断言库状态用库所有者连接（t.admin）：
//   - 普通数据切到 app_platform；
//   - 已发出的报价按真实路径以 app_user（成员本人，set_config 租户与用户）写入，同一事务写 quote_version；
//   - 买家查看、接受以 app_public 加 set_config('app.buyer_token', 令牌) 推动（触发器只认买家）；
//   - 收款账户的 ACTIVE 状态（要 24 小时冷静期）、已过期、上个月接受、updated_at 排序这类“时间造不出来”的数据，
//     由库所有者在事务内临时 DISABLE TRIGGER USER 后以 app_platform 直接写，事务结束前恢复触发器。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；没有成员身份、已停用、会话租户与用户不匹配：forbidden。
// - “返回新 id”的函数（createQuote、addQuoteLine、reviseQuote、convertQuoteToOrder、createTermsTemplate）返回 uuid 字符串；
//   rotateQuoteLink 返回新令牌字符串；sendQuote 返回 { number, token }。
// - 令牌是 32 字节随机数的 base64url（无填充，43 个字符）；库里存的是令牌字符串按 UTF-8 编码后的 SHA-256
//   （与 e_buyer_token_hash() 一致，买家端凭令牌能读到才算对）。
// - listQuoteOptions、listTermsTemplates 与列表同权（quote.create）：编辑、只读 forbidden。
// - 只看自己同样作用于 quoteStats、订单（updateOrderStatus 看不到时 not_found）。只看自己时未分配的询盘对业务不可见
//   （与 inquiries.ts 的 assignee_id = 本人一致）。
// - listQuotes 的 counts 只受 kind 与只看自己约束，不受 status、q、分页影响；键为六个状态，值为数字。
// - status = 'OPEN' 只按状态取 SENT 与 VIEWED（有效期已过但还没被系统标为已过期的也算）。
// - “再按 id”的方向没写死：只断言同一 updated_at 的报价按 id 单调、翻页不重不漏。
// - quoteStats.drafts 是数字；totals 每个币种一项，amountMinor 为 JS number；VIEWED 不算“待买家查看”。
// - getQuote 的 quantity 是数量的十进制字符串，只断言数值相等与“最多 3 位小数”的形状；第一行的 position 从几开始不断言。
// - 条款模板：没给 termsTemplateId 时把同语言默认模板的正文（body，不含标题）按 kind 字母序拼接，分隔符为 "\n\n"；
//   没有默认模板时 terms 为 null 或空串都算“为空”。
// - 发送前核对的四种失败消息互不相同（“说明哪一条”）。
// - 发出版本 document 的“商户名称”含 tenant.legal_name；document 的 JSON 文本里不出现买家姓名、邮箱、电话（联系人与询盘的）。
// - audit_log.metadata 的 JSON 文本里含编号；版本号以值 1 出现（键名不限）。activity.actor_id 为本人。
// - listQuoteOptions.products[].name 取 product.name_zh。listTermsTemplates 返回数组（或带 items 的对象，两者都接受）。
// - createTermsTemplate 新建第二个同类同语言的默认模板：按规格“唯一冲突 → conflict”处理，不静默把旧默认改成非默认。
// - 订单取消原因、条款模板标题与正文、行项目的品名是否去首尾空白规格没写：测试只用不带首尾空白的文字。
// - updateQuote 的 patch 只含要改的键；传 null 用 `as never` 绕过实现方的入参类型，按规格断言行为。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addQuoteLine,
  archiveTermsTemplate,
  convertQuoteToOrder,
  createQuote,
  createTermsTemplate,
  deleteDraftQuote,
  getQuote,
  listQuoteOptions,
  listQuotes,
  listTermsTemplates,
  quoteStats,
  removeQuoteLine,
  reviseQuote,
  rotateQuoteLink,
  sendQuote,
  updateOrderStatus,
  updateQuote,
  updateQuoteLine,
} from '../src/server/quotes.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Kind = 'QUOTE' | 'PROFORMA' | 'SAMPLE'

const DAY = 86_400_000
const YEAR = new Date().getUTCFullYear()
const inDays = (n: number) => new Date(Date.now() + n * DAY)
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest()
const tag = () => randomBytes(4).toString('hex')

/** 以 app_platform 身份在一个事务里执行 */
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

/** 以某成员本人（app_user）在一个事务里执行；setUser 可在事务中途换人 */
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

/** 临时关掉若干表的用户触发器，以 app_platform 直接写（只用于造“时间造不出来”的数据） */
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

/** 买家（app_public）凭令牌在一个事务里执行 */
async function asBuyer<T>(tenantId: string, token: string, fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_public')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.buyer_token', $2, true)`, [tenantId, token])
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}
const buyerCanSee = async (tenantId: string, quoteId: string, token: string) =>
  (await asBuyer(tenantId, token, (q) => q(`SELECT id FROM quote WHERE id = $1`, [quoteId]))).length === 1
async function buyerAccept(tenantId: string, quoteId: string, token: string): Promise<void> {
  const r = await asBuyer(tenantId, token, (q) => q(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1 RETURNING id`, [quoteId]))
  expect(r.length, '造数据：买家接受报价').toBe(1)
}
async function buyerView(tenantId: string, quoteId: string, token: string): Promise<void> {
  const r = await asBuyer(tenantId, token, (q) => q(`UPDATE quote SET status = 'VIEWED' WHERE id = $1 RETURNING id`, [quoteId]))
  expect(r.length, '造数据：买家查看报价').toBe(1)
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
  legalName: string
}

async function seedOrg(opts: { salesOwnOnly?: boolean } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const legalName = `Hanoi Lumen Export ${tg} Co., Ltd`
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, sales_sees_own_inquiries_only)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0', $4)`,
      [tenantId, `qt-${tg}`, legalName, opts.salesOwnOnly === true],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId }, legalName }
}

async function addMember(org: Org, role: Role, opts: { suspended?: boolean } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tg}@example.com`, `成员-${tg}`])
    const r = opts.suspended
      ? await q(`INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, $3, 'SUSPENDED', now()) RETURNING id`, [
          org.tenantId,
          userId,
          role,
        ])
      : await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function grant(org: Org, m: Member, permission: string, opts: { revoked?: boolean } = {}): Promise<void> {
  await asPlat((q) =>
    opts.revoked
      ? q(`INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by, revoked_at, revoked_by) VALUES ($1, $2, $3, $4, now(), $4)`, [
          org.tenantId,
          m.membershipId,
          permission,
          org.ownerId,
        ])
      : q(`INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, $3, $4)`, [
          org.tenantId,
          m.membershipId,
          permission,
          org.ownerId,
        ]),
  )
}

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
}

async function seedCompany(org: Org, name: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) => q(`INSERT INTO company (id, tenant_id, name, source) VALUES ($1, $2, $3, 'MANUAL')`, [id, org.tenantId, name]))
  return id
}

async function seedContact(org: Org, o: { name?: string; email?: string; phone?: string; companyId?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO contact (id, tenant_id, company_id, name, email, phone) VALUES ($1, $2, $3, $4, $5, $6)`, [
      id,
      org.tenantId,
      o.companyId ?? null,
      o.name ?? `Buyer ${tag()}`,
      o.email ?? `buyer-${tag()}@buyer.example`,
      o.phone ?? '+84912345678',
    ]),
  )
  return id
}

async function seedInquiry(
  org: Org,
  o: { contactId?: string | null; assignee?: string | null; name?: string; company?: string | null; email?: string } = {},
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, subject, message, status, assignee_id, contact_id)
       VALUES ($1, $2, 'WEB_FORM', $3, $4, $5, 'Need LED panels', 'Please quote 1000 pcs.', 'NEW', $6, $7)`,
      [id, org.tenantId, o.name ?? 'John Inquirer', o.company ?? null, o.email ?? `john-${tag()}@buyer.example`, o.assignee ?? null, o.contactId ?? null],
    ),
  )
  return id
}

async function seedProduct(org: Org, o: { name?: string; modelNo?: string | null; status?: 'DRAFT' | 'ACTIVE' | 'DISCONTINUED' } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, model_no, slug, status) VALUES ($1, $2, $3, $4, $5, $6)`, [
      id,
      org.tenantId,
      o.name ?? `面板灯 ${tag()}`,
      o.modelNo ?? null,
      `p-${tag()}-${tag()}`,
      o.status ?? 'ACTIVE',
    ]),
  )
  return id
}

interface PayoutOpts {
  status?: 'PENDING' | 'ACTIVE' | 'RETIRED' | 'CANCELLED'
  label?: string
  holder?: string
  bank?: string
  currency?: string
  last4?: string
}
async function seedPayout(org: Org, o: PayoutOpts = {}): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'ACTIVE'
  await forced(['payout_account'], (q) =>
    q(
      `INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                   status, created_by, created_mfa_at, created_at, cooling_off_until, activated_at, retired_at, cancelled_at)
       VALUES ($1, $2, $3, $4, $5, 'HK', $6, $7, $8, $9, $10, $11, now() - interval '3 days', now() - interval '3 days', now() - interval '2 days',
               CASE WHEN $10 IN ('ACTIVE', 'RETIRED') THEN now() - interval '1 day' END,
               CASE WHEN $10 = 'RETIRED' THEN now() - interval '1 hour' END,
               CASE WHEN $10 = 'CANCELLED' THEN now() - interval '1 hour' END)`,
      [
        id,
        org.tenantId,
        o.label ?? 'Main USD',
        o.holder ?? 'Lumen Holder Ltd',
        o.bank ?? 'Probe Bank HK',
        o.currency ?? 'USD',
        o.last4 ?? '4321',
        randomBytes(32),
        randomBytes(32),
        status,
        org.ownerId,
      ],
    ),
  )
  return id
}

async function seedTemplate(
  org: Org,
  o: { kind?: string; locale?: string; title?: string; body?: string; isDefault?: boolean; archived?: boolean } = {},
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO terms_template (id, tenant_id, kind, locale, title, body, is_default, archived_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN now() END)`,
      [
        id,
        org.tenantId,
        o.kind ?? 'WARRANTY',
        o.locale ?? 'en',
        o.title ?? 'Warranty',
        o.body ?? 'Two years warranty.',
        o.isDefault ?? false,
        o.archived ?? false,
      ],
    ),
  )
  return id
}

interface LineSeed {
  description?: string
  quantity?: string | number
  price?: number | null
  kind?: 'ITEM' | 'SHIPPING'
  position?: number
}
interface QuoteSeed {
  kind?: Kind
  currency?: string
  createdBy?: string
  approver?: string
  contactId?: string | null
  inquiryId?: string | null
  lines?: LineSeed[]
  send?: boolean
  validUntil?: Date | null
  incoterm?: string | null
  payoutAccountId?: string | null
}

async function insertLines(q: Q, tenantId: string, quoteId: string, lines: LineSeed[]): Promise<void> {
  for (const [i, l] of lines.entries()) {
    const price = l.price === undefined ? 1500 : l.price
    await q(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
       VALUES ($1, $2, $3, $4, $5, $6, 'pcs', $7, $8)`,
      [tenantId, quoteId, l.position ?? i, l.kind ?? 'ITEM', l.description ?? `Item ${i}`, String(l.quantity ?? 10), price, price === null ? null : 'MANUAL'],
    )
  }
}

/** 按真实路径造一份报价：成员本人建草稿与行项目；send 时由批准人发出并在同一事务写发出版本。返回 id 与买家令牌 */
async function seedQuote(org: Org, o: QuoteSeed = {}): Promise<{ id: string; token: string | null }> {
  const id = randomUUID()
  const token = o.send ? randomBytes(32).toString('base64url') : null
  await asUser(org.tenantId, o.createdBy ?? org.ownerId, async (q, setUser) => {
    await q(
      `INSERT INTO quote (id, tenant_id, kind, currency, created_by, contact_id, inquiry_id, valid_until, incoterm, payout_account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        org.tenantId,
        o.kind ?? 'QUOTE',
        o.currency ?? 'USD',
        o.createdBy ?? org.ownerId,
        o.contactId ?? null,
        o.inquiryId ?? null,
        o.validUntil === undefined ? inDays(14) : o.validUntil,
        o.incoterm ?? null,
        o.payoutAccountId ?? null,
      ],
    )
    await insertLines(q, org.tenantId, id, o.lines ?? [{}])
    if (o.send) {
      const approver = o.approver ?? org.ownerId
      await setUser(approver)
      await q(`UPDATE quote SET status = 'SENT', approved_by = $2, public_token_hash = $3 WHERE id = $1`, [id, approver, sha256(token!)])
      await q(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seed":true}')`, [org.tenantId, id])
    }
  })
  return { id, token }
}

/** 给一份已发出的报价出新版本（成员本人）；send 时把上一版标为已修订再发出新版（令牌哈希由库沿用） */
async function seedRevision(org: Org, prevId: string, o: { send?: boolean; lines?: LineSeed[] } = {}): Promise<string> {
  const id = randomUUID()
  await asUser(org.tenantId, org.ownerId, async (q) => {
    const prev = (await q(`SELECT kind, currency FROM quote WHERE id = $1`, [prevId]))[0]!
    await q(`INSERT INTO quote (id, tenant_id, kind, currency, created_by, revises_quote_id, valid_until) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id,
      org.tenantId,
      prev.kind,
      prev.currency,
      org.ownerId,
      prevId,
      inDays(20),
    ])
    await insertLines(q, org.tenantId, id, o.lines ?? [{}])
    if (o.send) {
      await q(`UPDATE quote SET status = 'REVISED' WHERE id = $1 AND status IN ('SENT', 'VIEWED')`, [prevId])
      await q(`UPDATE quote SET status = 'SENT', approved_by = $2 WHERE id = $1`, [id, org.ownerId])
      await q(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seed":true}')`, [org.tenantId, id])
    }
  })
  return id
}

/** 已接受的报价转订单（成员本人） */
async function seedOrder(org: Org, quoteId: string): Promise<string> {
  const id = randomUUID()
  await asUser(org.tenantId, org.ownerId, (q) =>
    q(`INSERT INTO order_lite (id, tenant_id, quote_id, created_by) VALUES ($1, $2, $3, $4)`, [id, org.tenantId, quoteId, org.ownerId]),
  )
  return id
}

/** 一份已接受的报价（可选再转成订单） */
async function seedAccepted(org: Org, o: QuoteSeed & { order?: boolean } = {}): Promise<{ id: string; token: string; orderId: string | null }> {
  const q = await seedQuote(org, { ...o, send: true })
  await buyerAccept(org.tenantId, q.id, q.token!)
  const orderId = o.order ? await seedOrder(org, q.id) : null
  return { id: q.id, token: q.token!, orderId }
}

const markExpired = (id: string) =>
  forced(['quote'], (q) => q(`UPDATE quote SET status = 'EXPIRED', expired_at = now(), valid_until = now() - interval '1 hour' WHERE id = $1`, [id]))
const pastValidity = (id: string) => forced(['quote'], (q) => q(`UPDATE quote SET valid_until = now() - interval '1 hour' WHERE id = $1`, [id]))
const setUpdatedAt = (id: string, at: Date) => forced(['quote'], (q) => q(`UPDATE quote SET updated_at = $2 WHERE id = $1`, [id, at]))

const quoteRow = (id: string) => one(`SELECT *, encode(public_token_hash, 'hex') AS token_hex FROM quote WHERE id = $1`, [id])
const quoteJson = async (id: string) => String((await one(`SELECT to_jsonb(q)::text AS j FROM quote q WHERE id = $1`, [id]))!.j)
const linesOf = (id: string) => rows(`SELECT * FROM quote_line WHERE quote_id = $1 ORDER BY position, created_at`, [id])
const versionsOf = (id: string) => rows(`SELECT *, document::text AS doc_text FROM quote_version WHERE quote_id = $1`, [id])
const auditOf = (id: string, action: string) => rows(`SELECT * FROM audit_log WHERE target_id = $1 AND action = $2 ORDER BY created_at`, [id, action])
const activitiesOf = (id: string) => rows(`SELECT * FROM activity WHERE quote_id = $1 ORDER BY created_at`, [id])
const ordersOf = (id: string) => rows(`SELECT * FROM order_lite WHERE quote_id = $1`, [id])
const orderRow = (id: string) => one(`SELECT * FROM order_lite WHERE id = $1`, [id])
const countOf = async (sql: string, params: unknown[]) => Number((await one(sql, params))!.n)
const quotesIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM quote WHERE tenant_id = $1`, [tenantId])
const templatesIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM terms_template WHERE tenant_id = $1`, [tenantId])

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

const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)
const sorted = (a: readonly string[]) => [...a].sort()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const byCurrency = (a: readonly { currency: string; amountMinor: unknown }[]) =>
  [...a].sort((x, y) => x.currency.localeCompare(y.currency)).map((x) => ({ currency: x.currency, amountMinor: x.amountMinor }))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asList = (r: any): any[] => (Array.isArray(r) ? r : r.items)
const STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'EXPIRED', 'REVISED'] as const
const zeroCounts = () => Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<(typeof STATUSES)[number], number>

/** 用被测接口建一份可以发送的草稿：一行 10 × 1500，有效期 14 天后 */
async function readyDraft(s: Session, o: { kind?: Kind; contactId?: string; inquiryId?: string; currency?: string } = {}): Promise<string> {
  const id = await createQuote(t.db, s, {
    kind: o.kind ?? 'QUOTE',
    currency: o.currency ?? 'USD',
    ...(o.contactId ? { contactId: o.contactId } : {}),
    ...(o.inquiryId ? { inquiryId: o.inquiryId } : {}),
    validUntil: inDays(14),
  })
  await addQuoteLine(t.db, s, id, { description: 'LED Panel 600x600', quantity: '10', unit: 'pcs', unitPriceMinor: 1500 })
  return id
}

// ---------------------------------------------------------------- A0 成员与权限

describe('A0 成员身份', () => {
  it('没有成员身份、成员已停用、冒用别的租户号：一律 forbidden，库不变', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const d = await seedQuote(a)
    const sent = await seedQuote(a, { send: true })
    const lone: Session = { tenantId: a.tenantId, userId: await addLoneUser() }
    const suspended = await addMember(a, 'ADMIN', { suspended: true })
    const spoof: Session = { tenantId: a.tenantId, userId: b.ownerId }
    for (const s of [lone, suspended, spoof]) {
      await expectAppError(listQuotes(t.db, s, {}), 'forbidden')
      await expectAppError(quoteStats(t.db, s), 'forbidden')
      await expectAppError(getQuote(t.db, s, d.id), 'forbidden')
      await expectAppError(createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD' }), 'forbidden')
      await expectAppError(updateQuote(t.db, s, d.id, { notes: 'x' }), 'forbidden')
      await expectAppError(sendQuote(t.db, s, d.id), 'forbidden')
      await expectAppError(rotateQuoteLink(t.db, s, sent.id), 'forbidden')
      await expectAppError(listQuoteOptions(t.db, s), 'forbidden')
    }
    expect(await quotesIn(a.tenantId)).toBe(2)
    expect((await quoteRow(d.id))!.notes).toBeNull()
    expect((await quoteRow(d.id))!.status).toBe('DRAFT')
  })
})

describe('A0 权限：读写要 quote.create，发送与换链接要 quote.send', () => {
  for (const role of ['EDITOR', 'VIEWER'] as const) {
    it(`${role}（矩阵里是 -）：读写全部 forbidden，库不变`, async () => {
      const a = await seedOrg()
      const s = await addMember(a, role)
      const d = await seedQuote(a)
      const line = (await linesOf(d.id))[0]!.id as string
      const sent = await seedQuote(a, { send: true })
      const acc = await seedAccepted(a, { order: false })
      const acc2 = await seedAccepted(a, { order: true })
      const tpl = await seedTemplate(a)
      const before = await quoteJson(d.id)

      await expectAppError(listQuotes(t.db, s, {}), 'forbidden')
      await expectAppError(quoteStats(t.db, s), 'forbidden')
      await expectAppError(getQuote(t.db, s, d.id), 'forbidden')
      await expectAppError(createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD' }), 'forbidden')
      await expectAppError(updateQuote(t.db, s, d.id, { notes: 'changed' }), 'forbidden')
      await expectAppError(addQuoteLine(t.db, s, d.id, { description: 'X', quantity: 1 }), 'forbidden')
      await expectAppError(updateQuoteLine(t.db, s, line, { description: 'Changed' }), 'forbidden')
      await expectAppError(removeQuoteLine(t.db, s, line), 'forbidden')
      await expectAppError(sendQuote(t.db, s, d.id), 'forbidden')
      await expectAppError(reviseQuote(t.db, s, sent.id), 'forbidden')
      await expectAppError(rotateQuoteLink(t.db, s, sent.id), 'forbidden')
      await expectAppError(deleteDraftQuote(t.db, s, d.id), 'forbidden')
      await expectAppError(convertQuoteToOrder(t.db, s, acc.id), 'forbidden')
      await expectAppError(updateOrderStatus(t.db, s, acc2.orderId!, { status: 'CANCELLED', cancelReason: 'x' }), 'forbidden')
      await expectAppError(listTermsTemplates(t.db, s, {}), 'forbidden')
      await expectAppError(createTermsTemplate(t.db, s, { kind: 'OTHER', locale: 'en', title: 'T', body: 'B' }), 'forbidden')
      await expectAppError(archiveTermsTemplate(t.db, s, tpl), 'forbidden')
      await expectAppError(listQuoteOptions(t.db, s), 'forbidden')

      expect(await quotesIn(a.tenantId)).toBe(4)
      expect(await quoteJson(d.id)).toBe(before)
      expect((await linesOf(d.id)).length).toBe(1)
      expect((await quoteRow(sent.id))!.token_hex).toBe(sha256(sent.token!).toString('hex'))
      expect(await ordersOf(acc.id)).toEqual([])
      expect((await orderRow(acc2.orderId!))!.status).toBe('IN_PRODUCTION')
      expect(await templatesIn(a.tenantId)).toBe(1)
      expect((await one(`SELECT archived_at FROM terms_template WHERE id = $1`, [tpl]))!.archived_at).toBeNull()
    })
  }

  it('业务（SALES）没有 quote.send 授权：能建草稿、加行，但发送与换链接 forbidden，草稿不变；caps.canSend 为假', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const id = await readyDraft(s)
    expect((await quoteRow(id))!.created_by).toBe(s.userId)
    const d = await getQuote(t.db, s, id)
    expect(d!.caps.canEdit).toBe(true)
    expect(d!.caps.canSend).toBe(false)
    await expectAppError(sendQuote(t.db, s, id), 'forbidden')
    const row = await quoteRow(id)
    expect(row!.status).toBe('DRAFT')
    expect(row!.number).toBeNull()
    expect(row!.public_token_hash).toBeNull()
    expect(await versionsOf(id)).toEqual([])

    const sent = await seedQuote(a, { send: true })
    await expectAppError(rotateQuoteLink(t.db, s, sent.id), 'forbidden')
    expect((await quoteRow(sent.id))!.token_hex).toBe(sha256(sent.token!).toString('hex'))
    expect((await getQuote(t.db, s, sent.id))!.caps.canRotateLink).toBe(false)
  })

  it('业务有 quote.send 单独授权（role_grant）：可以发送与换链接；授权已撤销的照样 forbidden', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    await grant(a, s, 'quote.send')
    const id = await readyDraft(s)
    expect((await getQuote(t.db, s, id))!.caps.canSend).toBe(true)
    const r = await sendQuote(t.db, s, id)
    expect(r.number).toBe(`QT-${YEAR}-0001`)
    const row = await quoteRow(id)
    expect(row!.status).toBe('SENT')
    expect(row!.approved_by).toBe(s.userId)
    const tok = await rotateQuoteLink(t.db, s, id)
    expect(tok).toMatch(TOKEN_RE)

    const s2 = await addMember(a, 'SALES')
    await grant(a, s2, 'quote.send', { revoked: true })
    const id2 = await readyDraft(s2)
    await expectAppError(sendQuote(t.db, s2, id2), 'forbidden')
    expect((await quoteRow(id2))!.status).toBe('DRAFT')
  })

  it('财务（FINANCE）：能建、能看、能改草稿，但不能发送（没有 quote.send）', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'FINANCE')
    const id = await readyDraft(s, { kind: 'PROFORMA' })
    await updateQuote(t.db, s, id, { notes: 'Finance note' })
    expect((await quoteRow(id))!.notes).toBe('Finance note')
    expect(ids(await listQuotes(t.db, s, {}))).toEqual([id])
    const d = await getQuote(t.db, s, id)
    expect(d!.caps.canEdit).toBe(true)
    expect(d!.caps.canSend).toBe(false)
    await expectAppError(sendQuote(t.db, s, id), 'forbidden')
    expect((await quoteRow(id))!.status).toBe('DRAFT')
    const sent = await seedQuote(a, { send: true })
    await expectAppError(rotateQuoteLink(t.db, s, sent.id), 'forbidden')
  })

  it('管理员（ADMIN）不需授权即可发送', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'ADMIN')
    const id = await readyDraft(s)
    const r = await sendQuote(t.db, s, id)
    expect(r.number).toBe(`QT-${YEAR}-0001`)
    expect((await quoteRow(id))!.approved_by).toBe(s.userId)
  })
})

describe('A0 只看自己（业务且 sales_sees_own_inquiries_only）', () => {
  async function setup(salesOwnOnly: boolean) {
    const a = await seedOrg({ salesOwnOnly })
    const s1 = await addMember(a, 'SALES')
    const s2 = await addMember(a, 'SALES')
    const inqMine = await seedInquiry(a, { assignee: s1.userId })
    const inqOther = await seedInquiry(a, { assignee: s2.userId })
    const inqNobody = await seedInquiry(a)
    const own = await seedQuote(a, { createdBy: s1.userId })
    const viaInq = await seedQuote(a, { inquiryId: inqMine })
    const other = await seedQuote(a, { createdBy: s2.userId })
    const ownerQ = await seedQuote(a, { inquiryId: inqOther })
    const otherSent = await seedQuote(a, { createdBy: s2.userId, send: true })
    const otherAcc = await seedAccepted(a, { createdBy: s2.userId })
    const otherOrdered = await seedAccepted(a, { createdBy: s2.userId, order: true })
    return { a, s1, s2, inqMine, inqOther, inqNobody, own, viaInq, other, ownerQ, otherSent, otherAcc, otherOrdered }
  }

  it('列表、counts、统计只含自己建的与询盘分给自己的', async () => {
    const x = await setup(true)
    const r = await listQuotes(t.db, x.s1, {})
    expect(sorted(ids(r))).toEqual(sorted([x.own.id, x.viaInq.id]))
    expect(r.total).toBe(2)
    expect(r.counts).toEqual({ ...zeroCounts(), DRAFT: 2 })
    const st = await quoteStats(t.db, x.s1)
    expect(st.drafts).toBe(2)
    expect(st.awaitingView.count).toBe(0)
    expect(st.acceptedThisMonth.count).toBe(0)
  })

  it('看不到的报价：详情 null，改、删、修订、转订单、订单流转一律 not_found，库不变', async () => {
    const x = await setup(true)
    const before = await quoteJson(x.other.id)
    const otherLine = (await linesOf(x.other.id))[0]!.id as string
    expect(await getQuote(t.db, x.s1, x.other.id)).toBeNull()
    expect(await getQuote(t.db, x.s1, x.ownerQ.id)).toBeNull()
    await expectAppError(updateQuote(t.db, x.s1, x.other.id, { notes: 'hijack' }), 'not_found')
    await expectAppError(addQuoteLine(t.db, x.s1, x.other.id, { description: 'X', quantity: 1 }), 'not_found')
    await expectAppError(updateQuoteLine(t.db, x.s1, otherLine, { description: 'X' }), 'not_found')
    await expectAppError(removeQuoteLine(t.db, x.s1, otherLine), 'not_found')
    await expectAppError(deleteDraftQuote(t.db, x.s1, x.other.id), 'not_found')
    await expectAppError(reviseQuote(t.db, x.s1, x.otherSent.id), 'not_found')
    await expectAppError(convertQuoteToOrder(t.db, x.s1, x.otherAcc.id), 'not_found')
    await expectAppError(updateOrderStatus(t.db, x.s1, x.otherOrdered.orderId!, { status: 'CANCELLED', cancelReason: 'nope' }), 'not_found')
    expect(await quoteJson(x.other.id)).toBe(before)
    expect((await linesOf(x.other.id)).length).toBe(1)
    expect(await ordersOf(x.otherAcc.id)).toEqual([])
    expect((await orderRow(x.otherOrdered.orderId!))!.status).toBe('IN_PRODUCTION')
    expect(await rows(`SELECT id FROM quote WHERE revises_quote_id = $1`, [x.otherSent.id])).toEqual([])
    // 自己的照常能看
    expect((await getQuote(t.db, x.s1, x.own.id))!.id).toBe(x.own.id)
    expect((await getQuote(t.db, x.s1, x.viaInq.id))!.id).toBe(x.viaInq.id)
  })

  it('建报价关联的询盘要对本人可见：分给别人的、未分配的 invalid_input，分给自己的可以', async () => {
    const x = await setup(true)
    const n = await quotesIn(x.a.tenantId)
    await expectAppError(createQuote(t.db, x.s1, { kind: 'QUOTE', currency: 'USD', inquiryId: x.inqOther }), 'invalid_input')
    await expectAppError(createQuote(t.db, x.s1, { kind: 'QUOTE', currency: 'USD', inquiryId: x.inqNobody }), 'invalid_input')
    expect(await quotesIn(x.a.tenantId)).toBe(n)
    const id = await createQuote(t.db, x.s1, { kind: 'QUOTE', currency: 'USD', inquiryId: x.inqMine })
    expect((await quoteRow(id))!.inquiry_id).toBe(x.inqMine)
  })

  it('开关关闭时业务看得到全部；开关打开时所有者仍看得到全部', async () => {
    const off = await setup(false)
    expect((await listQuotes(t.db, off.s1, {})).total).toBe(7)
    expect(await getQuote(t.db, off.s1, off.other.id)).not.toBeNull()
    const on = await setup(true)
    expect((await listQuotes(t.db, on.a.owner, {})).total).toBe(7)
  })
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户', () => {
  async function setup() {
    const a = await seedOrg()
    const b = await seedOrg()
    const bDraft = await seedQuote(b)
    const bLine = (await linesOf(bDraft.id))[0]!.id as string
    const bSent = await seedQuote(b, { send: true })
    const bAcc = await seedAccepted(b)
    const bOrdered = await seedAccepted(b, { order: true })
    const bTpl = await seedTemplate(b, { isDefault: true, body: 'B tenant terms' })
    const bContact = await seedContact(b)
    const bInquiry = await seedInquiry(b)
    const bProduct = await seedProduct(b)
    const bPayout = await seedPayout(b)
    return { a, b, bDraft, bLine, bSent, bAcc, bOrdered, bTpl, bContact, bInquiry, bProduct, bPayout }
  }

  it('读别的租户的报价：详情 null，列表与统计不含', async () => {
    const x = await setup()
    expect(await getQuote(t.db, x.a.owner, x.bDraft.id)).toBeNull()
    expect(await getQuote(t.db, x.a.owner, x.bSent.id)).toBeNull()
    const r = await listQuotes(t.db, x.a.owner, {})
    expect(r.items).toEqual([])
    expect(r.total).toBe(0)
    expect(r.counts).toEqual(zeroCounts())
    const st = await quoteStats(t.db, x.a.owner)
    expect(st.drafts).toBe(0)
    expect(st.awaitingView.count).toBe(0)
    expect(st.acceptedThisMonth.count).toBe(0)
  })

  it('改别的租户的报价、行、订单、模板：not_found，对方库不变', async () => {
    const x = await setup()
    const s = x.a.owner
    const draftBefore = await quoteJson(x.bDraft.id)
    const sentBefore = await quoteJson(x.bSent.id)
    await expectAppError(updateQuote(t.db, s, x.bDraft.id, { notes: 'x' }), 'not_found')
    await expectAppError(addQuoteLine(t.db, s, x.bDraft.id, { description: 'X', quantity: 1 }), 'not_found')
    await expectAppError(updateQuoteLine(t.db, s, x.bLine, { description: 'X' }), 'not_found')
    await expectAppError(removeQuoteLine(t.db, s, x.bLine), 'not_found')
    await expectAppError(sendQuote(t.db, s, x.bDraft.id), 'not_found')
    await expectAppError(deleteDraftQuote(t.db, s, x.bDraft.id), 'not_found')
    await expectAppError(reviseQuote(t.db, s, x.bSent.id), 'not_found')
    await expectAppError(rotateQuoteLink(t.db, s, x.bSent.id), 'not_found')
    await expectAppError(convertQuoteToOrder(t.db, s, x.bAcc.id), 'not_found')
    await expectAppError(updateOrderStatus(t.db, s, x.bOrdered.orderId!, { status: 'CANCELLED', cancelReason: 'x' }), 'not_found')
    await expectAppError(archiveTermsTemplate(t.db, s, x.bTpl), 'not_found')
    expect(await quoteJson(x.bDraft.id)).toBe(draftBefore)
    expect(await quoteJson(x.bSent.id)).toBe(sentBefore)
    expect((await linesOf(x.bDraft.id)).length).toBe(1)
    expect(await ordersOf(x.bAcc.id)).toEqual([])
    expect((await orderRow(x.bOrdered.orderId!))!.status).toBe('IN_PRODUCTION')
    expect((await one(`SELECT archived_at FROM terms_template WHERE id = $1`, [x.bTpl]))!.archived_at).toBeNull()
    expect(await quotesIn(x.b.tenantId)).toBe(4)
  })

  it('引用别的租户的询盘、联系人、模板、产品、收款账户：invalid_input，本租户不留痕', async () => {
    const x = await setup()
    const s = x.a.owner
    await expectAppError(createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD', inquiryId: x.bInquiry }), 'invalid_input')
    await expectAppError(createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD', contactId: x.bContact }), 'invalid_input')
    await expectAppError(createQuote(t.db, s, { kind: 'QUOTE', currency: 'USD', termsTemplateId: x.bTpl }), 'invalid_input')
    expect(await quotesIn(x.a.tenantId)).toBe(0)

    const pi = await createQuote(t.db, s, { kind: 'PROFORMA', currency: 'USD' })
    await expectAppError(updateQuote(t.db, s, pi, { payoutAccountId: x.bPayout }), 'invalid_input')
    await expectAppError(updateQuote(t.db, s, pi, { contactId: x.bContact }), 'invalid_input')
    await expectAppError(updateQuote(t.db, s, pi, { inquiryId: x.bInquiry }), 'invalid_input')
    await expectAppError(addQuoteLine(t.db, s, pi, { description: 'X', quantity: 1, productId: x.bProduct }), 'invalid_input')
    const row = await quoteRow(pi)
    expect(row!.payout_account_id).toBeNull()
    expect(row!.contact_id).toBeNull()
    expect(row!.inquiry_id).toBeNull()
    expect(await linesOf(pi)).toEqual([])
  })
})

// ---------------------------------------------------------------- A1 listQuotes

describe('A1 listQuotes', () => {
  async function setup() {
    const a = await seedOrg()
    const k = tag()
    const company = await seedCompany(a, `Acme Lighting ${k} GmbH`)
    const contact = await seedContact(a, { name: `Zara Quill ${k}`, companyId: company })
    const inquiry = await seedInquiry(a, { name: `Olaf Inqson ${k}`, company: `Nordic Lamps ${k} AB` })
    const q1 = await seedQuote(a, { contactId: contact, lines: [{ quantity: 3, price: 1000 }] })
    const q2 = await seedQuote(a, { kind: 'PROFORMA', inquiryId: inquiry, send: true })
    const q3 = await seedQuote(a, { send: true })
    const rev2 = await seedRevision(a, q3.id, { send: true })
    const q4 = await seedQuote(a, { kind: 'SAMPLE', send: true })
    await pastValidity(q4.id)
    const q5 = await seedAccepted(a, { order: true })
    const now = Date.now()
    await setUpdatedAt(q1.id, new Date(now - 1 * DAY))
    await setUpdatedAt(q2.id, new Date(now - 2 * DAY))
    await setUpdatedAt(rev2, new Date(now - 3 * DAY))
    await setUpdatedAt(q3.id, new Date(now - 3.5 * DAY))
    await setUpdatedAt(q4.id, new Date(now - 4 * DAY))
    await setUpdatedAt(q5.id, new Date(now - 5 * DAY))
    return { a, k, q1: q1.id, q2: q2.id, rev1: q3.id, rev2, q4: q4.id, q5: q5.id }
  }

  it('默认不列 REVISED，按 updated_at 倒序；counts 为六个状态的数量', async () => {
    const x = await setup()
    const r = await listQuotes(t.db, x.a.owner, {})
    expect(ids(r)).toEqual([x.q1, x.q2, x.rev2, x.q4, x.q5])
    expect(r.total).toBe(5)
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(20)
    expect(r.counts).toEqual({ DRAFT: 1, SENT: 3, VIEWED: 0, ACCEPTED: 1, EXPIRED: 0, REVISED: 1 })
    expect(ids(await listQuotes(t.db, x.a.owner, { status: 'REVISED' }))).toEqual([x.rev1])
  })

  it('按 kind、status、OPEN 筛选；counts 只随 kind 变', async () => {
    const x = await setup()
    const pi = await listQuotes(t.db, x.a.owner, { kind: 'PROFORMA' })
    expect(ids(pi)).toEqual([x.q2])
    expect(pi.counts).toEqual({ ...zeroCounts(), SENT: 1 })
    const qt = await listQuotes(t.db, x.a.owner, { kind: 'QUOTE' })
    expect(ids(qt)).toEqual([x.q1, x.rev2, x.q5])
    expect(qt.counts).toEqual({ ...zeroCounts(), DRAFT: 1, SENT: 1, ACCEPTED: 1, REVISED: 1 })
    const sent = await listQuotes(t.db, x.a.owner, { status: 'SENT' })
    expect(ids(sent)).toEqual([x.q2, x.rev2, x.q4])
    expect(sent.total).toBe(3)
    expect(sent.counts).toEqual({ DRAFT: 1, SENT: 3, VIEWED: 0, ACCEPTED: 1, EXPIRED: 0, REVISED: 1 })
    expect(ids(await listQuotes(t.db, x.a.owner, { status: 'ACCEPTED' }))).toEqual([x.q5])
    expect(ids(await listQuotes(t.db, x.a.owner, { status: 'DRAFT', kind: 'PROFORMA' }))).toEqual([])
    // 买家看过的也算 OPEN
    const openBefore = ids(await listQuotes(t.db, x.a.owner, { status: 'OPEN' }))
    expect(openBefore).toEqual([x.q2, x.rev2, x.q4])
  })

  it('OPEN 含 VIEWED', async () => {
    const a = await seedOrg()
    const s1 = await seedQuote(a, { send: true })
    const v = await seedQuote(a, { send: true })
    await buyerView(a.tenantId, v.id, v.token!)
    await seedQuote(a)
    const r = await listQuotes(t.db, a.owner, { status: 'OPEN' })
    expect(sorted(ids(r))).toEqual(sorted([s1.id, v.id]))
    expect(r.counts.VIEWED).toBe(1)
    expect(ids(await listQuotes(t.db, a.owner, { status: 'VIEWED' }))).toEqual([v.id])
  })

  it('关键词：编号、买家姓名、公司（联系人或询盘），不区分大小写包含', async () => {
    const x = await setup()
    const s = x.a.owner
    const q2num = String((await quoteRow(x.q2))!.number)
    expect(q2num).toMatch(new RegExp(`^PI-${YEAR}-\\d{4}$`))
    expect(ids(await listQuotes(t.db, s, { q: `acme lighting ${x.k}` }))).toEqual([x.q1])
    expect(ids(await listQuotes(t.db, s, { q: `ZARA QUILL ${x.k}`.toUpperCase() }))).toEqual([x.q1])
    expect(ids(await listQuotes(t.db, s, { q: `olaf inqson ${x.k}` }))).toEqual([x.q2])
    expect(ids(await listQuotes(t.db, s, { q: `NORDIC LAMPS ${x.k.toUpperCase()}` }))).toEqual([x.q2])
    expect(ids(await listQuotes(t.db, s, { q: q2num.toLowerCase() }))).toEqual([x.q2])
    expect(ids(await listQuotes(t.db, s, { q: 'no-such-thing-zzz' }))).toEqual([])
  })

  it('列表项字段：草稿编号为 null、买家取联系人或询盘、expired、orderStatus', async () => {
    const x = await setup()
    const r = await listQuotes(t.db, x.a.owner, {})
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const by: Record<string, any> = Object.fromEntries(r.items.map((i: { id: string }) => [i.id, i]))
    const i1 = by[x.q1]
    expect(i1).toMatchObject({
      id: x.q1,
      kind: 'QUOTE',
      number: null,
      revision: 1,
      status: 'DRAFT',
      expired: false,
      buyerName: `Zara Quill ${x.k}`,
      buyerCompany: `Acme Lighting ${x.k} GmbH`,
      currency: 'USD',
      totalMinor: 3000,
      sentAt: null,
      orderStatus: null,
    })
    expect(i1.validUntil).toBeInstanceOf(Date)
    expect(i1.updatedAt).toBeInstanceOf(Date)
    const i2 = by[x.q2]
    expect(i2).toMatchObject({ kind: 'PROFORMA', status: 'SENT', buyerName: `Olaf Inqson ${x.k}`, buyerCompany: `Nordic Lamps ${x.k} AB`, totalMinor: 15000 })
    expect(i2.sentAt).toBeInstanceOf(Date)
    expect(i2.number).toMatch(new RegExp(`^PI-${YEAR}-\\d{4}$`))
    const iRev = by[x.rev2]
    expect(iRev.revision).toBe(2)
    expect(iRev.number).toBe((await quoteRow(x.rev1))!.number)
    expect(by[x.q4].status).toBe('SENT')
    expect(by[x.q4].expired).toBe(true)
    expect(by[x.rev2].expired).toBe(false)
    expect(by[x.q5].status).toBe('ACCEPTED')
    expect(by[x.q5].orderStatus).toBe('IN_PRODUCTION')
    expect(by[x.q5].expired).toBe(false)
  })

  it('分页：默认 20 条，翻页不重不漏；同一时刻按 id 单调', async () => {
    const a = await seedOrg()
    const all: string[] = []
    for (let i = 0; i < 25; i++) all.push((await seedQuote(a)).id)
    const same = new Date(Date.now() - DAY)
    await forced(['quote'], (q) => q(`UPDATE quote SET updated_at = $2 WHERE tenant_id = $1`, [a.tenantId, same]))
    const p1 = await listQuotes(t.db, a.owner, {})
    const p2 = await listQuotes(t.db, a.owner, { page: 2 })
    expect(p1.items.length).toBe(20)
    expect(p2.items.length).toBe(5)
    expect(p1.total).toBe(25)
    expect(p2.total).toBe(25)
    const got = [...ids(p1), ...ids(p2)]
    expect(sorted(got)).toEqual(sorted(all))
    const asc = sorted(got)
    expect(got.join() === asc.join() || got.join() === [...asc].reverse().join(), '同一 updated_at 时按 id 单调').toBe(true)
    const big = await listQuotes(t.db, a.owner, { pageSize: 100 })
    expect(big.items.length).toBe(25)
    expect(big.pageSize).toBe(100)
    const small = await listQuotes(t.db, a.owner, { pageSize: 10, page: 3 })
    expect(small.items.length).toBe(5)
  })

  it('非法筛选：invalid_input', async () => {
    const a = await seedOrg()
    const s = a.owner
    await expectAppError(listQuotes(t.db, s, { kind: 'INVOICE' as never }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { status: 'PAID' as never }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { q: 'x'.repeat(101) }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { page: 0 }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { pageSize: 101 }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { pageSize: 0 }), 'invalid_input')
    await expectAppError(listQuotes(t.db, s, { page: 1.5 }), 'invalid_input')
    expect((await listQuotes(t.db, s, { q: 'x'.repeat(100) })).items).toEqual([])
  })
})

// ---------------------------------------------------------------- A2 quoteStats

describe('A2 quoteStats', () => {
  it('待买家查看（SENT 且未过期）、草稿、本月已接受（UTC），金额按币种汇总', async () => {
    const a = await seedOrg()
    await seedQuote(a)
    await seedQuote(a, { currency: 'EUR' })
    await seedQuote(a, { send: true }) // USD 15000
    await seedQuote(a, { send: true, currency: 'EUR', lines: [{ quantity: 2, price: 500 }] }) // EUR 1000
    const exp = await seedQuote(a, { send: true, lines: [{ quantity: 1, price: 99 }] })
    await pastValidity(exp.id)
    const v = await seedQuote(a, { send: true, lines: [{ quantity: 1, price: 77 }] })
    await buyerView(a.tenantId, v.id, v.token!)
    const ex2 = await seedQuote(a, { send: true, lines: [{ quantity: 1, price: 55 }] })
    await markExpired(ex2.id)
    await seedAccepted(a) // USD 15000
    await seedAccepted(a, { lines: [{ quantity: 1, price: 700 }] })
    await seedAccepted(a, { currency: 'EUR', lines: [{ quantity: 1, price: 300 }] })
    const old = await seedAccepted(a, { lines: [{ quantity: 1, price: 123456 }] })
    await forced(['quote'], (q) =>
      q(`UPDATE quote SET accepted_at = (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 day' WHERE id = $1`, [old.id]),
    )

    const st = await quoteStats(t.db, a.owner)
    expect(st.drafts).toBe(2)
    expect(st.awaitingView.count).toBe(2)
    expect(byCurrency(st.awaitingView.totals)).toEqual([
      { currency: 'EUR', amountMinor: 1000 },
      { currency: 'USD', amountMinor: 15000 },
    ])
    expect(st.acceptedThisMonth.count).toBe(3)
    expect(byCurrency(st.acceptedThisMonth.totals)).toEqual([
      { currency: 'EUR', amountMinor: 300 },
      { currency: 'USD', amountMinor: 15700 },
    ])
  })

  it('空租户：全为 0，totals 为空数组', async () => {
    const a = await seedOrg()
    const st = await quoteStats(t.db, a.owner)
    expect(st).toEqual({ awaitingView: { count: 0, totals: [] }, drafts: 0, acceptedThisMonth: { count: 0, totals: [] } })
  })
})

// ---------------------------------------------------------------- A3 getQuote

describe('A3 getQuote', () => {
  it('id 不是 uuid：invalid_input；不存在：null', async () => {
    const a = await seedOrg()
    await expectAppError(getQuote(t.db, a.owner, 'not-a-uuid'), 'invalid_input')
    expect(await getQuote(t.db, a.owner, randomUUID())).toBeNull()
  })

  it('详情字段、行项目顺序与形状、买家、taxHint', async () => {
    const a = await seedOrg()
    const k = tag()
    const company = await seedCompany(a, `Buyer Corp ${k}`)
    const contact = await seedContact(a, { name: `Mia Buyer ${k}`, companyId: company })
    const inquiry = await seedInquiry(a, { contactId: contact })
    const payout = await seedPayout(a)
    const product = await seedProduct(a)
    const id = randomUUID()
    const valid = inDays(10)
    await asUser(a.tenantId, a.ownerId, async (q) => {
      await q(
        `INSERT INTO quote (id, tenant_id, kind, currency, locale, incoterm, incoterm_place, payment_terms, lead_time, valid_until,
                            packaging, container_loading, notes, terms, payout_account_id, inquiry_id, contact_id, created_by)
         VALUES ($1, $2, 'PROFORMA', 'USD', 'de', 'FOB', 'Shanghai', '30% T/T deposit', '25 days', $3, 'Carton', '20GP', 'Fragile', 'Warranty 2y', $4, $5, $6, $7)`,
        [id, a.tenantId, valid, payout, inquiry, contact, a.ownerId],
      )
      await q(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1, $2, 1, 'SHIPPING', NULL, 'Freight', 1, NULL, 2000, 'MANUAL'),
                ($1, $2, 0, 'ITEM', $3, 'Panel 600', 2.5, 'pcs', 333, 'MANUAL'),
                ($1, $2, 2, 'ITEM', NULL, 'Sample unpriced', 1, 'set', NULL, NULL)`,
        [a.tenantId, id, product],
      )
    })
    const d = await getQuote(t.db, a.owner, id)
    expect(d).toMatchObject({
      id,
      kind: 'PROFORMA',
      number: null,
      revision: 1,
      status: 'DRAFT',
      expired: false,
      currency: 'USD',
      totalMinor: 2833,
      locale: 'de',
      incoterm: 'FOB',
      incotermPlace: 'Shanghai',
      paymentTerms: '30% T/T deposit',
      leadTime: '25 days',
      packaging: 'Carton',
      containerLoading: '20GP',
      notes: 'Fragile',
      terms: 'Warranty 2y',
      payoutAccountId: payout,
      inquiryId: inquiry,
      contactId: contact,
      buyerName: `Mia Buyer ${k}`,
      buyerCompany: `Buyer Corp ${k}`,
      sentAt: null,
      firstViewedAt: null,
      lastViewedAt: null,
      acceptedAt: null,
      taxHint: 'BUYER',
      order: null,
    })
    expect(d!.validUntil).toBeInstanceOf(Date)
    expect(Math.abs((d!.validUntil as Date).getTime() - valid.getTime())).toBeLessThan(1000)
    expect(d!.createdAt).toBeInstanceOf(Date)
    expect(d!.updatedAt).toBeInstanceOf(Date)
    expect(d!.lines.map((l: { description: string }) => l.description)).toEqual(['Panel 600', 'Freight', 'Sample unpriced'])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [l0, l1, l2] = d!.lines as any[]
    expect(l0).toMatchObject({ position: 0, kind: 'ITEM', productId: product, unit: 'pcs', unitPriceMinor: 333, amountMinor: 833 })
    expect(typeof l0.quantity).toBe('string')
    expect(l0.quantity).toMatch(/^\d+(\.\d{1,3})?$/)
    expect(Number(l0.quantity)).toBe(2.5)
    expect(l0.id).toMatch(UUID_RE)
    expect(l1).toMatchObject({ position: 1, kind: 'SHIPPING', productId: null, unit: null, unitPriceMinor: 2000, amountMinor: 2000 })
    expect(Number(l1.quantity)).toBe(1)
    expect(l2).toMatchObject({ unitPriceMinor: null, amountMinor: null })
    expect(d!.history).toEqual([{ id, revision: 1, status: 'DRAFT', sentAt: null }])
  })

  it('没有联系人时买家取询盘的 buyer_name、buyer_company', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { name: 'Ivan Inq', company: 'Inq Co' })
    const q = await seedQuote(a, { inquiryId: inq })
    const d = await getQuote(t.db, a.owner, q.id)
    expect(d!.buyerName).toBe('Ivan Inq')
    expect(d!.buyerCompany).toBe('Inq Co')
  })

  it('taxHint：DDP 为 SELLER，其余术语为 BUYER，没填为 null', async () => {
    const a = await seedOrg()
    const ddp = await seedQuote(a, { incoterm: 'DDP' })
    const exw = await seedQuote(a, { incoterm: 'EXW' })
    const cif = await seedQuote(a, { incoterm: 'CIF' })
    const none = await seedQuote(a)
    expect((await getQuote(t.db, a.owner, ddp.id))!.taxHint).toBe('SELLER')
    expect((await getQuote(t.db, a.owner, exw.id))!.taxHint).toBe('BUYER')
    expect((await getQuote(t.db, a.owner, cif.id))!.taxHint).toBe('BUYER')
    expect((await getQuote(t.db, a.owner, none.id))!.taxHint).toBeNull()
  })

  it('history 按版本正序；order 字段', async () => {
    const a = await seedOrg()
    const v1 = await seedQuote(a, { send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    const v3 = await seedRevision(a, v2)
    const d3 = await getQuote(t.db, a.owner, v3)
    expect(d3!.history.map((h: { id: string; revision: number; status: string }) => [h.id, h.revision, h.status])).toEqual([
      [v1.id, 1, 'REVISED'],
      [v2, 2, 'SENT'],
      [v3, 3, 'DRAFT'],
    ])
    expect(d3!.history[0]!.sentAt).toBeInstanceOf(Date)
    expect(d3!.history[2]!.sentAt).toBeNull()
    const d1 = await getQuote(t.db, a.owner, v1.id)
    expect(d1!.history.map((h: { id: string }) => h.id)).toEqual([v1.id, v2, v3])
    expect(d3!.number).toBe((await quoteRow(v1.id))!.number)

    const acc = await seedAccepted(a, { order: true })
    const da = await getQuote(t.db, a.owner, acc.id)
    expect(da!.acceptedAt).toBeInstanceOf(Date)
    expect(da!.firstViewedAt).toBeInstanceOf(Date)
    expect(da!.order).toEqual({
      id: acc.orderId,
      status: 'IN_PRODUCTION',
      carrier: null,
      trackingNumber: null,
      shippedAt: null,
      completedAt: null,
      cancelledAt: null,
      cancelReason: null,
    })
  })

  it('caps 随状态与权限变化', async () => {
    const a = await seedOrg()
    const fin = await addMember(a, 'FINANCE')
    const sales = await addMember(a, 'SALES')
    const capsOf = async (s: Session, id: string) => (await getQuote(t.db, s, id))!.caps

    const draft = await seedQuote(a)
    expect(await capsOf(a.owner, draft.id)).toEqual({ canEdit: true, canSend: true, canRevise: false, canRotateLink: false, canConvert: false })
    expect(await capsOf(fin, draft.id)).toEqual({ canEdit: true, canSend: false, canRevise: false, canRotateLink: false, canConvert: false })

    const sent = await seedQuote(a, { send: true })
    expect(await capsOf(a.owner, sent.id)).toEqual({ canEdit: false, canSend: false, canRevise: true, canRotateLink: true, canConvert: false })
    expect(await capsOf(sales, sent.id)).toEqual({ canEdit: false, canSend: false, canRevise: true, canRotateLink: false, canConvert: false })

    const viewed = await seedQuote(a, { send: true })
    await buyerView(a.tenantId, viewed.id, viewed.token!)
    expect((await capsOf(a.owner, viewed.id)).canRevise).toBe(true)
    expect((await capsOf(a.owner, viewed.id)).canRotateLink).toBe(true)

    const withRev = await seedQuote(a, { send: true })
    await seedRevision(a, withRev.id)
    expect((await capsOf(a.owner, withRev.id)).canRevise).toBe(false)

    const expired = await seedQuote(a, { send: true })
    await markExpired(expired.id)
    expect(await capsOf(a.owner, expired.id)).toEqual({ canEdit: false, canSend: false, canRevise: true, canRotateLink: false, canConvert: false })

    const acc = await seedAccepted(a)
    expect(await capsOf(a.owner, acc.id)).toEqual({ canEdit: false, canSend: false, canRevise: false, canRotateLink: true, canConvert: true })
    expect((await capsOf(fin, acc.id)).canConvert).toBe(true)
    expect((await capsOf(fin, acc.id)).canRotateLink).toBe(false)
    const accO = await seedAccepted(a, { order: true })
    expect((await capsOf(a.owner, accO.id)).canConvert).toBe(false)

    const v1 = await seedQuote(a, { send: true })
    const v2 = await seedRevision(a, v1.id, { send: true })
    expect(v2).toMatch(UUID_RE)
    expect(await capsOf(a.owner, v1.id)).toEqual({ canEdit: false, canSend: false, canRevise: false, canRotateLink: false, canConvert: false })
  })
})

// ---------------------------------------------------------------- A4 createQuote

describe('A4 createQuote', () => {
  it('规整：去首尾空白、空串当没填、默认语言 en、创建人是本人、草稿、总额 0', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const id = await createQuote(t.db, s, {
      kind: 'QUOTE',
      currency: 'USD',
      incoterm: 'FOB',
      incotermPlace: '  Ningbo  ',
      paymentTerms: ' 30% deposit ',
      leadTime: '   ',
      packaging: '',
      notes: '  note  ',
      validUntil: '2099-01-02T03:04:05.000Z',
    })
    expect(id).toMatch(UUID_RE)
    const r = await quoteRow(id)
    expect(r).toMatchObject({
      tenant_id: a.tenantId,
      kind: 'QUOTE',
      status: 'DRAFT',
      currency: 'USD',
      locale: 'en',
      incoterm: 'FOB',
      incoterm_place: 'Ningbo',
      payment_terms: '30% deposit',
      lead_time: null,
      packaging: null,
      notes: 'note',
      created_by: s.userId,
      revision: 1,
      number: null,
    })
    expect(Number(r!.total_minor)).toBe(0)
    expect(new Date(r!.valid_until as string).toISOString()).toBe('2099-01-02T03:04:05.000Z')
  })

  it('给了询盘没给联系人：用询盘的联系人；给了联系人就用给的', async () => {
    const a = await seedOrg()
    const c1 = await seedContact(a)
    const c2 = await seedContact(a)
    const inq = await seedInquiry(a, { contactId: c1 })
    const id1 = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', inquiryId: inq })
    expect(await quoteRow(id1)).toMatchObject({ inquiry_id: inq, contact_id: c1 })
    const id2 = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', inquiryId: inq, contactId: c2 })
    expect(await quoteRow(id2)).toMatchObject({ inquiry_id: inq, contact_id: c2 })
    const id3 = await createQuote(t.db, a.owner, { kind: 'SAMPLE', currency: 'EUR', contactId: c2, locale: 'fr' })
    expect(await quoteRow(id3)).toMatchObject({ kind: 'SAMPLE', currency: 'EUR', contact_id: c2, inquiry_id: null, locale: 'fr' })
  })

  it('非法入参：invalid_input，不建任何行', async () => {
    const a = await seedOrg()
    const s = a.owner
    const base = { kind: 'QUOTE', currency: 'USD' } as const
    const bad: Record<string, unknown>[] = [
      { ...base, kind: 'INVOICE' },
      { ...base, currency: 'usd' },
      { ...base, currency: 'US' },
      { ...base, incoterm: 'XYZ' },
      { ...base, incotermPlace: 'Ningbo' },
      { ...base, incoterm: 'FOB', incotermPlace: 'x'.repeat(201) },
      { ...base, paymentTerms: 'x'.repeat(2001) },
      { ...base, leadTime: 'x'.repeat(201) },
      { ...base, packaging: 'x'.repeat(2001) },
      { ...base, containerLoading: 'x'.repeat(2001) },
      { ...base, notes: 'x'.repeat(5001) },
      { ...base, validUntil: 'not-a-date' },
      { ...base, locale: 'English!!' },
      { ...base, inquiryId: 'not-a-uuid' },
      { ...base, inquiryId: randomUUID() },
      { ...base, contactId: randomUUID() },
      { ...base, termsTemplateId: randomUUID() },
    ]
    for (const input of bad) await expectAppError(createQuote(t.db, s, input as never), 'invalid_input')
    expect(await quotesIn(a.tenantId)).toBe(0)
    // 边界值可以
    const ok = await createQuote(t.db, s, {
      ...base,
      incoterm: 'FOB',
      incotermPlace: 'x'.repeat(200),
      paymentTerms: 'x'.repeat(2000),
      leadTime: 'x'.repeat(200),
      packaging: 'x'.repeat(2000),
      containerLoading: 'x'.repeat(2000),
      notes: 'x'.repeat(5000),
    })
    expect(ok).toMatch(UUID_RE)
  })

  it('条款：给了模板就拷贝正文；归档的模板 invalid_input', async () => {
    const a = await seedOrg()
    const tpl = await seedTemplate(a, { kind: 'DISPUTE_RESOLUTION', locale: 'de', body: 'Disputes go to HKIAC.' })
    const arch = await seedTemplate(a, { kind: 'OTHER', body: 'Archived body', archived: true })
    await seedTemplate(a, { kind: 'WARRANTY', isDefault: true, body: 'Default warranty.' })
    const id = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', termsTemplateId: tpl })
    expect((await quoteRow(id))!.terms).toBe('Disputes go to HKIAC.')
    await expectAppError(createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', termsTemplateId: arch }), 'invalid_input')
    // 改模板不影响已拷贝的条款
    await asPlat((q) => q(`UPDATE terms_template SET body = 'Changed later.' WHERE id = $1`, [tpl]))
    expect((await quoteRow(id))!.terms).toBe('Disputes go to HKIAC.')
  })

  it('条款：没给模板就把同语言默认模板按 kind 顺序拼接（空一行），其他语言、归档的、非默认的不算；没有则为空', async () => {
    const a = await seedOrg()
    await seedTemplate(a, { kind: 'WARRANTY', locale: 'en', title: 'W', body: 'Warranty body.', isDefault: true })
    await seedTemplate(a, { kind: 'BREACH', locale: 'en', title: 'B', body: 'Breach body.', isDefault: true })
    await seedTemplate(a, { kind: 'OTHER', locale: 'en', title: 'O', body: 'Not default.' })
    await seedTemplate(a, { kind: 'DISPUTE_RESOLUTION', locale: 'en', title: 'D', body: 'Archived.', archived: true })
    await seedTemplate(a, { kind: 'BREACH', locale: 'de', title: 'B-de', body: 'Vertragsbruch.', isDefault: true })
    const en = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD' })
    expect((await quoteRow(en))!.terms).toBe('Breach body.\n\nWarranty body.')
    const de = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', locale: 'de' })
    expect((await quoteRow(de))!.terms).toBe('Vertragsbruch.')
    const fr = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', locale: 'fr' })
    expect((await quoteRow(fr))!.terms ?? '').toBe('')
  })
})

// ---------------------------------------------------------------- A5 updateQuote

describe('A5 updateQuote', () => {
  it('改字段、null 清空、去空白；currency 不能清空', async () => {
    const a = await seedOrg()
    const c = await seedContact(a)
    const id = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD', incoterm: 'FOB', incotermPlace: 'Ningbo', notes: 'old' })
    await updateQuote(t.db, a.owner, id, {
      currency: 'EUR',
      incoterm: 'CIF',
      incotermPlace: ' Hamburg ',
      paymentTerms: 'L/C at sight',
      leadTime: '30 days',
      validUntil: inDays(30),
      packaging: 'Pallet',
      containerLoading: '40HQ',
      notes: null as never,
      terms: 'Custom terms',
      contactId: c,
      locale: 'de',
    })
    expect(await quoteRow(id)).toMatchObject({
      kind: 'QUOTE',
      currency: 'EUR',
      incoterm: 'CIF',
      incoterm_place: 'Hamburg',
      payment_terms: 'L/C at sight',
      lead_time: '30 days',
      packaging: 'Pallet',
      container_loading: '40HQ',
      notes: null,
      terms: 'Custom terms',
      contact_id: c,
      locale: 'de',
    })
    await updateQuote(t.db, a.owner, id, { incoterm: null as never, incotermPlace: null as never, terms: null as never })
    expect(await quoteRow(id)).toMatchObject({ incoterm: null, incoterm_place: null, terms: null, currency: 'EUR' })
    await expectAppError(updateQuote(t.db, a.owner, id, { currency: null as never }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, id, { terms: 'x'.repeat(50001) }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, id, { incotermPlace: 'Ningbo' }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, id, { notes: 'x'.repeat(5001) }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, id, { currency: 'eur' }), 'invalid_input')
    expect(await quoteRow(id)).toMatchObject({ currency: 'EUR', incoterm_place: null, notes: null })
    await updateQuote(t.db, a.owner, id, { terms: 'x'.repeat(50000) })
    expect(String((await quoteRow(id))!.terms).length).toBe(50000)
  })

  it('id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(updateQuote(t.db, a.owner, 'nope', { notes: 'x' }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, randomUUID(), { notes: 'x' }), 'not_found')
  })

  it('只有草稿能改：已发出、已接受、已修订的 invalid_transition，库不变', async () => {
    const a = await seedOrg()
    const sent = await seedQuote(a, { send: true })
    const acc = await seedAccepted(a)
    const v1 = await seedQuote(a, { send: true })
    await seedRevision(a, v1.id, { send: true })
    for (const id of [sent.id, acc.id, v1.id]) {
      const before = await quoteJson(id)
      await expectAppError(updateQuote(t.db, a.owner, id, { notes: 'late change' }), 'invalid_transition')
      expect(await quoteJson(id)).toBe(before)
    }
  })

  it('收款账户：只有形式发票可设，且必须是本租户 ACTIVE 的', async () => {
    const a = await seedOrg()
    const active = await seedPayout(a)
    const pending = await seedPayout(a, { status: 'PENDING' })
    const retired = await seedPayout(a, { status: 'RETIRED' })
    const qt = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD' })
    await expectAppError(updateQuote(t.db, a.owner, qt, { payoutAccountId: active }), 'invalid_input')
    expect((await quoteRow(qt))!.payout_account_id).toBeNull()
    const pi = await createQuote(t.db, a.owner, { kind: 'PROFORMA', currency: 'USD' })
    await expectAppError(updateQuote(t.db, a.owner, pi, { payoutAccountId: pending }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, pi, { payoutAccountId: retired }), 'invalid_input')
    await expectAppError(updateQuote(t.db, a.owner, pi, { payoutAccountId: randomUUID() }), 'invalid_input')
    expect((await quoteRow(pi))!.payout_account_id).toBeNull()
    await updateQuote(t.db, a.owner, pi, { payoutAccountId: active })
    expect((await quoteRow(pi))!.payout_account_id).toBe(active)
    await updateQuote(t.db, a.owner, pi, { payoutAccountId: null as never })
    expect((await quoteRow(pi))!.payout_account_id).toBeNull()
  })
})

// ---------------------------------------------------------------- A6 行项目

describe('A6 行项目', () => {
  it('addQuoteLine：默认 ITEM、位置递增、给单价记 MANUAL、总额由库按 round(数量×单价) 累计', async () => {
    const a = await seedOrg()
    const product = await seedProduct(a)
    const id = await createQuote(t.db, a.owner, { kind: 'SAMPLE', currency: 'USD' })
    const l1 = await addQuoteLine(t.db, a.owner, id, { description: 'Panel 600', quantity: '2.5', unit: 'pcs', unitPriceMinor: 333, productId: product })
    const l2 = await addQuoteLine(t.db, a.owner, id, { kind: 'SHIPPING', description: 'Freight', quantity: 1, unitPriceMinor: 1000 })
    const l3 = await addQuoteLine(t.db, a.owner, id, { description: 'Tiny', quantity: '0.333', unitPriceMinor: 3 })
    const l4 = await addQuoteLine(t.db, a.owner, id, { description: 'Unpriced', quantity: 1 })
    expect(l1).toMatch(UUID_RE)
    const ls = await linesOf(id)
    expect(ls.map((l) => l.id)).toEqual([l1, l2, l3, l4])
    const pos = ls.map((l) => Number(l.position))
    expect(pos[1]).toBe(pos[0]! + 1)
    expect(pos[2]).toBe(pos[0]! + 2)
    expect(pos[3]).toBe(pos[0]! + 3)
    expect(ls[0]).toMatchObject({ kind: 'ITEM', product_id: product, description: 'Panel 600', unit: 'pcs', price_source: 'MANUAL' })
    expect(Number(ls[0]!.amount_minor)).toBe(833)
    expect(ls[1]).toMatchObject({ kind: 'SHIPPING', product_id: null, price_source: 'MANUAL' })
    expect(Number(ls[2]!.amount_minor)).toBe(1)
    expect(ls[3]).toMatchObject({ unit_price_minor: null, price_source: null, amount_minor: null })
    expect(Number((await quoteRow(id))!.total_minor)).toBe(833 + 1000 + 1)
    expect((await getQuote(t.db, a.owner, id))!.totalMinor).toBe(1834)
  })

  it('position 取现有最大值 + 1', async () => {
    const a = await seedOrg()
    const q = await seedQuote(a, { lines: [{ position: 5 }] })
    const l = await addQuoteLine(t.db, a.owner, q.id, { description: 'Next', quantity: 1 })
    expect(Number((await one(`SELECT position FROM quote_line WHERE id = $1`, [l]))!.position)).toBe(6)
  })

  it('非法行：invalid_input，不写入', async () => {
    const a = await seedOrg()
    const product = await seedProduct(a)
    const id = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD' })
    const bad: Record<string, unknown>[] = [
      { kind: 'SHIPPING', description: 'Freight', quantity: 1, productId: product },
      { kind: 'DISCOUNT', description: 'X', quantity: 1 },
      { description: '', quantity: 1 },
      { description: '   ', quantity: 1 },
      { description: 'x'.repeat(2001), quantity: 1 },
      { description: 'X', quantity: 0 },
      { description: 'X', quantity: -1 },
      { description: 'X', quantity: '1.2345' },
      { description: 'X', quantity: 'abc' },
      { description: 'X', quantity: '100000000000' },
      { description: 'X', quantity: 1, unit: 'x'.repeat(31) },
      { description: 'X', quantity: 1, unitPriceMinor: -1 },
      { description: 'X', quantity: 1, unitPriceMinor: 1.5 },
      { description: 'X', quantity: 1, productId: randomUUID() },
      { description: 'X', quantity: 1, productId: 'nope' },
    ]
    for (const line of bad) await expectAppError(addQuoteLine(t.db, a.owner, id, line as never), 'invalid_input')
    expect(await linesOf(id)).toEqual([])
    // 边界值可以
    await addQuoteLine(t.db, a.owner, id, { description: 'x'.repeat(2000), quantity: '99999999999.999', unit: 'x'.repeat(30), unitPriceMinor: 0 })
    await addQuoteLine(t.db, a.owner, id, { description: 'Small', quantity: '0.001' })
    expect((await linesOf(id)).length).toBe(2)
  })

  it('满 200 行再加：invalid_input', async () => {
    const a = await seedOrg()
    const q = await seedQuote(a, { lines: [] })
    await asPlat((qq) =>
      qq(`INSERT INTO quote_line (tenant_id, quote_id, position, description, quantity) SELECT $1, $2, g, 'L' || g, 1 FROM generate_series(0, 199) g`, [
        a.tenantId,
        q.id,
      ]),
    )
    await expectAppError(addQuoteLine(t.db, a.owner, q.id, { description: 'Overflow', quantity: 1 }), 'invalid_input')
    expect((await linesOf(q.id)).length).toBe(200)
  })

  it('updateQuoteLine：改字段与单价来源、总额重算；运费行不能带产品', async () => {
    const a = await seedOrg()
    const product = await seedProduct(a)
    const id = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD' })
    const l = await addQuoteLine(t.db, a.owner, id, { description: 'Panel', quantity: 2, unitPriceMinor: 100, productId: product })
    await updateQuoteLine(t.db, a.owner, l, { quantity: '3.5', unitPriceMinor: 201, description: 'Panel B', unit: 'set' })
    expect(await one(`SELECT description, unit, quantity::text AS qty, unit_price_minor, price_source FROM quote_line WHERE id = $1`, [l])).toMatchObject({
      description: 'Panel B',
      unit: 'set',
      price_source: 'MANUAL',
    })
    expect(Number((await quoteRow(id))!.total_minor)).toBe(704) // 3.5 × 201 = 703.5 → 704
    await updateQuoteLine(t.db, a.owner, l, { unitPriceMinor: null as never })
    expect(await one(`SELECT unit_price_minor, price_source FROM quote_line WHERE id = $1`, [l])).toEqual({ unit_price_minor: null, price_source: null })
    expect(Number((await quoteRow(id))!.total_minor)).toBe(0)
    await expectAppError(updateQuoteLine(t.db, a.owner, l, { kind: 'SHIPPING' }), 'invalid_input')
    await expectAppError(updateQuoteLine(t.db, a.owner, l, { quantity: '1.0001' }), 'invalid_input')
    await expectAppError(updateQuoteLine(t.db, a.owner, l, { description: '' }), 'invalid_input')
    const ship = await addQuoteLine(t.db, a.owner, id, { kind: 'SHIPPING', description: 'Freight', quantity: 1 })
    await expectAppError(updateQuoteLine(t.db, a.owner, ship, { productId: product }), 'invalid_input')
    expect(await one(`SELECT kind, product_id FROM quote_line WHERE id = $1`, [l])).toEqual({ kind: 'ITEM', product_id: product })
    expect((await one(`SELECT product_id FROM quote_line WHERE id = $1`, [ship]))!.product_id).toBeNull()
    await expectAppError(updateQuoteLine(t.db, a.owner, 'nope', { description: 'x' }), 'invalid_input')
    await expectAppError(updateQuoteLine(t.db, a.owner, randomUUID(), { description: 'x' }), 'not_found')
  })

  it('removeQuoteLine：删行并重算总额', async () => {
    const a = await seedOrg()
    const id = await createQuote(t.db, a.owner, { kind: 'QUOTE', currency: 'USD' })
    const l1 = await addQuoteLine(t.db, a.owner, id, { description: 'A', quantity: 1, unitPriceMinor: 100 })
    await addQuoteLine(t.db, a.owner, id, { description: 'B', quantity: 1, unitPriceMinor: 250 })
    expect(Number((await quoteRow(id))!.total_minor)).toBe(350)
    await removeQuoteLine(t.db, a.owner, l1)
    expect((await linesOf(id)).map((l) => l.description)).toEqual(['B'])
    expect(Number((await quoteRow(id))!.total_minor)).toBe(250)
    await expectAppError(removeQuoteLine(t.db, a.owner, randomUUID()), 'not_found')
  })

  it('已发出的报价：加、改、删行一律 invalid_transition，行与总额不变', async () => {
    const a = await seedOrg()
    const sent = await seedQuote(a, { send: true })
    const line = (await linesOf(sent.id))[0]!.id as string
    await expectAppError(addQuoteLine(t.db, a.owner, sent.id, { description: 'Late', quantity: 1, unitPriceMinor: 1 }), 'invalid_transition')
    await expectAppError(updateQuoteLine(t.db, a.owner, line, { unitPriceMinor: 1 }), 'invalid_transition')
    await expectAppError(removeQuoteLine(t.db, a.owner, line), 'invalid_transition')
    const ls = await linesOf(sent.id)
    expect(ls.length).toBe(1)
    expect(Number(ls[0]!.unit_price_minor)).toBe(1500)
    expect(Number((await quoteRow(sent.id))!.total_minor)).toBe(15000)
  })
})

// ---------------------------------------------------------------- A7 sendQuote

describe('A7 sendQuote', () => {
  it('发送前核对：没有行、有行没单价、没有或已过有效期、收款账户不在用 → precondition_failed（各有说明），仍是草稿', async () => {
    const a = await seedOrg()
    const msgs: string[] = []
    const noLines = await seedQuote(a, { lines: [] })
    const unpriced = await seedQuote(a, { lines: [{ price: 100 }, { price: null }] })
    const noValid = await seedQuote(a, { validUntil: null })
    const pastValid = await seedQuote(a)
    await asPlat((q) => q(`UPDATE quote SET valid_until = now() - interval '1 minute' WHERE id = $1`, [pastValid.id]))
    const payout = await seedPayout(a)
    const pi = await seedQuote(a, { kind: 'PROFORMA', payoutAccountId: payout })
    await forced(['payout_account'], (q) => q(`UPDATE payout_account SET status = 'RETIRED', retired_at = now() WHERE id = $1`, [payout]))
    for (const id of [noLines.id, unpriced.id, noValid.id, pastValid.id, pi.id]) {
      const e = await expectAppError(sendQuote(t.db, a.owner, id), 'precondition_failed')
      msgs.push(e.message)
      const row = await quoteRow(id)
      expect(row!.status).toBe('DRAFT')
      expect(row!.number).toBeNull()
      expect(row!.public_token_hash).toBeNull()
      expect(await versionsOf(id)).toEqual([])
      expect(await auditOf(id, 'quote.send')).toEqual([])
    }
    expect(new Set([msgs[0], msgs[1], msgs[4]]).size, '没有行、没单价、收款账户三种说明互不相同').toBe(3)
    expect(msgs[2], '有效期问题要有说明').not.toBe(msgs[0])
    expect(msgs[3], '有效期问题要有说明').not.toBe(msgs[1])
  })

  it('首版发送：状态、编号 QT-YYYY-0001、批准人、令牌只存 SHA-256、买家凭令牌可读', async () => {
    const a = await seedOrg()
    const id = await readyDraft(a.owner)
    const r = await sendQuote(t.db, a.owner, id)
    expect(r.number).toBe(`QT-${YEAR}-0001`)
    expect(r.token).toMatch(TOKEN_RE)
    expect(Buffer.from(r.token!, 'base64url').length).toBe(32)
    const row = await quoteRow(id)
    expect(row).toMatchObject({ status: 'SENT', number: `QT-${YEAR}-0001`, approved_by: a.ownerId, revision: 1 })
    expect(row!.sent_at).not.toBeNull()
    expect(row!.token_hex).toBe(sha256(r.token!).toString('hex'))
    const json = await quoteJson(id)
    expect(json.includes(r.token!), '令牌本身不入库').toBe(false)
    expect(json.includes(Buffer.from(r.token!, 'base64url').toString('hex')), '令牌原始字节也不入库').toBe(false)
    const audits = await rows(`SELECT metadata::text AS m FROM audit_log WHERE tenant_id = $1`, [a.tenantId])
    for (const au of audits) expect(String(au.m).includes(r.token!), 'audit_log 不含令牌').toBe(false)
    expect(await buyerCanSee(a.tenantId, id, r.token!)).toBe(true)
    expect(await buyerCanSee(a.tenantId, id, randomBytes(32).toString('base64url'))).toBe(false)
    // 详情显示编号与发送时间
    const d = await getQuote(t.db, a.owner, id)
    expect(d!.number).toBe(`QT-${YEAR}-0001`)
    expect(d!.sentAt).toBeInstanceOf(Date)
  })

  it('编号连续且按类型、租户分开：QT 0001、0002，PI 0001，SP 0001；另一租户也从 0001 起', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const n = async (s: Session, kind: Kind) => (await sendQuote(t.db, s, await readyDraft(s, { kind }))).number
    expect(await n(a.owner, 'QUOTE')).toBe(`QT-${YEAR}-0001`)
    expect(await n(a.owner, 'PROFORMA')).toBe(`PI-${YEAR}-0001`)
    // 中间删掉的草稿不占号
    const dropped = await readyDraft(a.owner)
    await deleteDraftQuote(t.db, a.owner, dropped)
    expect(await n(a.owner, 'QUOTE')).toBe(`QT-${YEAR}-0002`)
    expect(await n(a.owner, 'SAMPLE')).toBe(`SP-${YEAR}-0001`)
    expect(await n(a.owner, 'QUOTE')).toBe(`QT-${YEAR}-0003`)
    expect(await n(b.owner, 'QUOTE')).toBe(`QT-${YEAR}-0001`)
  })

  it('同一事务写发出版本：document 含单据内容与收款账户脱敏信息，不含买家姓名、邮箱、电话', async () => {
    const a = await seedOrg()
    const k = tag()
    const contact = await seedContact(a, { name: `Quentin Buyerman ${k}`, email: `quentin-${k}@buyer.example`, phone: '+84987654321' })
    const inquiry = await seedInquiry(a, { contactId: contact, name: `Inq Person ${k}`, email: `inq-${k}@buyer.example` })
    const payout = await seedPayout(a, { holder: `Holder ${k} Ltd`, bank: `Bank ${k} HK`, last4: '9876', currency: 'USD' })
    const id = await createQuote(t.db, a.owner, {
      kind: 'PROFORMA',
      currency: 'USD',
      inquiryId: inquiry,
      incoterm: 'FOB',
      incotermPlace: 'Haiphong',
      paymentTerms: `30% deposit ${k}`,
      leadTime: `25 days ${k}`,
      validUntil: inDays(10),
      packaging: `Export carton ${k}`,
      containerLoading: `1x20GP ${k}`,
      notes: `Note ${k}`,
    })
    await updateQuote(t.db, a.owner, id, { payoutAccountId: payout, terms: `Terms ${k}` })
    await addQuoteLine(t.db, a.owner, id, { description: `LED Panel ${k}`, quantity: '10', unit: 'pcs', unitPriceMinor: 1500 })
    await addQuoteLine(t.db, a.owner, id, { kind: 'SHIPPING', description: `Sea freight ${k}`, quantity: 1, unitPriceMinor: 2345 })
    const r = await sendQuote(t.db, a.owner, id)
    const vs = await versionsOf(id)
    expect(vs.length).toBe(1)
    const v = vs[0]!
    expect(v).toMatchObject({ number: r.number, revision: 1, currency: 'USD', approved_by: a.ownerId, payout_account_id: payout })
    expect(Number(v.total_minor)).toBe(17345)
    const doc = String(v.doc_text)
    for (const must of [
      a.legalName,
      r.number,
      `LED Panel ${k}`,
      `Sea freight ${k}`,
      '17345',
      'FOB',
      'Haiphong',
      `30% deposit ${k}`,
      `25 days ${k}`,
      `Export carton ${k}`,
      `1x20GP ${k}`,
      `Note ${k}`,
      `Terms ${k}`,
      `Holder ${k} Ltd`,
      `Bank ${k} HK`,
      '9876',
    ]) {
      expect(doc.includes(must), `document 应含 ${must}`).toBe(true)
    }
    for (const mustNot of [`Quentin Buyerman ${k}`, `quentin-${k}@buyer.example`, '+84987654321', `Inq Person ${k}`, `inq-${k}@buyer.example`, r.token!]) {
      expect(doc.includes(mustNot), `document 不应含 ${mustNot}`).toBe(false)
    }
  })

  it('写 audit_log（quote.send）与联系人时间线 activity（QUOTE）；没有联系人时不写 activity', async () => {
    const a = await seedOrg()
    const contact = await seedContact(a)
    const id = await readyDraft(a.owner, { contactId: contact })
    const r = await sendQuote(t.db, a.owner, id)
    const au = await auditOf(id, 'quote.send')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: a.tenantId, target_type: 'quote', target_id: id, actor_id: a.ownerId })
    const meta = au[0]!.metadata as Record<string, unknown>
    expect(JSON.stringify(meta).includes(r.number)).toBe(true)
    expect(
      Object.values(meta).some((x) => x === 1 || x === '1'),
      'metadata 含版本号 1',
    ).toBe(true)
    const acts = await activitiesOf(id)
    expect(acts.length).toBe(1)
    expect(acts[0]).toMatchObject({ tenant_id: a.tenantId, kind: 'QUOTE', quote_id: id, contact_id: contact, actor_type: 'USER', actor_id: a.ownerId })
    expect(String(acts[0]!.note).includes(r.number)).toBe(true)

    const bare = await readyDraft(a.owner)
    await sendQuote(t.db, a.owner, bare)
    expect(await activitiesOf(bare)).toEqual([])
    expect((await auditOf(bare, 'quote.send')).length).toBe(1)
  })

  it('重复发送只生效一次：第二次 invalid_transition，编号、令牌哈希、版本、审计、时间线都不变', async () => {
    const a = await seedOrg()
    const contact = await seedContact(a)
    const id = await readyDraft(a.owner, { contactId: contact })
    const r = await sendQuote(t.db, a.owner, id)
    const before = await quoteJson(id)
    for (let i = 0; i < 3; i++) await expectAppError(sendQuote(t.db, a.owner, id), 'invalid_transition')
    expect(await quoteJson(id)).toBe(before)
    expect((await versionsOf(id)).length).toBe(1)
    expect((await auditOf(id, 'quote.send')).length).toBe(1)
    expect((await activitiesOf(id)).length).toBe(1)
    expect(await buyerCanSee(a.tenantId, id, r.token!)).toBe(true)
  })

  it('发出后冻结：改、删、加行都不行；已接受的再发 invalid_transition', async () => {
    const a = await seedOrg()
    const id = await readyDraft(a.owner)
    await sendQuote(t.db, a.owner, id)
    const before = await quoteJson(id)
    await expectAppError(updateQuote(t.db, a.owner, id, { notes: 'x' }), 'invalid_transition')
    await expectAppError(deleteDraftQuote(t.db, a.owner, id), 'invalid_transition')
    await expectAppError(addQuoteLine(t.db, a.owner, id, { description: 'X', quantity: 1 }), 'invalid_transition')
    expect(await quoteJson(id)).toBe(before)
    const acc = await seedAccepted(a)
    await expectAppError(sendQuote(t.db, a.owner, acc.id), 'invalid_transition')
  })

  it('id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(sendQuote(t.db, a.owner, 'x'), 'invalid_input')
    await expectAppError(sendQuote(t.db, a.owner, randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- A8 reviseQuote

describe('A8 reviseQuote', () => {
  it('从已发送出新版：拷贝全部业务字段与行项目（含单价），上一版此时仍是 SENT', async () => {
    const a = await seedOrg()
    const contact = await seedContact(a)
    const inquiry = await seedInquiry(a, { contactId: contact })
    const product = await seedProduct(a)
    const payout = await seedPayout(a)
    const id = await createQuote(t.db, a.owner, {
      kind: 'PROFORMA',
      currency: 'USD',
      inquiryId: inquiry,
      locale: 'de',
      incoterm: 'CIF',
      incotermPlace: 'Hamburg',
      paymentTerms: 'T/T',
      leadTime: '20 days',
      validUntil: inDays(7),
      packaging: 'Carton',
      containerLoading: '20GP',
      notes: 'N',
    })
    await updateQuote(t.db, a.owner, id, { terms: 'T', payoutAccountId: payout })
    await addQuoteLine(t.db, a.owner, id, { description: 'Panel', quantity: '2.5', unit: 'pcs', unitPriceMinor: 333, productId: product })
    await addQuoteLine(t.db, a.owner, id, { kind: 'SHIPPING', description: 'Freight', quantity: 1, unitPriceMinor: 900 })
    const sent = await sendQuote(t.db, a.owner, id)
    const rev = await reviseQuote(t.db, a.owner, id)
    expect(rev).toMatch(UUID_RE)
    expect(rev).not.toBe(id)
    const r = await quoteRow(rev)
    expect(r).toMatchObject({
      status: 'DRAFT',
      kind: 'PROFORMA',
      revision: 2,
      revises_quote_id: id,
      number: sent.number,
      currency: 'USD',
      locale: 'de',
      incoterm: 'CIF',
      incoterm_place: 'Hamburg',
      payment_terms: 'T/T',
      lead_time: '20 days',
      packaging: 'Carton',
      container_loading: '20GP',
      notes: 'N',
      terms: 'T',
      payout_account_id: payout,
      inquiry_id: inquiry,
      contact_id: contact,
      created_by: a.ownerId,
    })
    expect(Number(r!.total_minor)).toBe(833 + 900)
    const ls = await linesOf(rev)
    expect(ls.map((l) => [l.kind, l.description, l.product_id, Number(l.quantity), l.unit, Number(l.unit_price_minor), l.price_source])).toEqual([
      ['ITEM', 'Panel', product, 2.5, 'pcs', 333, 'MANUAL'],
      ['SHIPPING', 'Freight', null, 1, null, 900, 'MANUAL'],
    ])
    expect((await quoteRow(id))!.status).toBe('SENT')
    // 上一版的行没被挪走
    expect((await linesOf(id)).length).toBe(2)
  })

  it('已有进行中的修订草稿：conflict，只留一份草稿（重放只生效一次）', async () => {
    const a = await seedOrg()
    const sent = await seedQuote(a, { send: true })
    const rev = await reviseQuote(t.db, a.owner, sent.id)
    for (let i = 0; i < 2; i++) await expectAppError(reviseQuote(t.db, a.owner, sent.id), 'conflict')
    expect((await rows(`SELECT id FROM quote WHERE revises_quote_id = $1`, [sent.id])).map((x) => x.id)).toEqual([rev])
    // 删掉修订草稿后可以再出
    await deleteDraftQuote(t.db, a.owner, rev)
    const again = await reviseQuote(t.db, a.owner, sent.id)
    expect(again).toMatch(UUID_RE)
  })

  it('草稿、已接受、已修订不能出新版：invalid_transition', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a)
    const acc = await seedAccepted(a)
    const v1 = await seedQuote(a, { send: true })
    await seedRevision(a, v1.id, { send: true })
    const n = await quotesIn(a.tenantId)
    await expectAppError(reviseQuote(t.db, a.owner, d.id), 'invalid_transition')
    await expectAppError(reviseQuote(t.db, a.owner, acc.id), 'invalid_transition')
    await expectAppError(reviseQuote(t.db, a.owner, v1.id), 'invalid_transition')
    expect(await quotesIn(a.tenantId)).toBe(n)
  })

  it('发出修订版：上一版标 REVISED，同号、链接沿用（令牌哈希相同），返回 token 为 null；旧链接看到的是新版', async () => {
    const a = await seedOrg()
    const contact = await seedContact(a)
    const id = await readyDraft(a.owner, { contactId: contact })
    const first = await sendQuote(t.db, a.owner, id)
    await buyerView(a.tenantId, id, first.token!)
    const rev = await reviseQuote(t.db, a.owner, id)
    await updateQuoteLine(t.db, a.owner, (await linesOf(rev))[0]!.id as string, { unitPriceMinor: 1400 })
    const second = await sendQuote(t.db, a.owner, rev)
    expect(second.number).toBe(first.number)
    expect(second.token).toBeNull()
    const old = await quoteRow(id)
    const neu = await quoteRow(rev)
    expect(old!.status).toBe('REVISED')
    expect(neu).toMatchObject({ status: 'SENT', revision: 2, number: first.number, approved_by: a.ownerId })
    expect(neu!.token_hex).toBe(sha256(first.token!).toString('hex'))
    expect(await buyerCanSee(a.tenantId, rev, first.token!)).toBe(true)
    expect(await buyerCanSee(a.tenantId, id, first.token!)).toBe(false)
    const vs = await versionsOf(rev)
    expect(vs.length).toBe(1)
    expect(vs[0]).toMatchObject({ revision: 2, number: first.number })
    expect(Number(vs[0]!.total_minor)).toBe(14000)
    const au = await auditOf(rev, 'quote.send')
    expect(au.length).toBe(1)
    expect(Object.values(au[0]!.metadata as Record<string, unknown>).some((x) => x === 2 || x === '2')).toBe(true)
    // 列表默认只剩新版
    const list = ids(await listQuotes(t.db, a.owner, {}))
    expect(list).toContain(rev)
    expect(list).not.toContain(id)
  })

  it('从已过期出新版：发出后上一版仍是 EXPIRED，链接沿用', async () => {
    const a = await seedOrg()
    const q = await seedQuote(a, { send: true })
    await markExpired(q.id)
    const rev = await reviseQuote(t.db, a.owner, q.id)
    await updateQuote(t.db, a.owner, rev, { validUntil: inDays(5) })
    const r = await sendQuote(t.db, a.owner, rev)
    expect(r.token).toBeNull()
    expect((await quoteRow(q.id))!.status).toBe('EXPIRED')
    expect((await quoteRow(rev))!.token_hex).toBe(sha256(q.token!).toString('hex'))
    expect(await buyerCanSee(a.tenantId, rev, q.token!)).toBe(true)
  })
})

// ---------------------------------------------------------------- A9 rotateQuoteLink

describe('A9 rotateQuoteLink', () => {
  it('换链接：返回新令牌，库里存新令牌哈希，旧链接立即失效；写 audit_log（quote.rotate_link）', async () => {
    const a = await seedOrg()
    const q = await seedQuote(a, { send: true })
    const tok = await rotateQuoteLink(t.db, a.owner, q.id)
    expect(tok).toMatch(TOKEN_RE)
    expect(tok).not.toBe(q.token)
    expect((await quoteRow(q.id))!.token_hex).toBe(sha256(tok).toString('hex'))
    expect(await buyerCanSee(a.tenantId, q.id, q.token!)).toBe(false)
    expect(await buyerCanSee(a.tenantId, q.id, tok)).toBe(true)
    expect((await quoteJson(q.id)).includes(tok)).toBe(false)
    const au = await auditOf(q.id, 'quote.rotate_link')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: a.tenantId, target_type: 'quote', actor_id: a.ownerId })
    // 再换一次，上一个新令牌也失效
    const tok2 = await rotateQuoteLink(t.db, a.owner, q.id)
    expect(tok2).not.toBe(tok)
    expect(await buyerCanSee(a.tenantId, q.id, tok)).toBe(false)
    expect(await buyerCanSee(a.tenantId, q.id, tok2)).toBe(true)
    expect((await auditOf(q.id, 'quote.rotate_link')).length).toBe(2)
  })

  it('已查看、已接受也能换；草稿、已过期、已修订 invalid_transition', async () => {
    const a = await seedOrg()
    const v = await seedQuote(a, { send: true })
    await buyerView(a.tenantId, v.id, v.token!)
    const tv = await rotateQuoteLink(t.db, a.owner, v.id)
    expect(await buyerCanSee(a.tenantId, v.id, tv)).toBe(true)
    const acc = await seedAccepted(a)
    const ta = await rotateQuoteLink(t.db, a.owner, acc.id)
    expect(await buyerCanSee(a.tenantId, acc.id, ta)).toBe(true)
    expect(await buyerCanSee(a.tenantId, acc.id, acc.token)).toBe(false)

    const d = await seedQuote(a)
    await expectAppError(rotateQuoteLink(t.db, a.owner, d.id), 'invalid_transition')
    expect((await quoteRow(d.id))!.public_token_hash).toBeNull()
    const ex = await seedQuote(a, { send: true })
    await markExpired(ex.id)
    await expectAppError(rotateQuoteLink(t.db, a.owner, ex.id), 'invalid_transition')
    const v1 = await seedQuote(a, { send: true })
    await seedRevision(a, v1.id, { send: true })
    await expectAppError(rotateQuoteLink(t.db, a.owner, v1.id), 'invalid_transition')
    expect((await quoteRow(v1.id))!.token_hex).toBe(sha256(v1.token!).toString('hex'))
    expect((await auditOf(d.id, 'quote.rotate_link')).length).toBe(0)
  })
})

// ---------------------------------------------------------------- A10 deleteDraftQuote

describe('A10 deleteDraftQuote', () => {
  it('草稿连同行项目删除；已发出的 invalid_transition；不存在 not_found', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a, { lines: [{}, {}] })
    await deleteDraftQuote(t.db, a.owner, d.id)
    expect(await quoteRow(d.id)).toBeUndefined()
    expect(await linesOf(d.id)).toEqual([])
    const sent = await seedQuote(a, { send: true })
    const acc = await seedAccepted(a)
    await expectAppError(deleteDraftQuote(t.db, a.owner, sent.id), 'invalid_transition')
    await expectAppError(deleteDraftQuote(t.db, a.owner, acc.id), 'invalid_transition')
    expect((await quoteRow(sent.id))!.status).toBe('SENT')
    expect((await quoteRow(acc.id))!.status).toBe('ACCEPTED')
    await expectAppError(deleteDraftQuote(t.db, a.owner, d.id), 'not_found')
    await expectAppError(deleteDraftQuote(t.db, a.owner, 'nope'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- A11 convertQuoteToOrder

describe('A11 convertQuoteToOrder', () => {
  it('已接受转订单：生产中、创建人是本人；再转 conflict（重放只生效一次）', async () => {
    const a = await seedOrg()
    const fin = await addMember(a, 'FINANCE')
    const acc = await seedAccepted(a)
    const oid = await convertQuoteToOrder(t.db, a.owner, acc.id)
    expect(oid).toMatch(UUID_RE)
    expect(await orderRow(oid)).toMatchObject({ tenant_id: a.tenantId, quote_id: acc.id, status: 'IN_PRODUCTION', created_by: a.ownerId })
    for (let i = 0; i < 2; i++) await expectAppError(convertQuoteToOrder(t.db, a.owner, acc.id), 'conflict')
    await expectAppError(convertQuoteToOrder(t.db, fin, acc.id), 'conflict')
    expect((await ordersOf(acc.id)).length).toBe(1)
    const d = await getQuote(t.db, a.owner, acc.id)
    expect(d!.order).toMatchObject({ id: oid, status: 'IN_PRODUCTION' })
    expect(d!.caps.canConvert).toBe(false)
    const item = (await listQuotes(t.db, a.owner, {})).items.find((i: { id: string }) => i.id === acc.id)
    expect(item!.orderStatus).toBe('IN_PRODUCTION')
    // 财务也能转（有 quote.create 写权限）
    const acc2 = await seedAccepted(a)
    const oid2 = await convertQuoteToOrder(t.db, fin, acc2.id)
    expect((await orderRow(oid2))!.created_by).toBe(fin.userId)
  })

  it('没接受的不能转：invalid_transition', async () => {
    const a = await seedOrg()
    const d = await seedQuote(a)
    const sent = await seedQuote(a, { send: true })
    const v = await seedQuote(a, { send: true })
    await buyerView(a.tenantId, v.id, v.token!)
    const ex = await seedQuote(a, { send: true })
    await markExpired(ex.id)
    for (const id of [d.id, sent.id, v.id, ex.id]) {
      await expectAppError(convertQuoteToOrder(t.db, a.owner, id), 'invalid_transition')
      expect(await ordersOf(id)).toEqual([])
    }
    await expectAppError(convertQuoteToOrder(t.db, a.owner, randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- A12 updateOrderStatus

describe('A12 updateOrderStatus', () => {
  it('生产中 → 已发货（要运单号）→ 已完成；之后不能再变', async () => {
    const a = await seedOrg()
    const acc = await seedAccepted(a, { order: true })
    const oid = acc.orderId!
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: 'ab' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: '#BAD-123' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: 'x'.repeat(65) }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'COMPLETED' }), 'invalid_transition')
    expect((await orderRow(oid))!.status).toBe('IN_PRODUCTION')
    await updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', carrier: 'DHL', trackingNumber: 'JD0146 0000 1234/5' })
    const o1 = await orderRow(oid)
    expect(o1).toMatchObject({ status: 'SHIPPED', carrier: 'DHL', tracking_number: 'JD0146 0000 1234/5' })
    expect(o1!.shipped_at).not.toBeNull()
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: 'too late' }), 'invalid_transition')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: 'NEW123' }), 'invalid_transition')
    await updateOrderStatus(t.db, a.owner, oid, { status: 'COMPLETED' })
    const o2 = await orderRow(oid)
    expect(o2!.status).toBe('COMPLETED')
    expect(o2!.completed_at).not.toBeNull()
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: 'x' }), 'invalid_transition')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: 'NEW123' }), 'invalid_transition')
    const d = await getQuote(t.db, a.owner, acc.id)
    expect(d!.order).toMatchObject({ status: 'COMPLETED', carrier: 'DHL', trackingNumber: 'JD0146 0000 1234/5' })
    expect(d!.order!.shippedAt).toBeInstanceOf(Date)
    expect(d!.order!.completedAt).toBeInstanceOf(Date)
  })

  it('生产中 → 已取消（原因 1～1000 必填）；取消后不能再变', async () => {
    const a = await seedOrg()
    const acc = await seedAccepted(a, { order: true })
    const oid = acc.orderId!
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: '   ' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: 'x'.repeat(1001) }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'IN_PRODUCTION' as never }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'LOST' as never }), 'invalid_input')
    expect((await orderRow(oid))!.status).toBe('IN_PRODUCTION')
    await updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: 'Buyer withdrew' })
    const o = await orderRow(oid)
    expect(o).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Buyer withdrew' })
    expect(o!.cancelled_at).not.toBeNull()
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'SHIPPED', trackingNumber: 'ABC123' }), 'invalid_transition')
    await expectAppError(updateOrderStatus(t.db, a.owner, oid, { status: 'CANCELLED', cancelReason: 'again' }), 'invalid_transition')
    expect((await orderRow(oid))!.cancel_reason).toBe('Buyer withdrew')
    const d = await getQuote(t.db, a.owner, acc.id)
    expect(d!.order).toMatchObject({ status: 'CANCELLED', cancelReason: 'Buyer withdrew' })
  })

  it('订单号不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(updateOrderStatus(t.db, a.owner, 'nope', { status: 'COMPLETED' }), 'invalid_input')
    await expectAppError(updateOrderStatus(t.db, a.owner, randomUUID(), { status: 'COMPLETED' }), 'not_found')
  })
})

// ---------------------------------------------------------------- A13 条款模板

describe('A13 条款模板', () => {
  it('新建、按语言列出（未归档，按 kind、title）、归档', async () => {
    const a = await seedOrg()
    const fin = await addMember(a, 'FINANCE')
    const w = await createTermsTemplate(t.db, a.owner, { kind: 'WARRANTY', locale: 'en', title: 'Warranty B', body: 'Two years.', isDefault: true })
    expect(w).toMatch(UUID_RE)
    expect(await one(`SELECT kind, locale, title, body, is_default, archived_at, created_by FROM terms_template WHERE id = $1`, [w])).toMatchObject({
      kind: 'WARRANTY',
      locale: 'en',
      title: 'Warranty B',
      body: 'Two years.',
      is_default: true,
      archived_at: null,
    })
    const w2 = await createTermsTemplate(t.db, fin, { kind: 'WARRANTY', locale: 'en', title: 'Warranty A', body: 'One year.' })
    const br = await createTermsTemplate(t.db, a.owner, { kind: 'BREACH', locale: 'en', title: 'Zeta breach', body: 'Penalty.' })
    const de = await createTermsTemplate(t.db, a.owner, { kind: 'OTHER', locale: 'de', title: 'Sonstiges', body: 'Text.' })
    const gone = await createTermsTemplate(t.db, a.owner, { kind: 'OTHER', locale: 'en', title: 'Old', body: 'Old.' })
    await archiveTermsTemplate(t.db, a.owner, gone)
    expect((await one(`SELECT archived_at FROM terms_template WHERE id = $1`, [gone]))!.archived_at).not.toBeNull()

    const en = asList(await listTermsTemplates(t.db, a.owner, { locale: 'en' }))
    expect(en.map((x: { id: string }) => x.id)).toEqual([br, w2, w])
    const all = asList(await listTermsTemplates(t.db, a.owner, {}))
    expect(sorted(all.map((x: { id: string }) => x.id))).toEqual(sorted([br, w2, w, de]))
    expect(all.map((x: { id: string }) => x.id)).not.toContain(gone)
  })

  it('非法入参 invalid_input；同类同语言第二个默认 conflict', async () => {
    const a = await seedOrg()
    const s = a.owner
    const bad: Record<string, unknown>[] = [
      { kind: 'PRICE', locale: 'en', title: 'T', body: 'B' },
      { kind: 'OTHER', locale: 'EN!', title: 'T', body: 'B' },
      { kind: 'OTHER', locale: 'en', title: '  ', body: 'B' },
      { kind: 'OTHER', locale: 'en', title: 'x'.repeat(201), body: 'B' },
      { kind: 'OTHER', locale: 'en', title: 'T', body: '' },
      { kind: 'OTHER', locale: 'en', title: 'T', body: 'x'.repeat(20001) },
    ]
    for (const input of bad) await expectAppError(createTermsTemplate(t.db, s, input as never), 'invalid_input')
    expect(await templatesIn(a.tenantId)).toBe(0)
    await createTermsTemplate(t.db, s, { kind: 'OTHER', locale: 'en', title: 'x'.repeat(200), body: 'x'.repeat(20000) })
    await createTermsTemplate(t.db, s, { kind: 'WARRANTY', locale: 'en', title: 'W1', body: 'B', isDefault: true })
    await expectAppError(createTermsTemplate(t.db, s, { kind: 'WARRANTY', locale: 'en', title: 'W2', body: 'B', isDefault: true }), 'conflict')
    expect(await templatesIn(a.tenantId)).toBe(2)
    await expectAppError(archiveTermsTemplate(t.db, s, 'nope'), 'invalid_input')
    await expectAppError(archiveTermsTemplate(t.db, s, randomUUID()), 'not_found')
  })

  it('跨租户：列表不含别人的模板', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    await seedTemplate(b, { title: 'B only' })
    const mine = await seedTemplate(a, { title: 'A only' })
    expect(asList(await listTermsTemplates(t.db, a.owner, {})).map((x: { id: string }) => x.id)).toEqual([mine])
  })
})

// ---------------------------------------------------------------- A14 listQuoteOptions

describe('A14 listQuoteOptions', () => {
  it('只列本租户 ACTIVE 的收款账户与产品', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const pay = await seedPayout(a, { label: 'USD main', bank: 'HSBC HK', currency: 'USD', last4: '1111' })
    await seedPayout(a, { status: 'PENDING', last4: '2222' })
    await seedPayout(a, { status: 'RETIRED', last4: '3333' })
    await seedPayout(b, { last4: '4444' })
    const p1 = await seedProduct(a, { name: '面板灯 A', modelNo: 'PL-600' })
    await seedProduct(a, { status: 'DRAFT' })
    await seedProduct(a, { status: 'DISCONTINUED' })
    await seedProduct(b)
    const o = await listQuoteOptions(t.db, a.owner)
    expect(o.payoutAccounts).toEqual([{ id: pay, label: 'USD main', bankName: 'HSBC HK', currency: 'USD', last4: '1111' }])
    expect(o.products).toEqual([{ id: p1, name: '面板灯 A', modelNo: 'PL-600' }])
    expect(JSON.stringify(o).includes('details')).toBe(false)
  })

  it('产品最多 500 个', async () => {
    const a = await seedOrg()
    await asPlat((q) =>
      q(`INSERT INTO product (tenant_id, name_zh, slug, status) SELECT $1, '产品 ' || g, 'bulk-' || g, 'ACTIVE' FROM generate_series(1, 501) g`, [a.tenantId]),
    )
    const o = await listQuoteOptions(t.db, a.owner)
    expect(o.products.length).toBe(500)
    expect(o.payoutAccounts).toEqual([])
  })
})
