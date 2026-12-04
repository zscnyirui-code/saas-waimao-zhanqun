// ADM-WALLET 验收（规格 docs/engineering/adm-wallet-spec.md 第 A 节 0～16）：商户后台钱包页面的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。模块背景见 docs/spec/modules/A5-钱包与按量计费.md。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。入账、补偿、冲正、退款审批、消耗、冻结在产品里是运营台和工作流的事，
// 这里用库所有者连接（t.admin）切到 app_platform，按真实流转直接写，员工动作都记在本文件建的一个 staff_account 名下：
//   充值：先 PENDING（MANUAL、created_by 成员）再 UPDATE 成 CREDITED（bank_reference、credited_by 员工）→ 触发器记 TOPUP；
//   冲正：INSERT wallet_ledger（ADJUSTMENT、reverses_entry_id、原因、员工）→ 触发器把充值改成 REVERSED、把退款改成 FAILED；
//   补偿：INSERT credit_grant（granted_by 员工）→ 触发器记 COMPENSATION；
//   退款：商户侧 REQUESTED，再 UPDATE 成 APPROVED（decided_by 员工、approved = (payout + fee) × 每最小单位 micros）→ 触发器记 REFUND；
//   消耗：INSERT usage_charge（按发生时生效的价目版本、加价、汇率）→ 触发器记 USAGE；冻结：INSERT hold，结算时 UPDATE 成 SETTLED。
// 唯一的例外：第 1 版价目表要能给“上个月”的消耗计价，生效时间必须早于发布时刻，真实流程（published_at 取数据库时钟、
//   不许追溯生效）做不到，所以只有它由库所有者在事务内临时 DISABLE TRIGGER USER 直接写成 PUBLISHED。第 2 版（预告）按真实流程发布。
// price_list、fx_rate 是平台表、全库共用：第一个 describe 在还没有任何价目表时跑“没有已发布的版本”。
// fx_rate 全库只有 MYR（两版，最新 4.5）、VND（25000）、CNY（7.12345678），没有 SGD 的汇率。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；非成员、已停用成员、拿别家租户号冒充：所有函数 forbidden；
//   walletCapabilities 对非成员 forbidden 或返回三个 false 都接受；对编辑、业务、只读必须返回三个 false、不抛错（规格写明）。
// - 写操作的权限检查先于业务检查：没有写权限的角色对已开钱包的租户 openWallet 也是 forbidden，不是 conflict。
// - openWallet、declareTransfer、requestRefund “返回 id”：接受字符串，或带 id 字段的对象。
// - 金额校验的错误码：解析失败、负数、多余小数、超过上限 → invalid_input（规格通则）。
//   低于最低充值额、或为 0：invalid_input 与 precondition_failed 都接受（规格只写“不低于”“> 0”，没给码）。
//   requestRefund 超出可退额 → precondition_failed（规格写明）；金额为 0 时 invalid_input 与 precondition_failed 都接受。
// - declareTransfer 的上限：没有汇率时不设上限；有汇率时只断言“明确低于 / 明确高于 1,000,000 × rate”的两侧，
//   不断言 floor / ceil 的边界那一分（CNY 精确值 7,123,456.78：只断言 7123456 通过、7123457.01 拒绝）。最低额按规格 ceil(10 × rate) 主单位（CNY 是 72）。
// - updateWalletSettings、setBudget、requestRefund 的十进制按 microsFromMajor 解析：只断言 7 位小数被拒，不断言 3～6 位小数被接受。
// - 分页：pageSize 超过上限抛 invalid_input 或按上限截断都接受；pageSize = 0、page = 0 抛 invalid_input 或归一都接受。
// - 时间字段允许是 ISO 字符串或 Date，一律 new Date(x) 比较；日期列（period_start/end）允许 'YYYY-MM-DD' 或 Date。
// - getWallet 的 daysLeft：所有消耗都在近 30 天内，数据凑成可整除（日均 100,000 micros），断言向下取整的结果。
// - usageSummary、listUsage、导出、预算只用不挂在冻结下的消耗（挂在冻结下、尚未结算的消耗算不算，规格没写死，不测）。
// - getBudgets：返回七格的数组，或 { cells | items | budgets: 七格 } 都接受。heldMicros 若在每格上，按格断言
//   （TOTAL 是全部 ACTIVE 冻结、其余按 budget_scope）；否则断言顶层 heldMicros（数字 = 全部冻结之和，或按 scope 的对象）。
// - getPriceList 的条目字段名没写死：按 code 找条目，断言条目里的数值含原价与商户价（token 类每百万 token，其余单价）。
// - exportUsageCsv：返回字符串，或带 csv / content / body 字段的对象。布尔列接受 true/false、1/0、yes/no。
//   金额列（price_usd、amount）是十进制字符串，按数值比较；美元钱包的 fx_rate 为空。10,000 行上限不测（PGlite 下太慢）。
// - 审计：按租户与 action 查；actor_type 为 USER、actor_id 为本人；metadata 不含备注、退款原因全文。
// - 重放：openWallet 第二次 conflict、setBudget 同值第二次 invalid_transition、requestRefund 已有 REQUESTED 时 conflict，
//   库里只生效一次、审计只一条。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  declareTransfer,
  exportUsageCsv,
  getBudgets,
  getPriceList,
  getWallet,
  listInvoices,
  listLedger,
  listRefunds,
  listTopups,
  listUsage,
  openWallet,
  refundable,
  requestRefund,
  setBudget,
  updateWalletSettings,
  usageSummary,
  walletCapabilities,
} from '../src/server/wallet'

let t: TestDb

// ---------------------------------------------------------------- 常量与工具

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Cur = 'USD' | 'MYR' | 'SGD' | 'VND' | 'CNY'

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const M = 1_000_000
const DAY = 86_400_000
const STAFF = randomUUID()
const tag = () => randomBytes(4).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ms = (v: unknown) => new Date(v as string).getTime()
const ymdOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(v as string).toISOString().slice(0, 10))
const MPM: Record<Cur, number> = { USD: 10_000, MYR: 10_000, SGD: 10_000, CNY: 10_000, VND: 1_000_000 }

// UTC 时间口径
const startOfMonth = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
const startOfDay = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
const monthStr = (d: Date) => d.toISOString().slice(0, 7)
const thisMonth = () => monthStr(new Date())
const prevMonth = () => monthStr(new Date(startOfMonth().getTime() - 1))
/** 本月 1 日 0 点到现在之间的某一刻（f ∈ [0, 1)），保证不晚于现在、落在本月 */
const inMonth = (f: number) => new Date(startOfMonth().getTime() + Math.floor((Date.now() - startOfMonth().getTime()) * f))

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

/** 临时关掉若干表的用户触发器，以 app_platform 直接写（只用于第 1 版价目表） */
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

const auditsIn = (tenantId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [tenantId, action])
const meta = (a: Record<string, unknown>): Any => (typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata)

/** 员工身份、密文列、水单存储键一律不许出现在返回值里 */
function expectNoHidden(v: unknown, secrets: string[] = []): void {
  const s = JSON.stringify(v)
  expect(s).not.toMatch(/payment_?ref|slip_?storage|slip_?key|payout_?account|staff_?id|credited_?by|decided_?by|granted_?by|_enc\b|Enc"/i)
  expect(s).not.toContain(STAFF)
  for (const x of secrets) expect(s).not.toContain(x)
}

// ---------------------------------------------------------------- 造数据

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
  currency?: Cur
  walletId?: string
}

async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0')`,
      [tenantId, `wl-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role, opts: { suspended?: boolean; name?: string } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [
      userId,
      `${role.toLowerCase()}-${tg}@example.com`,
      opts.name ?? `成员-${tg}`,
    ])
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

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
}

async function seedWallet(org: Org, currency: Cur = 'USD'): Promise<string> {
  const r = await one(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, currency, org.ownerId])
  org.currency = currency
  org.walletId = r!.id as string
  return org.walletId
}

async function orgWithWallet(currency: Cur = 'USD'): Promise<Org> {
  const org = await seedOrg()
  await seedWallet(org, currency)
  return org
}

interface TopupSeed {
  fee?: number
  note?: string | null
  slip?: string | null
  ref?: string
  by?: string
  ago?: number // 分钟
  status?: 'PENDING' | 'CREDITED' | 'FAILED'
}
/** 转账充值：默认按真实流程入账（PENDING → CREDITED，由员工填流水号） */
async function seedTopup(org: Org, amountMinor: number, o: TopupSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat(async (q) => {
    await q(
      `INSERT INTO topup (id, tenant_id, currency, method, amount_minor, fee_minor, slip_storage_key, note, created_by, created_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $5, $6, $7, $8, now() - make_interval(mins => $9::int))`,
      [id, org.tenantId, org.currency, amountMinor, o.fee ?? 0, o.slip ?? null, o.note ?? null, o.by ?? org.ownerId, o.ago ?? 0],
    )
    const status = o.status ?? 'CREDITED'
    if (status === 'CREDITED') {
      await q(`UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1`, [id, o.ref ?? `BR-${tag()}${tag()}`, STAFF])
    } else if (status === 'FAILED') {
      await q(`UPDATE topup SET status = 'FAILED' WHERE id = $1`, [id])
    }
  })
  return id
}

/** 员工冲正某张单据对应的那条流水 */
async function reverseEntry(org: Org, col: 'topup_id' | 'refund_request_id', docId: string): Promise<void> {
  await asPlat(async (q) => {
    const e = (await q(`SELECT id, amount_micros FROM wallet_ledger WHERE tenant_id = $1 AND ${col} = $2`, [org.tenantId, docId]))[0]!
    await q(
      `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
       VALUES ($1, $2, 'ADJUSTMENT', $3, $4, '冲正：入错账', $5, $6)`,
      [org.tenantId, org.currency, -Number(e.amount_micros), e.id, STAFF, `rev:${e.id}`],
    )
  })
}

async function seedAdjustment(org: Org, micros: number, reason: string): Promise<void> {
  await asPlat((q) =>
    q(
      `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reason, staff_id, idempotency_key)
       VALUES ($1, $2, 'ADJUSTMENT', $3, $4, $5, $6)`,
      [org.tenantId, org.currency, micros, reason, STAFF, `adj:${tag()}${tag()}`],
    ),
  )
}

async function seedComp(org: Org, micros: number, reason = '服务中断补偿'): Promise<string> {
  const r = await one(
    `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [org.tenantId, org.currency, micros, reason, STAFF, `cg:${tag()}${tag()}`],
  )
  return r!.id as string
}

const PAYOUT_HEX = 'c0ffee00deadbeef5ec2e7'
interface RefundSeed {
  reason?: string | null
  topupId?: string | null
  ago?: number
  approve?: { payoutMinor: number; feeMinor: number; route?: string; note?: string }
  reject?: string
}
async function seedRefund(org: Org, requestedMicros: number, o: RefundSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat(async (q) => {
    await q(
      `INSERT INTO refund_request (id, tenant_id, currency, requested_micros, reason, topup_id, requested_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(mins => $8::int))`,
      [id, org.tenantId, org.currency, requestedMicros, o.reason ?? null, o.topupId ?? null, org.ownerId, o.ago ?? 0],
    )
    if (o.approve) {
      const a = o.approve
      const approved = (a.payoutMinor + a.feeMinor) * MPM[org.currency!]
      await q(
        `UPDATE refund_request SET status = 'APPROVED', decided_by = $2, approved_micros = $3, fee_minor = $4, payout_minor = $5,
                route = $6, payout_account_enc = decode($7, 'hex'), decision_note = $8 WHERE id = $1`,
        [id, STAFF, approved, a.feeMinor, a.payoutMinor, a.route ?? 'ORIGINAL_BANK_ACCOUNT', PAYOUT_HEX, a.note ?? '已批准'],
      )
    } else if (o.reject) {
      await q(`UPDATE refund_request SET status = 'REJECTED', decided_by = $2, decision_note = $3 WHERE id = $1`, [id, STAFF, o.reject])
    }
  })
  return id
}

async function seedHold(org: Org, micros: number, o: { task?: string; scope?: string | null } = {}): Promise<string> {
  const r = await one(
    `INSERT INTO hold (tenant_id, currency, amount_micros, task_key, budget_scope, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [org.tenantId, org.currency, micros, o.task ?? 'site.build', o.scope ?? null, `hold:${tag()}${tag()}`],
  )
  return r!.id as string
}
const settleHold = (holdId: string) => asPlat((q) => q(`UPDATE hold SET status = 'SETTLED' WHERE id = $1`, [holdId]))

// ---------- 价目表与汇率（全库共用）

const PRICE: { v1?: string; items: Record<string, string>; endpoint?: string } = { items: {} }
const FX: Record<string, { id: string; rate: string }> = {}

async function ensurePrice(): Promise<void> {
  if (PRICE.v1) return
  const ep = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region)
       VALUES ($1, $2, 'alibaba-intl', 'qwen-wt', 'https://example.invalid/v1', 'VENDOR', 'SG')`,
      [ep, `wt-ep-${tag()}`],
    ),
  )
  PRICE.endpoint = ep
  const listId = randomUUID()
  await forced(['price_list', 'price_item'], async (q) => {
    await q(
      `INSERT INTO price_list (id, version, status, markup_bps, effective_from, contains_increase, change_note, published_at, published_by)
       VALUES ($1, 1, 'PUBLISHED', 3000, '2025-01-01T00:00:00Z', false, '首版', '2025-01-01T00:00:00Z', $2)`,
      [listId, STAFF],
    )
    const add = async (code: string, cols: Record<string, unknown>) => {
      const id = randomUUID()
      const keys = ['id', 'price_list_id', 'markup_bps', 'code', ...Object.keys(cols)]
      const vals = [id, listId, 3000, code, ...Object.values(cols)]
      await q(`INSERT INTO price_item (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, vals)
      PRICE.items[code] = id
    }
    await add('wt-text', {
      kind: 'MODEL',
      unit: 'TOKEN',
      model_endpoint_id: ep,
      provider: 'alibaba-intl',
      model: 'qwen-wt',
      data_region: 'SG',
      input_cost_per_mtok_micros: 1_000_000,
      output_cost_per_mtok_micros: 2_000_000,
      cached_cost_per_mtok_micros: 500_000,
      input_price_per_mtok_micros: 1_300_000,
      output_price_per_mtok_micros: 2_600_000,
      cached_price_per_mtok_micros: 650_000,
    })
    await add('wt-image', {
      kind: 'MODEL',
      unit: 'IMAGE',
      model_endpoint_id: ep,
      provider: 'alibaba-intl',
      model: 'wanx-wt',
      data_region: 'SG',
      unit_cost_micros: 40_000,
      unit_price_micros: 52_000,
    })
    // 供应商、模型名是价目快照里的自由文本：用来测 CSV 的公式防护与转义
    await add('wt-evil', {
      kind: 'MODEL',
      unit: 'TOKEN',
      model_endpoint_id: ep,
      provider: '@prov,x',
      model: '=HYPER("a,b")',
      data_region: 'SG',
      input_cost_per_mtok_micros: 1_000_000,
      output_cost_per_mtok_micros: 1_000_000,
      input_price_per_mtok_micros: 1_300_000,
      output_price_per_mtok_micros: 1_300_000,
    })
    await add('x_post', { kind: 'THIRD_PARTY', unit: 'COUNT', fee_type: 'X_POST', unit_cost_micros: 10_000, unit_price_micros: 13_000 })
  })
  PRICE.v1 = listId
}

async function seedFx(): Promise<void> {
  const put = async (date: string, cur: string, rate: string) => {
    const r = await one(`INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ($1, $2, $3, 'test') RETURNING id`, [date, cur, rate])
    return r!.id as string
  }
  await put('2026-01-01', 'MYR', '4.00000000')
  FX.MYR = { id: await put('2026-06-01', 'MYR', '4.50000000'), rate: '4.50000000' }
  FX.VND = { id: await put('2026-06-01', 'VND', '25000.00000000'), rate: '25000.00000000' }
  FX.CNY = { id: await put('2026-06-01', 'CNY', '7.12345678'), rate: '7.12345678' }
}

/** 商户价 = ceil(原价 × 1.3)，与库里 CHECK 的整数算法一致 */
const priceOf = (cost: number) => Number((BigInt(cost) * 13000n + 9999n) / 10000n)
/** 折成钱包币种：ceil(price × rate)，rate 最多 8 位小数 */
function amountOf(price: number, cur: Cur): number {
  if (cur === 'USD') return price
  const [i, f = ''] = FX[cur]!.rate.split('.')
  const scaled = BigInt(`${i}${f.padEnd(8, '0')}`)
  const p = BigInt(price) * scaled
  const d = 100_000_000n
  return Number(p / d + (p % d === 0n ? 0n : 1n))
}

interface UseSeed {
  item?: 'wt-text' | 'wt-image' | 'wt-evil' | 'x_post'
  at?: Date
  task?: string
  scope?: string | null
  userId?: string | null
  retry?: boolean
  blocked?: boolean
  input?: number
  output?: number
  cached?: number
  quantity?: number
  cost: number
  holdId?: string
}
async function seedUsage(org: Org, u: UseSeed): Promise<string> {
  await ensurePrice()
  const item = u.item ?? 'wt-text'
  const third = item === 'x_post'
  const tokenItem = item === 'wt-text' || item === 'wt-evil'
  const price = priceOf(u.cost)
  const cur = org.currency!
  const fx = cur === 'USD' ? null : FX[cur]!
  const r = await one(
    `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, occurred_at, charge_kind, task_key, budget_scope, hold_id, user_id,
       price_list_id, price_item_id, input_tokens, output_tokens, cached_tokens, quantity, is_retry, is_blocked,
       cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros)
     VALUES ($1, $2, $3, $4::timestamptz, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 3000, $19, $20, $21::numeric, $22)
     RETURNING id`,
    [
      org.tenantId,
      cur,
      `uc:${tag()}${tag()}`,
      (u.at ?? new Date()).toISOString(),
      third ? 'THIRD_PARTY' : 'MODEL',
      u.task ?? 'inquiry.summarize',
      u.scope ?? null,
      u.holdId ?? null,
      u.userId ?? null,
      PRICE.v1,
      PRICE.items[item],
      tokenItem ? (u.input ?? 1000) : 0,
      tokenItem ? (u.output ?? 0) : 0,
      tokenItem ? (u.cached ?? 0) : 0,
      tokenItem ? (u.quantity ?? 0) : (u.quantity ?? 1),
      u.retry ?? false,
      u.blocked ?? false,
      u.cost,
      price,
      fx?.id ?? null,
      fx?.rate ?? null,
      amountOf(price, cur),
    ],
  )
  return r!.id as string
}

async function seedInvoice(
  org: Org,
  o: {
    docType?: 'INVOICE' | 'RECEIPT'
    daysAgo: number
    total: number
    tax?: number
    topupId?: string
    file?: string
    voided?: boolean
    period?: [string, string]
  },
): Promise<{ id: string; number: string }> {
  const number = `${o.docType === 'RECEIPT' ? 'RC' : 'IV'}-${tag()}${tag()}`
  const r = await one(
    `INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at,
       period_start, period_end, topup_id, file_storage_key, voided_at)
     VALUES ($1, $2, 'BUILTIN', $3, $4, $5, $6, $7, now() - make_interval(days => $8::int), $9::date, $10::date, $11, $12,
       CASE WHEN $13::boolean THEN now() ELSE NULL END) RETURNING id`,
    [
      org.tenantId,
      o.docType ?? 'INVOICE',
      `ext-${tag()}${tag()}`,
      number,
      org.currency ?? 'USD',
      o.total,
      o.tax ?? 0,
      o.daysAgo,
      o.period?.[0] ?? null,
      o.period?.[1] ?? null,
      o.topupId ?? null,
      o.file ?? null,
      o.voided ?? false,
    ],
  )
  return { id: r!.id as string, number }
}

const walletRow = (org: Org) => one(`SELECT * FROM wallet WHERE tenant_id = $1`, [org.tenantId])
const countOf = async (sql: string, params: unknown[]) => Number((await one(sql, params))!.n)
const topupCount = (org: Org) => countOf(`SELECT count(*) AS n FROM topup WHERE tenant_id = $1`, [org.tenantId])
const refundCount = (org: Org) => countOf(`SELECT count(*) AS n FROM refund_request WHERE tenant_id = $1`, [org.tenantId])
const budgetCount = (org: Org) => countOf(`SELECT count(*) AS n FROM budget WHERE tenant_id = $1`, [org.tenantId])
const pendingManual = (org: Org) => countOf(`SELECT count(*) AS n FROM topup WHERE tenant_id = $1 AND method = 'MANUAL' AND status = 'PENDING'`, [org.tenantId])

// ---------- CSV
function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      out.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    out.push(row)
  }
  return out.filter((r) => !(r.length === 1 && r[0] === ''))
}
const csvText = (r: unknown): string => {
  if (typeof r === 'string') return r
  const o = r as Any
  return (o?.csv ?? o?.content ?? o?.body) as string
}
const CSV_HEADER =
  'occurred_at,kind,task,scope,code,provider,model,input_tokens,output_tokens,cached_tokens,quantity,retry,blocked,price_usd,fx_rate,amount,currency'
const TRUE_CELLS = ['true', '1', 'yes', 'TRUE', 'Y', 'y']
const FALSE_CELLS = ['false', '0', 'no', 'FALSE', 'N', 'n']

/** 收集对象里所有的数值（含数字字符串） */
function numbersIn(v: unknown, acc: number[] = []): number[] {
  if (typeof v === 'number') acc.push(v)
  else if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) acc.push(Number(v))
  else if (v && typeof v === 'object') for (const x of Object.values(v)) numbersIn(x, acc)
  return acc
}

beforeAll(async () => {
  t = await createTestDb()
  await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '运营小周')`, [STAFF, `staff-${tag()}@platform.example`])
    await q(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
  })
  await seedFx()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 15a. 价目表：还没有任何已发布的版本（必须最先跑）

describe('15 getPriceList：没有已发布的版本', () => {
  it('只有草稿时返回 null（草稿对商户不可见）', async () => {
    await asPlat((q) => q(`INSERT INTO price_list (version, markup_bps, effective_from, change_note) VALUES (3, 3000, '2025-06-01T00:00:00Z', '草稿-不可见')`))
    const org = await seedOrg()
    expect(await getPriceList(t.db, sess(org.owner))).toBeNull()
  })
})

// ---------------------------------------------------------------- 0. 权限

describe('0 权限矩阵', () => {
  let org: Org
  let other: Org
  const m: Record<string, Member> = {}
  let suspended: Member
  let lone: string
  let creditedTopup: string

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    other = await orgWithWallet('USD')
    for (const r of ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) m[r] = await addMember(org, r)
    m.OWNER = org.owner
    suspended = await addMember(org, 'FINANCE', { suspended: true })
    lone = await addLoneUser()
    creditedTopup = await seedTopup(org, 100_00)
    await seedUsage(org, { cost: 1_000_000 })
    await seedInvoice(org, { daysAgo: 1, total: 1000 })
  })

  const readers: [string, (s: Session) => Promise<unknown>][] = [
    ['getWallet', (s) => getWallet(t.db, s)],
    ['listLedger', (s) => listLedger(t.db, s, {})],
    ['usageSummary', (s) => usageSummary(t.db, s, {})],
    ['listUsage', (s) => listUsage(t.db, s, {})],
    ['exportUsageCsv', (s) => exportUsageCsv(t.db, s, {})],
    ['listTopups', (s) => listTopups(t.db, s, {})],
    ['listRefunds', (s) => listRefunds(t.db, s)],
    ['refundable', (s) => refundable(t.db, s)],
    ['getBudgets', (s) => getBudgets(t.db, s)],
    ['getPriceList', (s) => getPriceList(t.db, s)],
    ['listInvoices', (s) => listInvoices(t.db, s)],
  ]
  const writers: [string, (s: Session) => Promise<unknown>][] = [
    ['openWallet', (s) => openWallet(t.db, s, 'USD')],
    ['updateWalletSettings', (s) => updateWalletSettings(t.db, s, { lowBalanceThreshold: '5' })],
    ['declareTransfer', (s) => declareTransfer(t.db, s, { amount: '20' })],
    ['setBudget', (s) => setBudget(t.db, s, { scope: 'TOTAL', period: 'MONTHLY', limit: '50' })],
    ['requestRefund', (s) => requestRefund(t.db, s, { amount: '1' })],
  ]

  async function snapshot() {
    return {
      topups: await topupCount(org),
      refunds: await refundCount(org),
      budgets: await budgetCount(org),
      low: Number((await walletRow(org))!.low_balance_threshold_micros),
      wallets: await countOf(`SELECT count(*) AS n FROM wallet WHERE tenant_id = $1`, [org.tenantId]),
    }
  }

  it('所有者、管理员、财务能读全部钱包页面', async () => {
    for (const r of ['OWNER', 'ADMIN', 'FINANCE']) {
      for (const [name, fn] of readers) {
        const err = await caught(fn(sess(m[r]!)))
        expect(err, `${r} 读 ${name}`).toBeNull()
      }
    }
  })

  it('编辑、业务、只读：每个读都是 forbidden', async () => {
    for (const r of ['EDITOR', 'SALES', 'VIEWER']) {
      for (const [name, fn] of readers) {
        const err = await caught(fn(sess(m[r]!)))
        expect(err, `${r} 读 ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${r} 读 ${name}`).toBe('forbidden')
      }
    }
  })

  it('walletCapabilities 按角色给出；编辑、业务、只读返回三个 false，不抛错', async () => {
    expect(await walletCapabilities(t.db, sess(m.OWNER!))).toMatchObject({ canRead: true, canManage: true, canRefund: true })
    expect(await walletCapabilities(t.db, sess(m.ADMIN!))).toMatchObject({ canRead: true, canManage: false, canRefund: false })
    expect(await walletCapabilities(t.db, sess(m.FINANCE!))).toMatchObject({ canRead: true, canManage: true, canRefund: true })
    for (const r of ['EDITOR', 'SALES', 'VIEWER']) {
      expect(await walletCapabilities(t.db, sess(m[r]!)), r).toMatchObject({ canRead: false, canManage: false, canRefund: false })
    }
  })

  it('管理员、编辑、业务、只读：每个写都是 forbidden，库里不变、不写审计', async () => {
    const before = await snapshot()
    for (const r of ['ADMIN', 'EDITOR', 'SALES', 'VIEWER']) {
      for (const [name, fn] of writers) {
        const err = await caught(fn(sess(m[r]!)))
        expect(err, `${r} ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${r} ${name}`).toBe('forbidden')
      }
    }
    expect(await snapshot()).toEqual(before)
    for (const a of ['wallet.open', 'wallet.settings', 'topup.declare', 'refund.request', 'budget.set']) {
      expect(await auditsIn(org.tenantId, a), a).toHaveLength(0)
    }
  })

  it('非成员、已停用成员、拿别家租户号冒充：读写全部 forbidden，库里不变', async () => {
    const before = await snapshot()
    const bad = [{ tenantId: org.tenantId, userId: lone }, sess(suspended), { tenantId: org.tenantId, userId: other.ownerId }]
    for (const s of bad) {
      for (const [name, fn] of [...readers, ...writers]) {
        const err = await caught(fn(s))
        expect(err, `${s.userId} ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${s.userId} ${name}`).toBe('forbidden')
      }
      const caps = await caught(walletCapabilities(t.db, s))
      if (caps) expect((caps as AppError).code).toBe('forbidden')
      else expect(await walletCapabilities(t.db, s)).toMatchObject({ canRead: false, canManage: false, canRefund: false })
    }
    expect(await snapshot()).toEqual(before)
  })

  it('财务能写：申报转账、设预算、改设置、申请退款', async () => {
    const s = sess(m.FINANCE!)
    const tid = idOf(await declareTransfer(t.db, s, { amount: '20' }))
    expect((await one(`SELECT created_by FROM topup WHERE id = $1`, [tid]))!.created_by).toBe(m.FINANCE!.userId)
    await setBudget(t.db, s, { scope: 'SOCIAL', period: 'MONTHLY', limit: '5' })
    expect((await one(`SELECT updated_by FROM budget WHERE tenant_id = $1 AND scope = 'SOCIAL'`, [org.tenantId]))!.updated_by).toBe(m.FINANCE!.userId)
    await updateWalletSettings(t.db, s, { lowBalanceThreshold: '7' })
    expect(Number((await walletRow(org))!.low_balance_threshold_micros)).toBe(7 * M)
    const rid = idOf(await requestRefund(t.db, s, { amount: '1', topupId: creditedTopup }))
    const rr = await one(`SELECT requested_by, status FROM refund_request WHERE id = $1`, [rid])
    expect(rr).toMatchObject({ requested_by: m.FINANCE!.userId, status: 'REQUESTED' })
  })

  it('财务能开钱包；管理员不能（新租户）', async () => {
    const fresh = await seedOrg()
    const adm = await addMember(fresh, 'ADMIN')
    const fin = await addMember(fresh, 'FINANCE')
    await expectAppError(openWallet(t.db, sess(adm), 'USD'), 'forbidden')
    expect(await walletRow(fresh)).toBeUndefined()
    const id = idOf(await openWallet(t.db, sess(fin), 'SGD'))
    const w = await walletRow(fresh)
    expect(w).toMatchObject({ id, currency: 'SGD', created_by: fin.userId })
  })
})

// ---------------------------------------------------------------- 1 / 2. 开钱包与钱包概览

describe('1/2 openWallet、getWallet', () => {
  let org: Org

  beforeAll(async () => {
    org = await seedOrg()
  })

  it('没开钱包时 getWallet 返回 null', async () => {
    expect(await getWallet(t.db, sess(org.owner))).toBeNull()
  })

  it('币种不在五种之内：invalid_input，什么都不写', async () => {
    for (const c of ['EUR', 'usd', '', 'US', 'USDT']) {
      await expectAppError(openWallet(t.db, sess(org.owner), c as Any), 'invalid_input')
    }
    await expectAppError(openWallet(t.db, sess(org.owner), null as Any), 'invalid_input')
    await expectAppError(openWallet(t.db, sess(org.owner), 123 as Any), 'invalid_input')
    expect(await walletRow(org)).toBeUndefined()
    expect(await auditsIn(org.tenantId, 'wallet.open')).toHaveLength(0)
  })

  it('开 VND 钱包：返回 id，created_by 本人，附言码由库生成，余额闸一并开好，审计 wallet.open', async () => {
    const id = idOf(await openWallet(t.db, sess(org.owner), 'VND'))
    expect(id).toMatch(UUID_RE)
    const w = await walletRow(org)
    expect(w).toMatchObject({ id, currency: 'VND', created_by: org.ownerId })
    expect(w!.remittance_code).toMatch(/^[A-Z0-9]{6,16}$/)
    const g = await one(`SELECT * FROM balance_gate WHERE tenant_id = $1`, [org.tenantId])
    expect(g).toMatchObject({ currency: 'VND' })
    const au = await auditsIn(org.tenantId, 'wallet.open')
    expect(au).toHaveLength(1)
    expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
    org.walletId = id
    org.currency = 'VND'
  })

  it('已开过：conflict（币种不可改），重放只生效一次、审计只一条', async () => {
    await expectAppError(openWallet(t.db, sess(org.owner), 'USD'), 'conflict')
    await expectAppError(openWallet(t.db, sess(org.owner), 'VND'), 'conflict')
    const all = await rows(`SELECT currency FROM wallet WHERE tenant_id = $1`, [org.tenantId])
    expect(all).toEqual([{ currency: 'VND' }])
    expect(await auditsIn(org.tenantId, 'wallet.open')).toHaveLength(1)
  })

  it('刚开的钱包：形状完整，金额是 number，全为 0，daysLeft 为 null', async () => {
    const w: Any = await getWallet(t.db, sess(org.owner))
    const row = await walletRow(org)
    expect(w).toMatchObject({
      id: org.walletId,
      currency: 'VND',
      remittanceCode: row!.remittance_code,
      balanceMicros: 0,
      heldMicros: 0,
      availableMicros: 0,
      lowBalanceThresholdMicros: 0,
      estimateConfirmThresholdMicros: null,
      lowBalance: false,
      autoTopup: { enabled: false, thresholdMicros: null, amountMinor: null, monthlyCapMinor: null },
      monthUsedMicros: 0,
      daysLeft: null,
    })
    expect(ms(w.createdAt)).toBe(ms(row!.created_at))
    expectNoHidden(w)
  })

  describe('有余额、冻结、消耗、自动充值', () => {
    let o: Org
    const REF_HEX = 'a1b2c3d4e5f60718293a4b5c'
    beforeAll(async () => {
      o = await orgWithWallet('USD')
      await seedTopup(o, 100_00)
      await seedUsage(o, { cost: 1_000_000 }) // 1.3
      await seedUsage(o, { cost: 1_000_000 }) // 1.3
      await seedUsage(o, { item: 'x_post', cost: 307_692 }) // 0.4
      await seedHold(o, 2 * M)
    })

    it('余额 97、冻结 2、可用 95；本月已用 3；daysLeft = floor(95 ÷ (3 ÷ 30)) = 950', async () => {
      const w: Any = await getWallet(t.db, sess(o.owner))
      expect(w.balanceMicros).toBe(97 * M)
      expect(w.heldMicros).toBe(2 * M)
      expect(w.availableMicros).toBe(95 * M)
      expect(w.monthUsedMicros).toBe(3 * M)
      expect(w.daysLeft).toBe(950)
      expect(typeof w.balanceMicros).toBe('number')
      expect(w.lowBalance).toBe(false)
    })

    it('lowBalance：阈值 > 0 且可用余额 < 阈值；等于阈值不算', async () => {
      await asPlat((q) => q(`UPDATE wallet SET low_balance_threshold_micros = $2 WHERE tenant_id = $1`, [o.tenantId, 96 * M]))
      let w: Any = await getWallet(t.db, sess(o.owner))
      expect(w.lowBalanceThresholdMicros).toBe(96 * M)
      expect(w.lowBalance).toBe(true)
      await asPlat((q) => q(`UPDATE wallet SET low_balance_threshold_micros = $2 WHERE tenant_id = $1`, [o.tenantId, 95 * M]))
      w = await getWallet(t.db, sess(o.owner))
      expect(w.lowBalance).toBe(false)
      await asPlat((q) => q(`UPDATE wallet SET low_balance_threshold_micros = 0 WHERE tenant_id = $1`, [o.tenantId]))
      w = await getWallet(t.db, sess(o.owner))
      expect(w.lowBalance).toBe(false)
    })

    it('autoTopup 照实给出，扣款授权编号（密文）不返回', async () => {
      await asPlat((q) =>
        q(
          `UPDATE wallet SET auto_topup_enabled = true, auto_topup_threshold_micros = $2, auto_topup_amount_minor = 2000,
                  auto_topup_monthly_cap_minor = 10000, auto_topup_payment_ref_enc = decode($3, 'hex'),
                  estimate_confirm_threshold_micros = $4
            WHERE tenant_id = $1`,
          [o.tenantId, 5 * M, REF_HEX, 3 * M],
        ),
      )
      const w: Any = await getWallet(t.db, sess(o.owner))
      expect(w.autoTopup).toEqual({ enabled: true, thresholdMicros: 5 * M, amountMinor: 2000, monthlyCapMinor: 10000 })
      expect(w.estimateConfirmThresholdMicros).toBe(3 * M)
      expectNoHidden(w, [REF_HEX, Buffer.from(REF_HEX, 'hex').toString('base64')])
    })
  })
})

// ---------------------------------------------------------------- 3. 钱包设置

describe('3 updateWalletSettings', () => {
  let org: Org
  beforeAll(async () => {
    org = await orgWithWallet('USD')
  })

  it('没开钱包：precondition_failed', async () => {
    const fresh = await seedOrg()
    await expectAppError(updateWalletSettings(t.db, sess(fresh.owner), { lowBalanceThreshold: '5' }), 'precondition_failed')
  })

  it('非法输入：invalid_input，库里不变、不写审计', async () => {
    const bad: Any[] = [
      {},
      { lowBalanceThreshold: null },
      { lowBalanceThreshold: '-1' },
      { lowBalanceThreshold: 'abc' },
      { lowBalanceThreshold: '' },
      { lowBalanceThreshold: '10000000.01' },
      { lowBalanceThreshold: '1.1234567' },
      { lowBalanceThreshold: 5 },
      { estimateConfirmThreshold: '-5' },
      { estimateConfirmThreshold: '10000001' },
      { estimateConfirmThreshold: 'x' },
    ]
    for (const b of bad) await expectAppError(updateWalletSettings(t.db, sess(org.owner), b), 'invalid_input')
    const w = await walletRow(org)
    expect(Number(w!.low_balance_threshold_micros)).toBe(0)
    expect(w!.estimate_confirm_threshold_micros).toBeNull()
    expect(await auditsIn(org.tenantId, 'wallet.settings')).toHaveLength(0)
  })

  it('只改低余额阈值：写 micros，另一项不动；审计 metadata.fields 只含这一项', async () => {
    await updateWalletSettings(t.db, sess(org.owner), { lowBalanceThreshold: '12.5' })
    const w = await walletRow(org)
    expect(Number(w!.low_balance_threshold_micros)).toBe(12_500_000)
    expect(w!.estimate_confirm_threshold_micros).toBeNull()
    const au = await auditsIn(org.tenantId, 'wallet.settings')
    expect(au).toHaveLength(1)
    expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
    const f = meta(au[0]!).fields
    expect(Array.isArray(f)).toBe(true)
    expect(f).toHaveLength(1)
    expect(String(f[0])).toMatch(/low/i)
  })

  it('预估确认阈值：上限 10,000,000 可以，null 回到平台默认', async () => {
    await updateWalletSettings(t.db, sess(org.owner), { estimateConfirmThreshold: '10000000' })
    expect(Number((await walletRow(org))!.estimate_confirm_threshold_micros)).toBe(10_000_000 * M)
    expect(Number((await walletRow(org))!.low_balance_threshold_micros)).toBe(12_500_000)
    let au = await auditsIn(org.tenantId, 'wallet.settings')
    expect(au).toHaveLength(2)
    expect(String(meta(au[1]!).fields[0])).toMatch(/estimate/i)
    await updateWalletSettings(t.db, sess(org.owner), { estimateConfirmThreshold: null })
    expect((await walletRow(org))!.estimate_confirm_threshold_micros).toBeNull()
    au = await auditsIn(org.tenantId, 'wallet.settings')
    expect(au).toHaveLength(3)
  })

  it('两项一起改；"0" 表示不提醒；getWallet 反映新值', async () => {
    await updateWalletSettings(t.db, sess(org.owner), { lowBalanceThreshold: '0', estimateConfirmThreshold: '3.25' })
    const w = await walletRow(org)
    expect(Number(w!.low_balance_threshold_micros)).toBe(0)
    expect(Number(w!.estimate_confirm_threshold_micros)).toBe(3_250_000)
    const au = await auditsIn(org.tenantId, 'wallet.settings')
    expect(meta(au[au.length - 1]!).fields).toHaveLength(2)
    const g: Any = await getWallet(t.db, sess(org.owner))
    expect(g.lowBalanceThresholdMicros).toBe(0)
    expect(g.estimateConfirmThresholdMicros).toBe(3_250_000)
  })
})

// ---------------------------------------------------------------- 4. 流水

describe('4 listLedger', () => {
  let org: Org
  let pager: Org

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    await seedTopup(org, 100_00) // 1: +100
    await seedComp(org, 5 * M, 'goodwill-R') // 2: +5
    await seedUsage(org, { cost: 1_000_000, task: 'inquiry.summarize' }) // 3: −1.3
    const h = await seedHold(org, 3 * M, { task: 'site.build' })
    await seedUsage(org, { cost: 2_000_000, task: 'site.build.page', holdId: h })
    await settleHold(h) // 4: −2.6，taskKey 取冻结的 site.build
    await seedAdjustment(org, 1 * M, 'fix-R') // 5: +1
    await seedRefund(org, 10 * M, { approve: { payoutMinor: 990, feeMinor: 10 } }) // 6: −10

    pager = await orgWithWallet('USD')
    await seedTopup(pager, 100_00)
    for (let i = 0; i < 24; i++) await seedUsage(pager, { cost: 10_000, task: 'social.post' })
  })

  it('按 seq 倒序，金额有符号，带记账后余额；taskKey、topupMethod、reason 按规格取值', async () => {
    const r: Any = await listLedger(t.db, sess(org.owner), {})
    expect(r.total).toBe(6)
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(20)
    expect(r.items.map((i: Any) => i.seq)).toEqual([6, 5, 4, 3, 2, 1])
    expect(r.items.map((i: Any) => i.kind)).toEqual(['REFUND', 'ADJUSTMENT', 'USAGE', 'USAGE', 'COMPENSATION', 'TOPUP'])
    expect(r.items.map((i: Any) => i.amountMicros)).toEqual([-10 * M, 1 * M, -2_600_000, -1_300_000, 5 * M, 100 * M])
    expect(r.items.map((i: Any) => i.balanceAfterMicros)).toEqual([92_100_000, 102_100_000, 101_100_000, 103_700_000, 105 * M, 100 * M])
    expect(r.items.map((i: Any) => i.taskKey ?? null)).toEqual([null, null, 'site.build', 'inquiry.summarize', null, null])
    expect(r.items.map((i: Any) => i.topupMethod ?? null)).toEqual([null, null, null, null, null, 'MANUAL'])
    expect(r.items.map((i: Any) => i.reason ?? null)).toEqual([null, 'fix-R', null, null, 'goodwill-R', null])
    for (const i of r.items) {
      expect(i.id).toMatch(UUID_RE)
      expect(Number.isNaN(ms(i.createdAt))).toBe(false)
      expect(typeof i.amountMicros).toBe('number')
    }
    expectNoHidden(r)
  })

  it('按类型筛选；类型不在五种之内 invalid_input', async () => {
    const u: Any = await listLedger(t.db, sess(org.owner), { kind: 'USAGE' })
    expect(u.total).toBe(2)
    expect(u.items.map((i: Any) => i.seq)).toEqual([4, 3])
    const tp: Any = await listLedger(t.db, sess(org.owner), { kind: 'TOPUP' })
    expect(tp.items.map((i: Any) => i.kind)).toEqual(['TOPUP'])
    for (const k of ['FOO', 'usage', 'HOLD']) await expectAppError(listLedger(t.db, sess(org.owner), { kind: k as Any }), 'invalid_input')
  })

  it('分页：默认 20；第 2 页接着往下；最大 100', async () => {
    const p1: Any = await listLedger(t.db, sess(pager.owner), {})
    expect(p1.total).toBe(25)
    expect(p1.items).toHaveLength(20)
    expect(p1.items[0].seq).toBe(25)
    const p2: Any = await listLedger(t.db, sess(pager.owner), { page: 2 })
    expect(p2.page).toBe(2)
    expect(p2.items.map((i: Any) => i.seq)).toEqual([5, 4, 3, 2, 1])
    const big: Any = await listLedger(t.db, sess(pager.owner), { pageSize: 100 })
    expect(big.items).toHaveLength(25)
    const over = await caught(listLedger(t.db, sess(pager.owner), { pageSize: 101 }))
    if (over) expect((over as AppError).code).toBe('invalid_input')
    else expect(((await listLedger(t.db, sess(pager.owner), { pageSize: 101 })) as Any).pageSize).toBeLessThanOrEqual(100)
    for (const bad of [{ pageSize: 0 }, { page: 0 }, { page: -1 }]) {
      const e = await caught(listLedger(t.db, sess(pager.owner), bad))
      if (e) expect((e as AppError).code).toBe('invalid_input')
    }
  })

  it('没开钱包：空列表', async () => {
    const fresh = await seedOrg()
    const r: Any = await listLedger(t.db, sess(fresh.owner), {})
    expect(r.items).toEqual([])
    expect(r.total).toBe(0)
  })
})

// ---------------------------------------------------------------- 5 / 6 / 7. 用量

describe('5/6/7 usageSummary、listUsage、exportUsageCsv', () => {
  let org: Org
  let named: Member
  const at: Record<string, Date> = {}
  const id: Record<string, string> = {}

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    named = await addMember(org, 'FINANCE', { name: '财务小李' })
    await seedTopup(org, 100_00)
    at.u1 = startOfMonth()
    at.u2 = inMonth(0.2)
    at.u3 = inMonth(0.4)
    at.u4 = inMonth(0.6)
    at.u5 = inMonth(0.8)
    at.p1 = new Date(startOfMonth().getTime() - 1)
    id.u1 = await seedUsage(org, {
      at: at.u1,
      task: 'inquiry.summarize',
      scope: 'INQUIRY',
      userId: named.userId,
      input: 1000,
      output: 500,
      cached: 200,
      cost: 1_000_000,
    })
    id.u2 = await seedUsage(org, { at: at.u2, task: 'inquiry.summarize', scope: 'INQUIRY', retry: true, cost: 2_000_000 })
    id.u3 = await seedUsage(org, { item: 'wt-image', at: at.u3, task: 'social.image', scope: 'SOCIAL', blocked: true, quantity: 2, cost: 1_000_000 })
    id.u4 = await seedUsage(org, { item: 'x_post', at: at.u4, task: 'social.post', scope: 'SOCIAL', quantity: 1, cost: 10_000 })
    id.u5 = await seedUsage(org, { at: at.u5, task: 'site.build', cost: 4_000_000 })
    id.p1 = await seedUsage(org, { at: at.p1, task: 'inquiry.summarize', scope: 'INQUIRY', cost: 5_000_000 })
  })

  it('usageSummary 默认当前 UTC 月：总额、模型 / 第三方、重试、被拦下、按预算项、按功能', async () => {
    const s: Any = await usageSummary(t.db, sess(org.owner), {})
    expect(s.month).toBe(thisMonth())
    expect(s.totalMicros).toBe(10_413_000)
    expect(s.model).toBe(10_400_000)
    expect(s.thirdParty).toBe(13_000)
    expect(s.retryMicros).toBe(2_600_000)
    expect(s.blockedMicros).toBe(1_300_000)
    expect(s.byScope).toEqual([
      { scope: null, micros: 5_200_000 },
      { scope: 'INQUIRY', micros: 3_900_000 },
      { scope: 'SOCIAL', micros: 1_313_000 },
    ])
    expect(s.byTask).toEqual([
      { taskKey: 'site.build', micros: 5_200_000, count: 1 },
      { taskKey: 'inquiry.summarize', micros: 3_900_000, count: 2 },
      { taskKey: 'social.image', micros: 1_300_000, count: 1 },
      { taskKey: 'social.post', micros: 13_000, count: 1 },
    ])
  })

  it('UTC 月界：上月最后 1 毫秒的那笔只算上月，本月 1 日 0 点那笔算本月', async () => {
    const p: Any = await usageSummary(t.db, sess(org.owner), { month: prevMonth() })
    expect(p.month).toBe(prevMonth())
    expect(p.totalMicros).toBe(6_500_000)
    expect(p.byTask).toEqual([{ taskKey: 'inquiry.summarize', micros: 6_500_000, count: 1 }])
    expect(p.thirdParty).toBe(0)
    const c: Any = await usageSummary(t.db, sess(org.owner), { month: thisMonth() })
    expect(c.totalMicros).toBe(10_413_000)
  })

  it('month 格式不对：invalid_input（三个函数都是）', async () => {
    for (const bad of ['2026-13', '2026-1', '202612', 'abc', '2026-00', '2026-12-01']) {
      await expectAppError(usageSummary(t.db, sess(org.owner), { month: bad }), 'invalid_input')
      await expectAppError(listUsage(t.db, sess(org.owner), { month: bad }), 'invalid_input')
      await expectAppError(exportUsageCsv(t.db, sess(org.owner), { month: bad }), 'invalid_input')
    }
  })

  it('byTask 最多 20 项，按金额倒序', async () => {
    const o = await orgWithWallet('USD')
    await seedTopup(o, 100_00)
    for (let i = 0; i < 22; i++) await seedUsage(o, { at: inMonth(0.5), task: `task_${String.fromCharCode(97 + i)}`, cost: (i + 1) * 10_000 })
    const s: Any = await usageSummary(t.db, sess(o.owner), {})
    expect(s.byTask).toHaveLength(20)
    expect(s.byTask[0]).toEqual({ taskKey: 'task_v', micros: priceOf(220_000), count: 1 })
    expect(s.byTask[19]).toEqual({ taskKey: 'task_c', micros: priceOf(30_000), count: 1 })
    expect(s.byTask.map((x: Any) => x.taskKey)).not.toContain('task_a')
  })

  it('listUsage：按 occurred_at 倒序，条目字段齐全', async () => {
    const r: Any = await listUsage(t.db, sess(org.owner), {})
    expect(r.total).toBe(5)
    expect(r.pageSize).toBe(50)
    expect(r.items.map((i: Any) => i.id)).toEqual([id.u5, id.u4, id.u3, id.u2, id.u1])
    const u1 = r.items[4]
    expect(u1).toMatchObject({
      id: id.u1,
      kind: 'MODEL',
      taskKey: 'inquiry.summarize',
      scope: 'INQUIRY',
      code: 'wt-text',
      provider: 'alibaba-intl',
      model: 'qwen-wt',
      feeType: null,
      unit: 'TOKEN',
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 200,
      quantity: 0,
      isRetry: false,
      isBlocked: false,
      costMicros: 1_000_000,
      markupBps: 3000,
      priceMicros: 1_300_000,
      fxRate: null,
      amountMicros: 1_300_000,
      user: { id: named.userId, name: '财务小李' },
    })
    expect(ms(u1.occurredAt)).toBe(at.u1!.getTime())
    const u4 = r.items[1]
    expect(u4).toMatchObject({ kind: 'THIRD_PARTY', feeType: 'X_POST', unit: 'COUNT', provider: null, model: null, quantity: 1, amountMicros: 13_000 })
    expect(r.items[3]).toMatchObject({ id: id.u2, isRetry: true, user: null })
    expect(r.items[2]).toMatchObject({ id: id.u3, isBlocked: true, unit: 'IMAGE', quantity: 2 })
    expect(r.items[0]).toMatchObject({ id: id.u5, scope: null })
  })

  it('listUsage 筛选：类别、预算项（含 none）、月份；非法值 invalid_input', async () => {
    const ids = async (f: Any) => ((await listUsage(t.db, sess(org.owner), f)) as Any).items.map((i: Any) => i.id)
    expect(await ids({ kind: 'THIRD_PARTY' })).toEqual([id.u4])
    expect(await ids({ kind: 'MODEL' })).toEqual([id.u5, id.u3, id.u2, id.u1])
    expect(await ids({ scope: 'none' })).toEqual([id.u5])
    expect(await ids({ scope: 'INQUIRY' })).toEqual([id.u2, id.u1])
    expect(await ids({ month: prevMonth() })).toEqual([id.p1])
    for (const k of ['model', 'X', 'USAGE']) await expectAppError(listUsage(t.db, sess(org.owner), { kind: k as Any }), 'invalid_input')
    for (const sc of ['TOTAL', 'FOO', 'social']) await expectAppError(listUsage(t.db, sess(org.owner), { scope: sc as Any }), 'invalid_input')
  })

  it('listUsage 分页：pageSize 2 第 3 页只剩 1 条；最大 200', async () => {
    const p1: Any = await listUsage(t.db, sess(org.owner), { pageSize: 2 })
    expect(p1.items.map((i: Any) => i.id)).toEqual([id.u5, id.u4])
    expect(p1.total).toBe(5)
    const p3: Any = await listUsage(t.db, sess(org.owner), { pageSize: 2, page: 3 })
    expect(p3.items.map((i: Any) => i.id)).toEqual([id.u1])
    expect(((await listUsage(t.db, sess(org.owner), { pageSize: 200 })) as Any).items).toHaveLength(5)
    const over = await caught(listUsage(t.db, sess(org.owner), { pageSize: 201 }))
    if (over) expect((over as AppError).code).toBe('invalid_input')
    else expect(((await listUsage(t.db, sess(org.owner), { pageSize: 201 })) as Any).pageSize).toBeLessThanOrEqual(200)
  })

  it('非美元钱包：fxRate 以字符串给出，金额是折算后的', async () => {
    const o = await orgWithWallet('MYR')
    await seedTopup(o, 1000_00)
    await seedUsage(o, { at: inMonth(0.5), cost: 1_000_000 })
    const r: Any = await listUsage(t.db, sess(o.owner), {})
    expect(r.items).toHaveLength(1)
    expect(typeof r.items[0].fxRate).toBe('string')
    expect(Number(r.items[0].fxRate)).toBe(4.5)
    expect(r.items[0].priceMicros).toBe(1_300_000)
    expect(r.items[0].amountMicros).toBe(5_850_000)
    const csv = parseCsv(csvText(await exportUsageCsv(t.db, sess(o.owner), {})))
    const h = csv[0]!
    expect(csv).toHaveLength(2)
    expect(Number(csv[1]![h.indexOf('fx_rate')])).toBe(4.5)
    expect(Number(csv[1]![h.indexOf('amount')])).toBe(5.85)
    expect(Number(csv[1]![h.indexOf('price_usd')])).toBe(1.3)
    expect(csv[1]![h.indexOf('currency')]).toBe('MYR')
  })

  it('exportUsageCsv：表头固定，每行一条本月消耗，金额是十进制字符串', async () => {
    const text = csvText(await exportUsageCsv(t.db, sess(org.owner), {}))
    expect(typeof text).toBe('string')
    expect(text.split(/\r?\n/)[0]).toBe(CSV_HEADER)
    const csv = parseCsv(text)
    const h = csv[0]!
    expect(csv).toHaveLength(6)
    const col = (r: string[], name: string) => r[h.indexOf(name)]!
    const u1 = csv.find((r) => col(r, 'task') === 'inquiry.summarize' && col(r, 'retry') !== '' && FALSE_CELLS.includes(col(r, 'retry')))!
    expect(u1).toBeDefined()
    expect(Date.parse(col(u1, 'occurred_at'))).toBe(at.u1!.getTime())
    expect(col(u1, 'kind')).toBe('MODEL')
    expect(col(u1, 'scope')).toBe('INQUIRY')
    expect(col(u1, 'code')).toBe('wt-text')
    expect(col(u1, 'provider')).toBe('alibaba-intl')
    expect(col(u1, 'model')).toBe('qwen-wt')
    expect([col(u1, 'input_tokens'), col(u1, 'output_tokens'), col(u1, 'cached_tokens'), col(u1, 'quantity')].map(Number)).toEqual([1000, 500, 200, 0])
    expect(FALSE_CELLS).toContain(col(u1, 'blocked'))
    expect(col(u1, 'price_usd')).toMatch(/^\d+(\.\d+)?$/)
    expect(Number(col(u1, 'price_usd'))).toBe(1.3)
    expect(col(u1, 'fx_rate')).toBe('')
    expect(col(u1, 'amount')).toMatch(/^\d+(\.\d+)?$/)
    expect(Number(col(u1, 'amount'))).toBe(1.3)
    expect(col(u1, 'currency')).toBe('USD')
    const u2 = csv.find((r) => TRUE_CELLS.includes(col(r, 'retry')))!
    expect(Number(col(u2, 'amount'))).toBe(2.6)
    const u4 = csv.find((r) => col(r, 'kind') === 'THIRD_PARTY')!
    expect(col(u4, 'code')).toBe('x_post')
    expect(Number(col(u4, 'amount'))).toBe(0.013)
    const u5 = csv.find((r) => col(r, 'task') === 'site.build')!
    expect(col(u5, 'scope')).toBe('')
    expect(TRUE_CELLS).toContain(col(csv.find((r) => col(r, 'task') === 'social.image')!, 'blocked'))
  })

  it('exportUsageCsv：上个月只有那一笔', async () => {
    const csv = parseCsv(csvText(await exportUsageCsv(t.db, sess(org.owner), { month: prevMonth() })))
    expect(csv).toHaveLength(2)
    expect(Number(csv[1]![csv[0]!.indexOf('amount')])).toBe(6.5)
  })

  it('exportUsageCsv：= + - @ 开头的单元格前加单引号；含逗号、引号的加引号转义', async () => {
    const o = await orgWithWallet('USD')
    await seedTopup(o, 100_00)
    await seedUsage(o, { item: 'wt-evil', at: inMonth(0.5), task: 'site.build', cost: 1_000_000 })
    const text = csvText(await exportUsageCsv(t.db, sess(o.owner), {}))
    expect(text).toContain(`"'@prov,x"`)
    expect(text).toContain(`"'=HYPER(""a,b"")"`)
    const csv = parseCsv(text)
    const h = csv[0]!
    expect(csv[1]![h.indexOf('provider')]).toBe(`'@prov,x`)
    expect(csv[1]![h.indexOf('model')]).toBe(`'=HYPER("a,b")`)
    expect(csv[1]).toHaveLength(17)
  })
})

// ---------------------------------------------------------------- 8. 充值记录

describe('8 listTopups', () => {
  let org: Org
  let fin: Member
  const SLIP = 'slips/secret-slip-9f8e7d.jpg'
  const tp: Record<string, string> = {}

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    fin = await addMember(org, 'FINANCE', { name: '财务小李' })
    tp.t1 = await seedTopup(org, 100_00, { fee: 300, slip: SLIP, note: '首笔', ref: 'BANKREF-1', ago: 30 })
    tp.t2 = await seedTopup(org, 20_00, { status: 'PENDING', by: fin.userId, ago: 20 })
    tp.t3 = await seedTopup(org, 30_00, { ref: 'BANKREF-3', ago: 10 })
    await reverseEntry(org, 'topup_id', tp.t3)
  })

  it('按 created_at 倒序；字段齐全；水单只给 hasSlip，入账员工不给', async () => {
    const r: Any = await listTopups(t.db, sess(org.owner), {})
    expect(r.total).toBe(3)
    expect(r.items.map((i: Any) => i.id)).toEqual([tp.t3, tp.t2, tp.t1])
    const t1 = r.items[2]
    expect(t1).toMatchObject({
      id: tp.t1,
      method: 'MANUAL',
      status: 'CREDITED',
      amountMinor: 10000,
      feeMinor: 300,
      creditedMicros: 100 * M,
      bankReference: 'BANKREF-1',
      hasSlip: true,
      note: '首笔',
      isAuto: false,
      createdBy: { id: org.ownerId, name: '老板' },
    })
    expect(t1.creditedAt).not.toBeNull()
    expect(Number.isNaN(ms(t1.createdAt))).toBe(false)
    expect(r.items[1]).toMatchObject({
      id: tp.t2,
      status: 'PENDING',
      amountMinor: 2000,
      creditedMicros: null,
      creditedAt: null,
      bankReference: null,
      hasSlip: false,
      createdBy: { id: fin.userId, name: '财务小李' },
    })
    expect(r.items[0]).toMatchObject({ id: tp.t3, status: 'REVERSED', creditedMicros: 30 * M })
    expectNoHidden(r, [SLIP])
  })

  it('分页：默认 20、最大 100', async () => {
    const o = await orgWithWallet('USD')
    for (let i = 0; i < 23; i++) await seedTopup(o, 1000 + i, { status: i % 2 ? 'FAILED' : 'PENDING', ago: 100 - i })
    const p1: Any = await listTopups(t.db, sess(o.owner), {})
    expect(p1.total).toBe(23)
    expect(p1.items).toHaveLength(20)
    expect(p1.pageSize).toBe(20)
    expect(p1.items[0].amountMinor).toBe(1022)
    const p2: Any = await listTopups(t.db, sess(o.owner), { page: 2 })
    expect(p2.items.map((i: Any) => i.amountMinor)).toEqual([1002, 1001, 1000])
    const over = await caught(listTopups(t.db, sess(o.owner), { pageSize: 101 }))
    if (over) expect((over as AppError).code).toBe('invalid_input')
    else expect(((await listTopups(t.db, sess(o.owner), { pageSize: 101 })) as Any).pageSize).toBeLessThanOrEqual(100)
  })
})

// ---------------------------------------------------------------- 9. 申报转账

describe('9 declareTransfer', () => {
  const MIN_CODES = ['invalid_input', 'precondition_failed'] as const

  it('没开钱包：precondition_failed', async () => {
    const fresh = await seedOrg()
    await expectAppError(declareTransfer(t.db, sess(fresh.owner), { amount: '20' }), 'precondition_failed')
    expect(await topupCount(fresh)).toBe(0)
  })

  describe('美元钱包', () => {
    let org: Org
    beforeAll(async () => {
      org = await orgWithWallet('USD')
    })

    it('非法金额与备注：invalid_input；低于 10 美元拒绝；超过 1,000,000 美元 invalid_input；什么都不写', async () => {
      for (const a of ['10.001', 'abc', '', ' ', '-10', '1e3', '10,00', '$10']) {
        await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: a }), 'invalid_input')
      }
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: 10 as Any }), 'invalid_input')
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '9.99' }), MIN_CODES)
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '0' }), MIN_CODES)
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '1000000.01' }), 'invalid_input')
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '50', note: 'x'.repeat(501) }), 'invalid_input')
      expect(await topupCount(org)).toBe(0)
      expect(await auditsIn(org.tenantId, 'topup.declare')).toHaveLength(0)
    })

    it('10 美元：MANUAL、PENDING、created_by 本人，金额按分记；审计 topup.declare 不含备注全文', async () => {
      const note = 'ACCT 6222-0000-1234-5678 付款人张三'
      const id = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '10', note }))
      expect(id).toMatch(UUID_RE)
      const r = await one(`SELECT * FROM topup WHERE id = $1`, [id])
      expect(r).toMatchObject({
        tenant_id: org.tenantId,
        currency: 'USD',
        method: 'MANUAL',
        status: 'PENDING',
        created_by: org.ownerId,
        note,
        is_auto: false,
        bank_reference: null,
        credited_by: null,
        slip_storage_key: null,
      })
      expect(Number(r!.amount_minor)).toBe(1000)
      const au = await auditsIn(org.tenantId, 'topup.declare')
      expect(au).toHaveLength(1)
      expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
      expect(String(au[0]!.m)).not.toContain('6222-0000-1234-5678')
      expect(String(au[0]!.m)).not.toContain('张三')
    })

    it('上限 1,000,000.00 可以；备注正好 500 字可以；小数两位可以', async () => {
      const a = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '1000000.00' }))
      expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [a]))!.amount_minor)).toBe(100_000_000)
      const b = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '12.50', note: '备'.repeat(500) }))
      expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [b]))!.amount_minor)).toBe(1250)
    })

    it('PENDING 的转账申报最多 5 笔：第 6 笔 precondition_failed；入账一笔后可以再申报一笔', async () => {
      expect(await pendingManual(org)).toBe(3)
      await declareTransfer(t.db, sess(org.owner), { amount: '20' })
      await declareTransfer(t.db, sess(org.owner), { amount: '30' })
      expect(await pendingManual(org)).toBe(5)
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '40' }), 'precondition_failed')
      expect(await pendingManual(org)).toBe(5)
      expect(await auditsIn(org.tenantId, 'topup.declare')).toHaveLength(5)
      // 别家租户不受影响
      const other = await orgWithWallet('USD')
      await declareTransfer(t.db, sess(other.owner), { amount: '20' })
      expect(await pendingManual(other)).toBe(1)
      // 运营入账一笔，腾出一个名额
      const first = await one(`SELECT id FROM topup WHERE tenant_id = $1 AND status = 'PENDING' ORDER BY created_at LIMIT 1`, [org.tenantId])
      await asPlat((q) => q(`UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1`, [first!.id, `BR-${tag()}`, STAFF]))
      await declareTransfer(t.db, sess(org.owner), { amount: '40' })
      await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '50' }), 'precondition_failed')
      expect(await pendingManual(org)).toBe(5)
    })
  })

  it('越南盾：0 位小数，按最新汇率 25000 折算最低 250000、最高 25,000,000,000', async () => {
    const org = await orgWithWallet('VND')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '250000.5' }), 'invalid_input')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '249999' }), MIN_CODES)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '25000000001' }), 'invalid_input')
    const a = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '250000' }))
    expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [a]))!.amount_minor)).toBe(250_000)
    const b = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '25000000000' }))
    expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [b]))!.amount_minor)).toBe(25_000_000_000)
    expect(await pendingManual(org)).toBe(2)
  })

  it('令吉：用 effective_date 最大的那版汇率（4.5，不是旧的 4.0）：最低 45、最高 4,500,000', async () => {
    const org = await orgWithWallet('MYR')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '44.99' }), MIN_CODES)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '4500000.01' }), 'invalid_input')
    const a = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '45.00' }))
    expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [a]))!.amount_minor)).toBe(4500)
    await declareTransfer(t.db, sess(org.owner), { amount: '4500000.00' })
    expect(await pendingManual(org)).toBe(2)
  })

  it('人民币：最低 ceil(10 × 7.12345678) = 72 元；上限在 7,123,456 ～ 7,123,457 之间（不断言取整方向）', async () => {
    const org = await orgWithWallet('CNY')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '71.99' }), MIN_CODES)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '7123457.01' }), 'invalid_input')
    await declareTransfer(t.db, sess(org.owner), { amount: '72' })
    await declareTransfer(t.db, sess(org.owner), { amount: '7123456' })
    expect(await pendingManual(org)).toBe(2)
  })

  it('新加坡元：没有汇率时只要求 > 0，不设上限', async () => {
    const org = await orgWithWallet('SGD')
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '0' }), MIN_CODES)
    await expectAppError(declareTransfer(t.db, sess(org.owner), { amount: '0.001' }), 'invalid_input')
    const a = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '0.01' }))
    expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [a]))!.amount_minor)).toBe(1)
    const b = idOf(await declareTransfer(t.db, sess(org.owner), { amount: '99999999.99' }))
    expect(Number((await one(`SELECT amount_minor FROM topup WHERE id = $1`, [b]))!.amount_minor)).toBe(9_999_999_999)
  })
})

// ---------------------------------------------------------------- 10 / 11 / 12. 退款

describe('10/11/12 listRefunds、refundable、requestRefund', () => {
  let org: Org
  let other: Org
  let otherTopup: string
  const tp: Record<string, string> = {}
  const rf: Record<string, string> = {}

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    tp.t1 = await seedTopup(org, 100_00, { fee: 300 }) // +100
    tp.t2 = await seedTopup(org, 50_00) // +50
    await reverseEntry(org, 'topup_id', tp.t2) // −50，充值变 REVERSED
    tp.pending = await seedTopup(org, 10_00, { status: 'PENDING' })
    await seedComp(org, 20 * M) // +20（不可退）
    await seedUsage(org, { cost: 10_000_000 }) // −13
    rf.f1 = await seedRefund(org, 30 * M, {
      topupId: tp.t1,
      reason: '不再使用',
      ago: 40,
      approve: { payoutMinor: 2970, feeMinor: 30, route: 'ORIGINAL_PAYMENT', note: '已批准' },
    }) // −30
    rf.f2 = await seedRefund(org, 5 * M, { ago: 30, approve: { payoutMinor: 500, feeMinor: 0 } }) // −5
    await reverseEntry(org, 'refund_request_id', rf.f2) // +5，退款变 FAILED
    rf.f3 = await seedRefund(org, 7 * M, { ago: 20, reject: '重复申请' })
    other = await orgWithWallet('USD')
    otherTopup = await seedTopup(other, 100_00)
  })

  it('refundable：充值与退款都不算被冲正的；补偿不可退；可退 = min(可用 77, 100 − 30) = 70', async () => {
    expect(await refundable(t.db, sess(org.owner))).toMatchObject({
      availableMicros: 77 * M,
      toppedUpMicros: 100 * M,
      refundedMicros: 30 * M,
      pendingMicros: 0,
      refundableMicros: 70 * M,
    })
  })

  it('requestRefund 非法输入：invalid_input；超出可退额 precondition_failed；什么都不写', async () => {
    const s = sess(org.owner)
    for (const a of ['-1', 'abc', '', '1.1234567']) await expectAppError(requestRefund(t.db, s, { amount: a }), 'invalid_input')
    await expectAppError(requestRefund(t.db, s, { amount: '0' }), ['invalid_input', 'precondition_failed'])
    await expectAppError(requestRefund(t.db, s, { amount: '70.01' }), 'precondition_failed')
    await expectAppError(requestRefund(t.db, s, { amount: '5', reason: 'r'.repeat(1001) }), 'invalid_input')
    for (const topupId of [tp.t2, tp.pending, otherTopup, randomUUID(), 'not-a-uuid']) {
      await expectAppError(requestRefund(t.db, s, { amount: '5', topupId }), 'invalid_input')
    }
    expect(await refundCount(org)).toBe(3)
    expect(await auditsIn(org.tenantId, 'refund.request')).toHaveLength(0)
  })

  it('申请 15：REQUESTED、requested_by 本人、对着本租户已入账的充值；审计不含原因全文', async () => {
    const reason = `IBAN-SECRET-998877 ${'因'.repeat(980)}`
    expect(reason.length).toBeLessThanOrEqual(1000)
    const id = idOf(await requestRefund(t.db, sess(org.owner), { amount: '15', reason, topupId: tp.t1 }))
    expect(id).toMatch(UUID_RE)
    rf.f4 = id
    const r = await one(`SELECT * FROM refund_request WHERE id = $1`, [id])
    expect(r).toMatchObject({ tenant_id: org.tenantId, status: 'REQUESTED', requested_by: org.ownerId, topup_id: tp.t1, currency: 'USD', reason })
    expect(Number(r!.requested_micros)).toBe(15 * M)
    const au = await auditsIn(org.tenantId, 'refund.request')
    expect(au).toHaveLength(1)
    expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
    expect(String(au[0]!.m)).not.toContain('IBAN-SECRET-998877')
  })

  it('有 REQUESTED 的申请时：pending 计入，可退降到 55；再申请 conflict，库里只一笔', async () => {
    expect(await refundable(t.db, sess(org.owner))).toMatchObject({
      availableMicros: 77 * M,
      toppedUpMicros: 100 * M,
      refundedMicros: 30 * M,
      pendingMicros: 15 * M,
      refundableMicros: 55 * M,
    })
    await expectAppError(requestRefund(t.db, sess(org.owner), { amount: '1' }), 'conflict')
    await expectAppError(requestRefund(t.db, sess(org.owner), { amount: '15', topupId: tp.t1 }), 'conflict')
    expect(await countOf(`SELECT count(*) AS n FROM refund_request WHERE tenant_id = $1 AND status = 'REQUESTED'`, [org.tenantId])).toBe(1)
    expect(await auditsIn(org.tenantId, 'refund.request')).toHaveLength(1)
  })

  it('listRefunds：按 created_at 倒序，字段齐全；收款账户密文、处理员工不返回', async () => {
    const r: Any = await listRefunds(t.db, sess(org.owner))
    const items = Array.isArray(r) ? r : r.items
    expect(items.map((i: Any) => i.id)).toEqual([rf.f4, rf.f3, rf.f2, rf.f1])
    const f1 = items[3]
    expect(f1).toMatchObject({
      id: rf.f1,
      status: 'APPROVED',
      requestedMicros: 30 * M,
      approvedMicros: 30 * M,
      feeMinor: 30,
      payoutMinor: 2970,
      route: 'ORIGINAL_PAYMENT',
      reason: '不再使用',
      decisionNote: '已批准',
      topupId: tp.t1,
      paidAt: null,
    })
    expect(f1.decidedAt).not.toBeNull()
    expect(items[2]).toMatchObject({ id: rf.f2, status: 'FAILED' })
    expect(items[1]).toMatchObject({ id: rf.f3, status: 'REJECTED', decisionNote: '重复申请', approvedMicros: null, payoutMinor: null })
    expect(items[0]).toMatchObject({ id: rf.f4, status: 'REQUESTED', requestedMicros: 15 * M, decidedAt: null, approvedMicros: null })
    expectNoHidden(r, [PAYOUT_HEX, Buffer.from(PAYOUT_HEX, 'hex').toString('base64')])
  })

  it('平台驳回后可以再申请；正好等于可退额可以', async () => {
    await asPlat((q) => q(`UPDATE refund_request SET status = 'REJECTED', decided_by = $2, decision_note = '请先确认' WHERE id = $1`, [rf.f4, STAFF]))
    expect(((await refundable(t.db, sess(org.owner))) as Any).refundableMicros).toBe(70 * M)
    const id = idOf(await requestRefund(t.db, sess(org.owner), { amount: '70' }))
    expect(Number((await one(`SELECT requested_micros FROM refund_request WHERE id = $1`, [id]))!.requested_micros)).toBe(70 * M)
  })

  it('可用余额更小时以可用余额为准（冻结也算）', async () => {
    const o = await orgWithWallet('USD')
    await seedTopup(o, 20_00)
    await seedUsage(o, { cost: 10_000_000 }) // −13 → 7
    expect(((await refundable(t.db, sess(o.owner))) as Any).refundableMicros).toBe(7 * M)
    await seedHold(o, 2 * M)
    expect(await refundable(t.db, sess(o.owner))).toMatchObject({
      availableMicros: 5 * M,
      toppedUpMicros: 20 * M,
      refundedMicros: 0,
      pendingMicros: 0,
      refundableMicros: 5 * M,
    })
    await expectAppError(requestRefund(t.db, sess(o.owner), { amount: '5.01' }), 'precondition_failed')
    await requestRefund(t.db, sess(o.owner), { amount: '5' })
  })

  it('只有补偿、没有充值：可退 0，申请 precondition_failed', async () => {
    const o = await orgWithWallet('USD')
    await seedComp(o, 50 * M)
    expect(await refundable(t.db, sess(o.owner))).toMatchObject({
      availableMicros: 50 * M,
      toppedUpMicros: 0,
      refundedMicros: 0,
      pendingMicros: 0,
      refundableMicros: 0,
    })
    await expectAppError(requestRefund(t.db, sess(o.owner), { amount: '1' }), 'precondition_failed')
    expect(await refundCount(o)).toBe(0)
  })

  it('没开钱包：refundable 全为 0，申请 precondition_failed，listRefunds 为空', async () => {
    const fresh = await seedOrg()
    expect(await refundable(t.db, sess(fresh.owner))).toMatchObject({
      availableMicros: 0,
      toppedUpMicros: 0,
      refundedMicros: 0,
      pendingMicros: 0,
      refundableMicros: 0,
    })
    await expectAppError(requestRefund(t.db, sess(fresh.owner), { amount: '1' }), 'precondition_failed')
    const r: Any = await listRefunds(t.db, sess(fresh.owner))
    expect(Array.isArray(r) ? r : r.items).toEqual([])
  })
})

// ---------------------------------------------------------------- 13 / 14. 预算

describe('13/14 getBudgets、setBudget', () => {
  let org: Org
  const CELLS = [
    ['TOTAL', 'MONTHLY'],
    ['SOCIAL', 'MONTHLY'],
    ['INQUIRY', 'MONTHLY'],
    ['SITE_CHAT', 'MONTHLY'],
    ['WEEKLY_REPORT', 'MONTHLY'],
    ['INQUIRY', 'DAILY'],
    ['SITE_CHAT', 'DAILY'],
  ]
  const cellsOf = (r: Any): Any[] => (Array.isArray(r) ? r : (r.cells ?? r.items ?? r.budgets))
  const cell = (r: Any, scope: string, period: string) => cellsOf(r).find((c: Any) => c.scope === scope && c.period === period)

  beforeAll(async () => {
    org = await orgWithWallet('USD')
    await seedTopup(org, 200_00)
    const today = startOfDay()
    const month = startOfMonth()
    await seedUsage(org, { at: today, scope: 'INQUIRY', cost: 1_000_000 }) // 1.3 今天
    await seedUsage(org, { at: today, scope: 'SITE_CHAT', task: 'site.chat', cost: 2_000_000 }) // 2.6 今天
    await seedUsage(org, { item: 'x_post', at: today, task: 'social.post', cost: 10_000 }) // 0.013 今天，无预算项
    await seedUsage(org, { at: month, scope: 'INQUIRY', cost: 5_000_000 }) // 6.5 本月 1 日 0 点
    await seedUsage(org, { item: 'wt-image', at: month, scope: 'SOCIAL', task: 'social.image', quantity: 1, cost: 1_000_000 }) // 1.3
    await seedUsage(org, { at: new Date(month.getTime() - 1), scope: 'INQUIRY', cost: 10_000_000 }) // 13 上月
    await seedUsage(org, { at: new Date(today.getTime() - 1), scope: 'SITE_CHAT', task: 'site.chat', cost: 3_000_000 }) // 3.9 昨天
    await seedHold(org, 2 * M, { scope: 'INQUIRY' })
    await seedHold(org, 1 * M, { scope: null })
    await seedHold(org, 500_000, { scope: 'SOCIAL', task: 'social.post' })
  })

  it('固定七格；没设的 limitMicros 为 null；used 按 UTC 本月 / 今天，TOTAL 是全部消耗', async () => {
    const r: Any = await getBudgets(t.db, sess(org.owner))
    const cells = cellsOf(r)
    expect(cells).toHaveLength(7)
    expect(cells.map((c: Any) => `${c.scope}/${c.period}`).sort()).toEqual(CELLS.map(([s, p]) => `${s}/${p}`).sort())
    for (const c of cells) expect(c.limitMicros).toBeNull()
    const todayIsFirst = startOfDay().getTime() === startOfMonth().getTime()
    const yesterdayInMonth = !todayIsFirst
    const mInquiry = 1_300_000 + 6_500_000
    const mSiteChat = 2_600_000 + (yesterdayInMonth ? 3_900_000 : 0)
    const mSocial = 1_300_000
    expect(cell(r, 'INQUIRY', 'MONTHLY').usedMicros).toBe(mInquiry)
    expect(cell(r, 'SITE_CHAT', 'MONTHLY').usedMicros).toBe(mSiteChat)
    expect(cell(r, 'SOCIAL', 'MONTHLY').usedMicros).toBe(mSocial)
    expect(cell(r, 'WEEKLY_REPORT', 'MONTHLY').usedMicros).toBe(0)
    expect(cell(r, 'TOTAL', 'MONTHLY').usedMicros).toBe(mInquiry + mSiteChat + mSocial + 13_000)
    expect(cell(r, 'INQUIRY', 'DAILY').usedMicros).toBe(1_300_000 + (todayIsFirst ? 6_500_000 : 0))
    expect(cell(r, 'SITE_CHAT', 'DAILY').usedMicros).toBe(2_600_000)
  })

  it('heldMicros：同口径 ACTIVE 冻结之和（TOTAL 是全部冻结）', async () => {
    const r: Any = await getBudgets(t.db, sess(org.owner))
    const cells = cellsOf(r)
    if (cells[0].heldMicros !== undefined) {
      expect(cell(r, 'TOTAL', 'MONTHLY').heldMicros).toBe(3_500_000)
      expect(cell(r, 'INQUIRY', 'MONTHLY').heldMicros).toBe(2 * M)
      expect(cell(r, 'SOCIAL', 'MONTHLY').heldMicros).toBe(500_000)
      expect(cell(r, 'SITE_CHAT', 'MONTHLY').heldMicros).toBe(0)
      expect(cell(r, 'WEEKLY_REPORT', 'MONTHLY').heldMicros).toBe(0)
      expect(cell(r, 'SITE_CHAT', 'DAILY').heldMicros).toBe(0)
    } else if (typeof r.heldMicros === 'number') {
      expect(r.heldMicros).toBe(3_500_000)
    } else {
      expect(r.heldMicros).toMatchObject({ TOTAL: 3_500_000, INQUIRY: 2 * M, SOCIAL: 500_000 })
    }
  })

  it('setBudget 没开钱包：precondition_failed', async () => {
    const fresh = await seedOrg()
    await expectAppError(setBudget(t.db, sess(fresh.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: '50' }), 'precondition_failed')
  })

  it('setBudget 非法输入：不在七格之内、金额非法都是 invalid_input；库里不变', async () => {
    const s = sess(org.owner)
    const bad: Any[] = [
      { scope: 'TOTAL', period: 'DAILY', limit: '5' },
      { scope: 'SOCIAL', period: 'DAILY', limit: '5' },
      { scope: 'WEEKLY_REPORT', period: 'DAILY', limit: '5' },
      { scope: 'FOO', period: 'MONTHLY', limit: '5' },
      { scope: 'TOTAL', period: 'WEEKLY', limit: '5' },
      { scope: 'total', period: 'MONTHLY', limit: '5' },
      { scope: 'TOTAL', period: 'MONTHLY', limit: '-1' },
      { scope: 'TOTAL', period: 'MONTHLY', limit: 'abc' },
      { scope: 'TOTAL', period: 'MONTHLY', limit: '' },
      { scope: 'TOTAL', period: 'MONTHLY', limit: '10000000.01' },
      { scope: 'TOTAL', period: 'MONTHLY', limit: '1.1234567' },
    ]
    for (const b of bad) await expectAppError(setBudget(t.db, s, b), 'invalid_input')
    expect(await budgetCount(org)).toBe(0)
    expect(await auditsIn(org.tenantId, 'budget.set')).toHaveLength(0)
  })

  it('删除不存在的一格：invalid_transition', async () => {
    await expectAppError(setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: null }), 'invalid_transition')
    expect(await auditsIn(org.tenantId, 'budget.clear')).toHaveLength(0)
  })

  it('设总预算 50：写 micros 与钱包币种，updated_by 本人；同值重放 invalid_transition，审计只一条', async () => {
    await setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: '50' })
    const b = await one(`SELECT * FROM budget WHERE tenant_id = $1 AND scope = 'TOTAL' AND period = 'MONTHLY'`, [org.tenantId])
    expect(b).toMatchObject({ currency: 'USD', updated_by: org.ownerId })
    expect(Number(b!.limit_micros)).toBe(50 * M)
    let au = await auditsIn(org.tenantId, 'budget.set')
    expect(au).toHaveLength(1)
    expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
    await expectAppError(setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: '50' }), 'invalid_transition')
    await expectAppError(setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: '50.00' }), 'invalid_transition')
    au = await auditsIn(org.tenantId, 'budget.set')
    expect(au).toHaveLength(1)
    expect(await budgetCount(org)).toBe(1)
  })

  it('改值、上限 10,000,000、0、每日上限；getBudgets 反映', async () => {
    await setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: '10000000' })
    await setBudget(t.db, sess(org.owner), { scope: 'WEEKLY_REPORT', period: 'MONTHLY', limit: '0' })
    await setBudget(t.db, sess(org.owner), { scope: 'INQUIRY', period: 'DAILY', limit: '3' })
    const r: Any = await getBudgets(t.db, sess(org.owner))
    expect(cell(r, 'TOTAL', 'MONTHLY').limitMicros).toBe(10_000_000 * M)
    expect(cell(r, 'WEEKLY_REPORT', 'MONTHLY').limitMicros).toBe(0)
    expect(cell(r, 'INQUIRY', 'DAILY').limitMicros).toBe(3 * M)
    expect(cell(r, 'INQUIRY', 'MONTHLY').limitMicros).toBeNull()
    expect(await auditsIn(org.tenantId, 'budget.set')).toHaveLength(4)
  })

  it('limit 为 null 删除这一格：审计 budget.clear；再删 invalid_transition', async () => {
    await setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: null })
    expect(await one(`SELECT 1 FROM budget WHERE tenant_id = $1 AND scope = 'TOTAL'`, [org.tenantId])).toBeUndefined()
    const au = await auditsIn(org.tenantId, 'budget.clear')
    expect(au).toHaveLength(1)
    expect(au[0]).toMatchObject({ actor_type: 'USER', actor_id: org.ownerId })
    await expectAppError(setBudget(t.db, sess(org.owner), { scope: 'TOTAL', period: 'MONTHLY', limit: null }), 'invalid_transition')
    expect(await auditsIn(org.tenantId, 'budget.clear')).toHaveLength(1)
    expect(cell(await getBudgets(t.db, sess(org.owner)), 'TOTAL', 'MONTHLY').limitMicros).toBeNull()
  })
})

// ---------------------------------------------------------------- 15. 价目表

describe('15 getPriceList', () => {
  let org: Org
  beforeAll(async () => {
    await ensurePrice()
    org = await seedOrg()
  })

  it('当前生效的已发布版本：版本、加价率、生效时间、说明、原价与商户价；没有预告时 upcoming 为 null', async () => {
    const p: Any = await getPriceList(t.db, sess(org.owner))
    expect(p.version).toBe(1)
    expect(p.markupBps).toBe(3000)
    expect(ms(p.effectiveFrom)).toBe(Date.parse('2025-01-01T00:00:00Z'))
    expect(p.changeNote).toBe('首版')
    expect(p.upcoming).toBeNull()
    expect(p.items).toHaveLength(4)
    const byCode = (c: string) => p.items.find((i: Any) => i.code === c)
    expect(numbersIn(byCode('wt-text'))).toEqual(expect.arrayContaining([1_000_000, 1_300_000, 2_000_000, 2_600_000, 500_000, 650_000]))
    expect(numbersIn(byCode('wt-image'))).toEqual(expect.arrayContaining([40_000, 52_000]))
    expect(numbersIn(byCode('x_post'))).toEqual(expect.arrayContaining([10_000, 13_000]))
    expectNoHidden(p)
  })

  it('发布涨价的第 2 版（40 天后生效）：upcoming 给出预告，当前仍是第 1 版；草稿第 3 版不出现', async () => {
    const v2 = randomUUID()
    await asPlat(async (q) => {
      await q(`INSERT INTO price_list (id, version, markup_bps, effective_from, change_note) VALUES ($1, 2, 3000, now() + interval '40 days', 'X 发帖涨价')`, [
        v2,
      ])
      await q(
        `INSERT INTO price_item (price_list_id, markup_bps, code, kind, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, 3000, 'x_post', 'THIRD_PARTY', 'COUNT', 'X_POST', 20000, 26000)`,
        [v2],
      )
      await q(`UPDATE price_list SET status = 'PUBLISHED', published_by = $2 WHERE id = $1`, [v2, STAFF])
    })
    const p: Any = await getPriceList(t.db, sess(org.owner))
    expect(p.version).toBe(1)
    expect(p.items).toHaveLength(4)
    expect(p.upcoming).toMatchObject({ version: 2, containsIncrease: true, changeNote: 'X 发帖涨价' })
    expect(Math.abs(ms(p.upcoming.effectiveFrom) - (Date.now() + 40 * DAY))).toBeLessThan(10 * 60_000)
    expect(JSON.stringify(p)).not.toContain('草稿-不可见')
  })
})

// ---------------------------------------------------------------- 16. 发票与收据

describe('16 listInvoices', () => {
  it('按 issued_at 倒序；字段齐全；文件只给 hasFile；别家的看不到', async () => {
    const org = await orgWithWallet('USD')
    const other = await orgWithWallet('USD')
    const top = await seedTopup(org, 100_00)
    const FILE = 'invoices/secret-file-123.pdf'
    const inv1 = await seedInvoice(org, { daysAgo: 10, total: 12_34, tax: 1_00, file: FILE, period: ['2026-10-01', '2026-10-31'] })
    const inv2 = await seedInvoice(org, { daysAgo: 5, total: 5_00, voided: true })
    const rc = await seedInvoice(org, { docType: 'RECEIPT', daysAgo: 1, total: 100_00, topupId: top })
    await seedInvoice(other, { daysAgo: 2, total: 1 })
    const r: Any = await listInvoices(t.db, sess(org.owner))
    const items = Array.isArray(r) ? r : r.items
    expect(items.map((i: Any) => i.id)).toEqual([rc.id, inv2.id, inv1.id])
    expect(items[2]).toMatchObject({
      id: inv1.id,
      docType: 'INVOICE',
      number: inv1.number,
      currency: 'USD',
      totalMinor: 1234,
      taxMinor: 100,
      topupId: null,
      hasFile: true,
      voided: false,
    })
    expect(ymdOf(items[2].periodStart)).toBe('2026-10-01')
    expect(ymdOf(items[2].periodEnd)).toBe('2026-10-31')
    expect(Number.isNaN(ms(items[2].issuedAt))).toBe(false)
    expect(items[1]).toMatchObject({ id: inv2.id, voided: true, hasFile: false, periodStart: null, periodEnd: null })
    expect(items[0]).toMatchObject({ id: rc.id, docType: 'RECEIPT', number: rc.number, totalMinor: 10000, topupId: top })
    expect(JSON.stringify(r)).not.toContain(FILE)
    expect(JSON.stringify(r)).not.toMatch(/file_?storage|storageKey/i)
  })
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户：每个读只看见本租户的数据', () => {
  let a: Org
  let b: Org
  const ids: { a: string[]; b: string[] } = { a: [], b: [] }

  beforeAll(async () => {
    a = await orgWithWallet('USD')
    b = await orgWithWallet('USD')
    for (const [o, bag] of [
      [a, ids.a],
      [b, ids.b],
    ] as [Org, string[]][]) {
      const tid = await seedTopup(o, 100_00)
      bag.push(tid)
      bag.push(await seedUsage(o, { at: inMonth(0.5), scope: 'SOCIAL', cost: 1_000_000 }))
      bag.push(await seedRefund(o, 1 * M))
      bag.push((await seedInvoice(o, { docType: 'RECEIPT', daysAgo: 1, total: 100_00, topupId: tid })).id)
      await asPlat((q) =>
        q(`INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ($1, 'USD', 'SOCIAL', 'MONTHLY', $2)`, [
          o.tenantId,
          o === a ? 11 * M : 22 * M,
        ]),
      )
    }
    const la = await rows(`SELECT id FROM wallet_ledger WHERE tenant_id = $1`, [a.tenantId])
    ids.a.push(...la.map((r) => r.id as string), a.walletId!)
  })

  it('B 的所有者看不到 A 的任何编号；钱包、预算、汇总是 B 自己的', async () => {
    const s = sess(b.owner)
    const all = JSON.stringify([
      await getWallet(t.db, s),
      await listLedger(t.db, s, {}),
      await listUsage(t.db, s, {}),
      await listTopups(t.db, s, {}),
      await listRefunds(t.db, s),
      await listInvoices(t.db, s),
      await getBudgets(t.db, s),
      await usageSummary(t.db, s, {}),
      csvText(await exportUsageCsv(t.db, s, {})),
    ])
    for (const x of ids.a) expect(all).not.toContain(x)
    for (const x of ids.b) expect(all).toContain(x)
    expect(((await getWallet(t.db, s)) as Any).id).toBe(b.walletId)
    const bud: Any = await getBudgets(t.db, s)
    const cells = Array.isArray(bud) ? bud : (bud.cells ?? bud.items ?? bud.budgets)
    expect(cells.find((c: Any) => c.scope === 'SOCIAL' && c.period === 'MONTHLY').limitMicros).toBe(22 * M)
    expect(((await usageSummary(t.db, s, {})) as Any).totalMicros).toBe(1_300_000)
    expect(((await listLedger(t.db, s, {})) as Any).total).toBe(2)
    expect(((await refundable(t.db, s)) as Any).pendingMicros).toBe(1 * M)
  })

  it('B 申请退款时拿 A 的充值当 topupId：invalid_input，A 那边不变', async () => {
    // B 已有一笔 REQUESTED，先由平台驳回，免得被 conflict 挡在前面
    await asPlat((q) =>
      q(`UPDATE refund_request SET status = 'REJECTED', decided_by = $2, decision_note = '测试' WHERE tenant_id = $1 AND status = 'REQUESTED'`, [
        b.tenantId,
        STAFF,
      ]),
    )
    await expectAppError(requestRefund(t.db, sess(b.owner), { amount: '1', topupId: ids.a[0]! }), 'invalid_input')
    expect(await refundCount(a)).toBe(1)
  })
})
