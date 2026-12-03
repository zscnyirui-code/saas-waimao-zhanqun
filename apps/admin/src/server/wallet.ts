// ADM-WALLET 钱包页面的服务端仓库（规格 docs/engineering/adm-wallet-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 余额闸、流水编号、不透支、充值只能 PENDING、退款只能 REQUESTED、补偿不可退这些硬规则在数据库触发器与策略里（0150～0152），这里不绕开。
import { AppError, accessOf, currencyExponent, type Permission, parseDecimal, safeInt, WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember as asMemberRaw, assertUuid, type CurrentMember, loadMember } from './member'

export { WALLET_CURRENCIES }
export const LEDGER_KINDS = ['TOPUP', 'COMPENSATION', 'ADJUSTMENT', 'REFUND', 'USAGE'] as const
export const BUDGET_SCOPES = ['SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT'] as const
export const BUDGET_SLOTS = [
  ['TOTAL', 'MONTHLY'],
  ['SOCIAL', 'MONTHLY'],
  ['INQUIRY', 'MONTHLY'],
  ['SITE_CHAT', 'MONTHLY'],
  ['WEEKLY_REPORT', 'MONTHLY'],
  ['INQUIRY', 'DAILY'],
  ['SITE_CHAT', 'DAILY'],
] as const
const MICROS = 1_000_000
const MAX_SETTING_MAJOR = 10_000_000
const MAX_PENDING_TRANSFERS = 5

/** 驱动对超出 JS 安全整数的 int8 抛 RangeError（packages/db/src/driver.ts）；钱包金额读到这种值时统一报 internal，不返回失真的数字 */
async function asMember<T>(db: Db, session: AdminSessionLike, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await asMemberRaw(db, session, fn)
  } catch (e) {
    if (e instanceof RangeError) throw new AppError('internal', `amount out of the safe integer range: ${e.message}`)
    throw e
  }
}

// ---------------------------------------------------------------- 权限

function can(m: CurrentMember, perm: Permission, mode: 'read' | 'write'): boolean {
  const lv = accessOf(m, perm).level
  return mode === 'write' ? lv === 'write' : lv !== 'none'
}

async function scope(tx: Tx, session: AdminSessionLike, perm: Permission, mode: 'read' | 'write'): Promise<CurrentMember> {
  const m = await loadMember(tx, session)
  if (!can(m, perm, mode)) throw new AppError('forbidden', `role ${m.role} lacks ${perm} (${mode})`)
  return m
}

// ---------------------------------------------------------------- 共用

type Row = Record<string, unknown>
// 金额超过 JS 安全整数（如越南盾钱包的大额 micros）时明确报错，不静默丢精度
const num = (v: unknown): number => {
  if (v === null || v === undefined) return 0
  const n = Number(v)
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) throw new AppError('internal', `value exceeds the safe integer range: ${String(v)}`)
  return n
}
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v))
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const toDateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : toDate(v))
const dateOnly = (v: unknown): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v.slice(0, 10)
  const d = v as Date
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23514') {
    if (/violates check constraint/i.test(msg)) throw new AppError('invalid_input', msg)
    throw new AppError('precondition_failed', msg)
  }
  if (code === 'P0001') throw new AppError('precondition_failed', msg)
  if (code === '23503' || code === '22P02' || code === '23502' || code === '22007' || code === '22008') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

async function audit(tx: Tx, session: AdminSessionLike, action: string, targetType: string, targetId: string | null, metadata: Record<string, unknown>) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3::text, $4::text, $5::uuid, $6::jsonb)`,
    [session.tenantId, session.userId, action, targetType, targetId, JSON.stringify(metadata)],
  )
}

function page(p: unknown, size: unknown, def: number, max: number): { page: number; pageSize: number; offset: number } {
  const pg = p === undefined ? 1 : p
  const ps = size === undefined ? def : size
  if (typeof pg !== 'number' || !Number.isInteger(pg) || pg < 1 || pg > 1_000_000) throw new AppError('invalid_input', 'page must be >= 1')
  if (typeof ps !== 'number' || !Number.isInteger(ps) || ps < 1 || ps > max) throw new AppError('invalid_input', `pageSize must be 1..${max}`)
  return { page: pg, pageSize: ps, offset: (pg - 1) * ps }
}

/** 钱包币种的十进制字符串 → 最小货币单位（按币种的小数位，多余小数拒绝） */
function minorOf(v: unknown, currency: string, what: string): number {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a decimal string`)
  const n = parseDecimal(v, currencyExponent(currency), what)
  if (n < 0) throw new AppError('invalid_input', `${what} must not be negative`)
  return n
}
const microsPerMinor = (currency: string) => MICROS / 10 ** currencyExponent(currency)
const microsOf = (v: unknown, currency: string, what: string) => safeInt(minorOf(v, currency, what) * microsPerMinor(currency), what)

function settingMicros(v: unknown, currency: string, what: string): number {
  const m = microsOf(v, currency, what)
  if (m > MAX_SETTING_MAJOR * MICROS) throw new AppError('invalid_input', `${what} must be at most ${MAX_SETTING_MAJOR}`)
  return m
}

/** 当前 UTC 月 [start, end) 与“YYYY-MM” */
function monthRange(month?: unknown): { month: string; start: string; end: string } {
  let y: number
  let mo: number
  if (month === undefined || month === null || month === '') {
    const now = new Date()
    y = now.getUTCFullYear()
    mo = now.getUTCMonth() + 1
  } else {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError('invalid_input', 'month must be YYYY-MM')
    y = Number(month.slice(0, 4))
    mo = Number(month.slice(5, 7))
    if (y < 2000 || y > 2999) throw new AppError('invalid_input', 'month out of range')
  }
  const start = new Date(Date.UTC(y, mo - 1, 1))
  const end = new Date(Date.UTC(y, mo, 1))
  return { month: `${y}-${String(mo).padStart(2, '0')}`, start: start.toISOString(), end: end.toISOString() }
}

function todayRange(): { start: string; end: string } {
  const n = new Date()
  const s = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()))
  return { start: s.toISOString(), end: new Date(s.getTime() + 86_400_000).toISOString() }
}

async function walletRow(tx: Tx, tenantId: string, lock = false): Promise<Row | null> {
  const r = await tx.query<Row>(`SELECT id, tenant_id, currency, remittance_code, low_balance_threshold_micros, estimate_confirm_threshold_micros, auto_topup_enabled,
            auto_topup_threshold_micros, auto_topup_amount_minor, auto_topup_monthly_cap_minor, created_at
       FROM wallet WHERE tenant_id = $1::uuid${lock ? ' FOR UPDATE' : ''}`, [tenantId])
  return r.rows[0] ?? null
}

async function requireWallet(tx: Tx, tenantId: string, lock = false): Promise<Row> {
  const w = await walletRow(tx, tenantId, lock)
  if (!w) throw new AppError('precondition_failed', 'open the wallet first')
  return w
}

// ---------------------------------------------------------------- 0、1、2、3 钱包

export async function walletCapabilities(db: Db, session: AdminSessionLike): Promise<{ canRead: boolean; canManage: boolean; canRefund: boolean }> {
  return asMember(db, session, async (tx) => {
    const m = await loadMember(tx, session)
    return { canRead: can(m, 'wallet.manage', 'read'), canManage: can(m, 'wallet.manage', 'write'), canRefund: can(m, 'refund.create', 'write') }
  })
}

export interface WalletView {
  id: string
  currency: WalletCurrency
  remittanceCode: string
  balanceMicros: number
  heldMicros: number
  availableMicros: number
  lowBalanceThresholdMicros: number
  estimateConfirmThresholdMicros: number | null
  lowBalance: boolean
  autoTopup: { enabled: boolean; thresholdMicros: number | null; amountMinor: number | null; monthlyCapMinor: number | null }
  monthUsedMicros: number
  daysLeft: number | null
  createdAt: Date
}

export async function getWallet(db: Db, session: AdminSessionLike): Promise<WalletView | null> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const t = session.tenantId
    const w = await walletRow(tx, t)
    if (!w) return null
    const g = await tx.query<Row>(`SELECT balance_micros, held_micros, available_micros FROM balance_gate WHERE tenant_id = $1::uuid`, [t])
    const gate = g.rows[0] ?? {}
    const mr = monthRange()
    const u = await tx.query<Row>(
      `SELECT coalesce(-sum(amount_micros) FILTER (WHERE created_at >= $2::timestamptz AND created_at < $3::timestamptz), 0) AS month_used,
              coalesce(-sum(amount_micros) FILTER (WHERE created_at >= now() - interval '30 days'), 0) AS used30
         FROM wallet_ledger WHERE tenant_id = $1::uuid AND kind = 'USAGE'`,
      [t, mr.start, mr.end],
    )
    const available = num(gate.available_micros)
    const used30 = num(u.rows[0]?.used30)
    const threshold = num(w.low_balance_threshold_micros)
    return {
      id: w.id as string,
      currency: w.currency as WalletCurrency,
      remittanceCode: w.remittance_code as string,
      balanceMicros: num(gate.balance_micros),
      heldMicros: num(gate.held_micros),
      availableMicros: available,
      lowBalanceThresholdMicros: threshold,
      estimateConfirmThresholdMicros: numOrNull(w.estimate_confirm_threshold_micros),
      lowBalance: threshold > 0 && available < threshold,
      autoTopup: {
        enabled: w.auto_topup_enabled === true,
        thresholdMicros: numOrNull(w.auto_topup_threshold_micros),
        amountMinor: numOrNull(w.auto_topup_amount_minor),
        monthlyCapMinor: numOrNull(w.auto_topup_monthly_cap_minor),
      },
      monthUsedMicros: num(u.rows[0]?.month_used),
      daysLeft: used30 > 0 ? Math.floor(available / (used30 / 30)) : null,
      createdAt: toDate(w.created_at),
    }
  })
}

export async function openWallet(db: Db, session: AdminSessionLike, currency: unknown): Promise<string> {
  if (typeof currency !== 'string' || !(WALLET_CURRENCIES as readonly string[]).includes(currency))
    throw new AppError('invalid_input', 'unsupported wallet currency')
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'write')
    if (await walletRow(tx, session.tenantId)) throw new AppError('conflict', 'wallet already opened; its currency cannot change')
    const r = await guard(() =>
      tx.query<{ id: string }>(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, $2::text, $3::uuid) RETURNING id`, [
        session.tenantId,
        currency,
        session.userId,
      ]),
    )
    const id = r.rows[0]?.id as string
    await audit(tx, session, 'wallet.open', 'wallet', id, { currency })
    return id
  })
}

export async function updateWalletSettings(
  db: Db,
  session: AdminSessionLike,
  patch: { lowBalanceThreshold?: unknown; estimateConfirmThreshold?: unknown },
): Promise<void> {
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  if (patch.lowBalanceThreshold === undefined && patch.estimateConfirmThreshold === undefined) throw new AppError('invalid_input', 'nothing to update')
  if (patch.lowBalanceThreshold === null) throw new AppError('invalid_input', 'lowBalanceThreshold cannot be null; use "0"')
  await asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'write')
    const w = await requireWallet(tx, session.tenantId, true)
    const cur = w.currency as string
    const sets: string[] = []
    const vals: unknown[] = [session.tenantId]
    const fields: string[] = []
    if (patch.lowBalanceThreshold !== undefined) {
      vals.push(settingMicros(patch.lowBalanceThreshold, cur, 'lowBalanceThreshold'))
      sets.push(`low_balance_threshold_micros = $${vals.length}::bigint`)
      fields.push('lowBalanceThreshold')
    }
    if (patch.estimateConfirmThreshold !== undefined) {
      vals.push(patch.estimateConfirmThreshold === null ? null : settingMicros(patch.estimateConfirmThreshold, cur, 'estimateConfirmThreshold'))
      sets.push(`estimate_confirm_threshold_micros = $${vals.length}::bigint`)
      fields.push('estimateConfirmThreshold')
    }
    await guard(() => tx.query(`UPDATE wallet SET ${sets.join(', ')} WHERE tenant_id = $1::uuid`, vals))
    await audit(tx, session, 'wallet.settings', 'wallet', w.id as string, { fields })
  })
}

// ---------------------------------------------------------------- 4 流水

export interface LedgerItem {
  id: string
  seq: number
  kind: string
  amountMicros: number
  balanceAfterMicros: number
  createdAt: Date
  taskKey: string | null
  topupMethod: string | null
  reason: string | null
}

export async function listLedger(
  db: Db,
  session: AdminSessionLike,
  opts: { kind?: unknown; page?: unknown; pageSize?: unknown } = {},
): Promise<{ items: LedgerItem[]; total: number; page: number; pageSize: number }> {
  const pg = page(opts.page, opts.pageSize, 20, 100)
  let kind: string | null = null
  if (opts.kind !== undefined && opts.kind !== null && opts.kind !== '') {
    if (typeof opts.kind !== 'string' || !(LEDGER_KINDS as readonly string[]).includes(opts.kind)) throw new AppError('invalid_input', 'unknown ledger kind')
    kind = opts.kind
  }
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const t = session.tenantId
    const c = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM wallet_ledger WHERE tenant_id = $1::uuid AND ($2::text IS NULL OR kind = $2::text)`,
      [t, kind],
    )
    const r = await tx.query<Row>(
      `SELECT l.id, l.seq, l.kind, l.amount_micros, l.balance_after_micros, l.created_at, l.reason,
              coalesce(u.task_key, h.task_key) AS task_key, tp.method AS topup_method
         FROM wallet_ledger l
         LEFT JOIN usage_charge u ON u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id
         LEFT JOIN hold h ON h.tenant_id = l.tenant_id AND h.id = l.hold_id
         LEFT JOIN topup tp ON tp.tenant_id = l.tenant_id AND tp.id = l.topup_id
        WHERE l.tenant_id = $1::uuid AND ($2::text IS NULL OR l.kind = $2::text)
        ORDER BY l.seq DESC LIMIT $3::int OFFSET $4::int`,
      [t, kind, pg.pageSize, pg.offset],
    )
    return {
      items: r.rows.map((x) => ({
        id: x.id as string,
        seq: num(x.seq),
        kind: x.kind as string,
        amountMicros: num(x.amount_micros),
        balanceAfterMicros: num(x.balance_after_micros),
        createdAt: toDate(x.created_at),
        taskKey: (x.task_key as string | null) ?? null,
        topupMethod: (x.topup_method as string | null) ?? null,
        reason: x.kind === 'ADJUSTMENT' || x.kind === 'COMPENSATION' ? ((x.reason as string | null) ?? null) : null,
      })),
      total: num(c.rows[0]?.n),
      page: pg.page,
      pageSize: pg.pageSize,
    }
  })
}

// ---------------------------------------------------------------- 5、6、7 用量

export async function usageSummary(
  db: Db,
  session: AdminSessionLike,
  opts: { month?: unknown } = {},
): Promise<{
  month: string
  totalMicros: number
  model: number
  thirdParty: number
  retryMicros: number
  blockedMicros: number
  byScope: { scope: string | null; micros: number }[]
  byTask: { taskKey: string; micros: number; count: number }[]
}> {
  const mr = monthRange(opts.month)
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const p = [session.tenantId, mr.start, mr.end]
    const where = `tenant_id = $1::uuid AND occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz`
    const tot = await tx.query<Row>(
      `SELECT coalesce(sum(amount_micros), 0) AS total,
              coalesce(sum(amount_micros) FILTER (WHERE charge_kind = 'MODEL'), 0) AS model,
              coalesce(sum(amount_micros) FILTER (WHERE charge_kind = 'THIRD_PARTY'), 0) AS third,
              coalesce(sum(amount_micros) FILTER (WHERE is_retry), 0) AS retry,
              coalesce(sum(amount_micros) FILTER (WHERE is_blocked), 0) AS blocked
         FROM usage_charge WHERE ${where}`,
      p,
    )
    const bs = await tx.query<Row>(
      `SELECT budget_scope, sum(amount_micros) AS micros FROM usage_charge WHERE ${where} GROUP BY budget_scope ORDER BY sum(amount_micros) DESC, budget_scope NULLS LAST`,
      p,
    )
    const bt = await tx.query<Row>(
      `SELECT task_key, sum(amount_micros) AS micros, count(*)::int AS n FROM usage_charge WHERE ${where}
        GROUP BY task_key ORDER BY sum(amount_micros) DESC, task_key LIMIT 20`,
      p,
    )
    const x = tot.rows[0] ?? {}
    return {
      month: mr.month,
      totalMicros: num(x.total),
      model: num(x.model),
      thirdParty: num(x.third),
      retryMicros: num(x.retry),
      blockedMicros: num(x.blocked),
      byScope: bs.rows.map((y) => ({ scope: (y.budget_scope as string | null) ?? null, micros: num(y.micros) })),
      byTask: bt.rows.map((y) => ({ taskKey: y.task_key as string, micros: num(y.micros), count: num(y.n) })),
    }
  })
}

export interface UsageItem {
  id: string
  occurredAt: Date
  kind: string
  taskKey: string
  scope: string | null
  code: string | null
  provider: string | null
  model: string | null
  feeType: string | null
  unit: string | null
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  quantity: number
  isRetry: boolean
  isBlocked: boolean
  costMicros: number
  markupBps: number
  priceMicros: number
  fxRate: string | null
  amountMicros: number
  user: { id: string; name: string } | null
}

interface UsageFilter {
  month?: unknown
  kind?: unknown
  scope?: unknown
}

function usageWhere(opts: UsageFilter): { mr: ReturnType<typeof monthRange>; kind: string | null; scope: string | null } {
  const mr = monthRange(opts.month)
  let kind: string | null = null
  if (opts.kind !== undefined && opts.kind !== null && opts.kind !== '') {
    if (opts.kind !== 'MODEL' && opts.kind !== 'THIRD_PARTY') throw new AppError('invalid_input', 'unknown charge kind')
    kind = opts.kind
  }
  let sc: string | null = null
  if (opts.scope !== undefined && opts.scope !== null && opts.scope !== '') {
    if (typeof opts.scope !== 'string' || (opts.scope !== 'none' && !(BUDGET_SCOPES as readonly string[]).includes(opts.scope)))
      throw new AppError('invalid_input', 'unknown budget scope')
    sc = opts.scope
  }
  return { mr, kind, scope: sc }
}

const USAGE_SQL = `SELECT u.*, i.code, i.provider, i.model, i.fee_type, i.unit, ua.display_name AS user_name, w.currency AS wallet_currency
  FROM usage_charge u
  LEFT JOIN price_item i ON i.price_list_id = u.price_list_id AND i.id = u.price_item_id
  LEFT JOIN user_account ua ON ua.id = u.user_id
  LEFT JOIN wallet w ON w.tenant_id = u.tenant_id
 WHERE u.tenant_id = $1::uuid AND u.occurred_at >= $2::timestamptz AND u.occurred_at < $3::timestamptz
   AND ($4::text IS NULL OR u.charge_kind = $4::text)
   AND ($5::text IS NULL OR ($5::text = 'none' AND u.budget_scope IS NULL) OR u.budget_scope = $5::text)`

function usageItem(x: Row): UsageItem {
  return {
    id: x.id as string,
    occurredAt: toDate(x.occurred_at),
    kind: x.charge_kind as string,
    taskKey: x.task_key as string,
    scope: (x.budget_scope as string | null) ?? null,
    code: (x.code as string | null) ?? null,
    provider: (x.provider as string | null) ?? null,
    model: (x.model as string | null) ?? null,
    feeType: (x.fee_type as string | null) ?? null,
    unit: (x.unit as string | null) ?? null,
    inputTokens: num(x.input_tokens),
    outputTokens: num(x.output_tokens),
    cachedTokens: num(x.cached_tokens),
    quantity: num(x.quantity),
    isRetry: x.is_retry === true,
    isBlocked: x.is_blocked === true,
    costMicros: num(x.cost_micros),
    markupBps: num(x.markup_bps),
    priceMicros: num(x.price_micros),
    fxRate: x.fx_rate === null || x.fx_rate === undefined ? null : String(x.fx_rate),
    amountMicros: num(x.amount_micros),
    user: x.user_id ? { id: x.user_id as string, name: (x.user_name as string | null) ?? '' } : null,
  }
}

export async function listUsage(
  db: Db,
  session: AdminSessionLike,
  opts: UsageFilter & { page?: unknown; pageSize?: unknown } = {},
): Promise<{ items: UsageItem[]; total: number; page: number; pageSize: number }> {
  const f = usageWhere(opts)
  const pg = page(opts.page, opts.pageSize, 50, 200)
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const p = [session.tenantId, f.mr.start, f.mr.end, f.kind, f.scope]
    const c = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${USAGE_SQL}) q`, p)
    const r = await tx.query<Row>(`${USAGE_SQL} ORDER BY u.occurred_at DESC, u.id LIMIT $6::int OFFSET $7::int`, [...p, pg.pageSize, pg.offset])
    return { items: r.rows.map(usageItem), total: num(c.rows[0]?.n), page: pg.page, pageSize: pg.pageSize }
  })
}

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
  return s
}

function scaled(n: number, scale: number): string {
  const neg = n < 0
  const d = String(Math.abs(n)).padStart(scale + 1, '0')
  return `${neg ? '-' : ''}${d.slice(0, d.length - scale)}${scale ? `.${d.slice(d.length - scale)}` : ''}`
}

export const USAGE_CSV_HEADER =
  'occurred_at,kind,task,scope,code,provider,model,input_tokens,output_tokens,cached_tokens,quantity,retry,blocked,price_usd,fx_rate,amount,currency'

export async function exportUsageCsv(db: Db, session: AdminSessionLike, opts: { month?: unknown } = {}): Promise<string> {
  const f = usageWhere({ month: opts.month })
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const r = await tx.query<Row>(`${USAGE_SQL} ORDER BY u.occurred_at, u.id LIMIT 10000`, [session.tenantId, f.mr.start, f.mr.end, null, null])
    const lines = [USAGE_CSV_HEADER]
    for (const x of r.rows) {
      const it = usageItem(x)
      const cur = (x.wallet_currency as string) ?? (x.currency as string)
      lines.push(
        [
          it.occurredAt.toISOString(),
          it.kind,
          it.taskKey,
          it.scope,
          it.code,
          it.provider,
          it.model,
          it.inputTokens,
          it.outputTokens,
          it.cachedTokens,
          it.quantity,
          it.isRetry,
          it.isBlocked,
          scaled(it.priceMicros, 6),
          it.fxRate,
          scaled(it.amountMicros, 6),
          cur,
        ]
          .map(csvCell)
          .join(','),
      )
    }
    return `${lines.join('\n')}\n`
  })
}

// ---------------------------------------------------------------- 8、9 充值

export interface TopupItem {
  id: string
  method: string
  status: string
  amountMinor: number
  feeMinor: number
  creditedMicros: number | null
  bankReference: string | null
  hasSlip: boolean
  note: string | null
  isAuto: boolean
  createdAt: Date
  creditedAt: Date | null
  createdBy: { id: string; name: string } | null
}

export async function listTopups(
  db: Db,
  session: AdminSessionLike,
  opts: { page?: unknown; pageSize?: unknown } = {},
): Promise<{ items: TopupItem[]; total: number; page: number; pageSize: number }> {
  const pg = page(opts.page, opts.pageSize, 20, 100)
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const c = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM topup WHERE tenant_id = $1::uuid`, [session.tenantId])
    const r = await tx.query<Row>(
      `SELECT t.id, t.method, t.status, t.amount_minor, t.fee_minor, t.credited_micros, t.bank_reference, (t.slip_storage_key IS NOT NULL) AS has_slip,
              t.note, t.is_auto, t.created_at, t.credited_at, t.created_by, u.display_name AS created_name
         FROM topup t LEFT JOIN user_account u ON u.id = t.created_by
        WHERE t.tenant_id = $1::uuid ORDER BY t.created_at DESC, t.id LIMIT $2::int OFFSET $3::int`,
      [session.tenantId, pg.pageSize, pg.offset],
    )
    return {
      items: r.rows.map((x) => ({
        id: x.id as string,
        method: x.method as string,
        status: x.status as string,
        amountMinor: num(x.amount_minor),
        feeMinor: num(x.fee_minor),
        creditedMicros: numOrNull(x.credited_micros),
        bankReference: (x.bank_reference as string | null) ?? null,
        hasSlip: x.has_slip === true,
        note: (x.note as string | null) ?? null,
        isAuto: x.is_auto === true,
        createdAt: toDate(x.created_at),
        creditedAt: toDateOrNull(x.credited_at),
        createdBy: x.created_by ? { id: x.created_by as string, name: (x.created_name as string | null) ?? '' } : null,
      })),
      total: num(c.rows[0]?.n),
      page: pg.page,
      pageSize: pg.pageSize,
    }
  })
}

/** 10 美元等值的下限、100 万美元等值的上限（以钱包币种的最小货币单位计）；没有汇率时只给 null */
async function topupBounds(tx: Tx, currency: string): Promise<{ minMinor: number; maxMinor: number | null }> {
  const scale = 10 ** currencyExponent(currency)
  if (currency === 'USD') return { minMinor: 10 * scale, maxMinor: 1_000_000 * scale }
  const r = await tx.query<{ rate: string }>(`SELECT rate::text AS rate FROM fx_rate WHERE quote_currency = $1::text ORDER BY effective_date DESC LIMIT 1`, [
    currency,
  ])
  const rate = r.rows[0]?.rate
  if (!rate) return { minMinor: 1, maxMinor: null }
  // 汇率按 8 位小数转成整数再用 BigInt 算，避免 floor(1e6 × 4.10) = 4,099,999 这类浮点误差
  const R = BigInt(parseDecimal(rate, 8, 'fx rate'))
  const E8 = 100_000_000n
  const minMajor = (10n * R + E8 - 1n) / E8
  const maxMajor = (1_000_000n * R) / E8
  return { minMinor: safeInt(minMajor * BigInt(scale), 'min'), maxMinor: safeInt(maxMajor * BigInt(scale), 'max') }
}

export async function declareTransfer(db: Db, session: AdminSessionLike, input: { amount: unknown; note?: unknown }): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  let note: string | null = null
  if (input.note !== undefined && input.note !== null && input.note !== '') {
    if (typeof input.note !== 'string' || input.note.trim().length === 0 || input.note.length > 500)
      throw new AppError('invalid_input', 'note must be 1..500 characters')
    note = input.note.trim()
  }
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'write')
    // 锁住钱包行：同一租户的申报排队，“最多 5 笔待入账”的计数与插入之间不会被并发穿透
    const w = await requireWallet(tx, session.tenantId, true)
    const cur = w.currency as string
    const amount = minorOf(input.amount, cur, 'amount')
    const b = await topupBounds(tx, cur)
    if (amount < b.minMinor || amount === 0) throw new AppError('invalid_input', 'amount is below the minimum top-up (USD 10 equivalent)')
    if (b.maxMinor !== null && amount > b.maxMinor) throw new AppError('invalid_input', 'amount is above the maximum top-up')
    if (!Number.isSafeInteger(amount) || amount > 9_000_000_000_000) throw new AppError('invalid_input', 'amount is too large')
    const p = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM topup WHERE tenant_id = $1::uuid AND method = 'MANUAL' AND status = 'PENDING'`, [
      session.tenantId,
    ])
    if (num(p.rows[0]?.n) >= MAX_PENDING_TRANSFERS) throw new AppError('precondition_failed', `at most ${MAX_PENDING_TRANSFERS} pending transfers`)
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, note, created_by) VALUES ($1::uuid, $2::text, 'MANUAL', $3::bigint, $4::text, $5::uuid) RETURNING id`,
        [session.tenantId, cur, amount, note, session.userId],
      ),
    )
    const id = r.rows[0]?.id as string
    await audit(tx, session, 'topup.declare', 'topup', id, { currency: cur, amountMinor: amount })
    return id
  })
}

// ---------------------------------------------------------------- 10、11、12 退款

export interface RefundItem {
  id: string
  status: string
  requestedMicros: number
  approvedMicros: number | null
  feeMinor: number | null
  payoutMinor: number | null
  route: string | null
  reason: string | null
  decisionNote: string | null
  topupId: string | null
  createdAt: Date
  decidedAt: Date | null
  paidAt: Date | null
}

export async function listRefunds(db: Db, session: AdminSessionLike): Promise<RefundItem[]> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const r = await tx.query<Row>(
      `SELECT id, status, requested_micros, approved_micros, fee_minor, payout_minor, route, reason, decision_note, topup_id, created_at, decided_at, paid_at
         FROM refund_request WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({
      id: x.id as string,
      status: x.status as string,
      requestedMicros: num(x.requested_micros),
      approvedMicros: numOrNull(x.approved_micros),
      feeMinor: numOrNull(x.fee_minor),
      payoutMinor: numOrNull(x.payout_minor),
      route: (x.route as string | null) ?? null,
      reason: (x.reason as string | null) ?? null,
      decisionNote: (x.decision_note as string | null) ?? null,
      topupId: (x.topup_id as string | null) ?? null,
      createdAt: toDate(x.created_at),
      decidedAt: toDateOrNull(x.decided_at),
      paidAt: toDateOrNull(x.paid_at),
    }))
  })
}

export interface Refundable {
  availableMicros: number
  toppedUpMicros: number
  refundedMicros: number
  pendingMicros: number
  refundableMicros: number
}

async function refundableIn(tx: Tx, tenantId: string): Promise<Refundable> {
  const g = await tx.query<Row>(`SELECT available_micros FROM balance_gate WHERE tenant_id = $1::uuid`, [tenantId])
  const l = await tx.query<Row>(
    `SELECT coalesce(sum(l.amount_micros) FILTER (WHERE l.kind = 'TOPUP'), 0) AS topped,
            coalesce(-sum(l.amount_micros) FILTER (WHERE l.kind = 'REFUND'), 0) AS refunded
       FROM wallet_ledger l
      WHERE l.tenant_id = $1::uuid AND l.kind IN ('TOPUP', 'REFUND')
        AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)`,
    [tenantId],
  )
  const p = await tx.query<Row>(
    `SELECT coalesce(sum(requested_micros), 0) AS pending FROM refund_request WHERE tenant_id = $1::uuid AND status = 'REQUESTED'`,
    [tenantId],
  )
  const available = num(g.rows[0]?.available_micros)
  const topped = num(l.rows[0]?.topped)
  const refunded = num(l.rows[0]?.refunded)
  const pending = num(p.rows[0]?.pending)
  return {
    availableMicros: available,
    toppedUpMicros: topped,
    refundedMicros: refunded,
    pendingMicros: pending,
    refundableMicros: Math.max(0, Math.min(available, topped - refunded - pending)),
  }
}

export async function refundable(db: Db, session: AdminSessionLike): Promise<Refundable> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    return refundableIn(tx, session.tenantId)
  })
}

export async function requestRefund(db: Db, session: AdminSessionLike, input: { amount: unknown; reason?: unknown; topupId?: unknown }): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  let reason: string | null = null
  if (input.reason !== undefined && input.reason !== null && input.reason !== '') {
    if (typeof input.reason !== 'string' || input.reason.trim().length === 0 || input.reason.length > 1000)
      throw new AppError('invalid_input', 'reason must be 1..1000 characters')
    reason = input.reason.trim()
  }
  const topupId = input.topupId === undefined || input.topupId === null || input.topupId === '' ? null : assertUuid(input.topupId, 'topupId')
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'refund.create', 'write')
    const w = await requireWallet(tx, session.tenantId)
    const cur = w.currency as string
    const micros = microsOf(input.amount, cur, 'amount')
    if (micros <= 0) throw new AppError('invalid_input', 'amount must be positive')
    // 锁住余额闸：同一租户的两份申请在这里排队，后一份看得见前一份
    await tx.query(`SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE`, [session.tenantId])
    const open = await tx.query(`SELECT 1 FROM refund_request WHERE tenant_id = $1::uuid AND status = 'REQUESTED' LIMIT 1`, [session.tenantId])
    if ((open.rowCount ?? 0) > 0) throw new AppError('conflict', 'a refund request is already open')
    if (topupId) {
      const t = await tx.query(`SELECT 1 FROM topup WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'CREDITED'`, [session.tenantId, topupId])
      if ((t.rowCount ?? 0) === 0) throw new AppError('invalid_input', 'topupId must be a credited top-up of this tenant')
    }
    const rf = await refundableIn(tx, session.tenantId)
    if (micros > rf.refundableMicros) throw new AppError('precondition_failed', 'amount exceeds the refundable balance (compensation credit is not refundable)')
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO refund_request (tenant_id, currency, requested_micros, reason, topup_id, requested_by)
         VALUES ($1::uuid, $2::text, $3::bigint, $4::text, $5::uuid, $6::uuid) RETURNING id`,
        [session.tenantId, cur, micros, reason, topupId, session.userId],
      ),
    )
    const id = r.rows[0]?.id as string
    await audit(tx, session, 'refund.request', 'refund_request', id, { currency: cur, requestedMicros: micros, topupId })
    return id
  })
}

// ---------------------------------------------------------------- 13、14 预算

export interface BudgetSlot {
  scope: string
  period: string
  limitMicros: number | null
  usedMicros: number
  heldMicros: number
}

export async function getBudgets(db: Db, session: AdminSessionLike): Promise<BudgetSlot[]> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const t = session.tenantId
    const b = await tx.query<Row>(`SELECT scope, period, limit_micros FROM budget WHERE tenant_id = $1::uuid`, [t])
    const lim = new Map(b.rows.map((x) => [`${x.scope}/${x.period}`, num(x.limit_micros)]))
    const mr = monthRange()
    const td = todayRange()
    const u = await tx.query<Row>(
      `SELECT budget_scope,
              coalesce(sum(amount_micros) FILTER (WHERE occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz), 0) AS month,
              coalesce(sum(amount_micros) FILTER (WHERE occurred_at >= $4::timestamptz AND occurred_at < $5::timestamptz), 0) AS today
         FROM usage_charge WHERE tenant_id = $1::uuid AND occurred_at >= least($2::timestamptz, $4::timestamptz) GROUP BY budget_scope`,
      [t, mr.start, mr.end, td.start, td.end],
    )
    const h = await tx.query<Row>(
      `SELECT budget_scope,
              coalesce(sum(amount_micros) FILTER (WHERE created_at >= $2::timestamptz AND created_at < $3::timestamptz), 0) AS month,
              coalesce(sum(amount_micros) FILTER (WHERE created_at >= $4::timestamptz AND created_at < $5::timestamptz), 0) AS today
         FROM hold WHERE tenant_id = $1::uuid AND status = 'ACTIVE' GROUP BY budget_scope`,
      [t, mr.start, mr.end, td.start, td.end],
    )
    const pick = (rows: Row[], sc: string, period: string) => {
      const col = period === 'DAILY' ? 'today' : 'month'
      return rows.filter((x) => sc === 'TOTAL' || x.budget_scope === sc).reduce((s, x) => s + num(x[col]), 0)
    }
    return BUDGET_SLOTS.map(([sc, period]) => ({
      scope: sc,
      period,
      limitMicros: lim.has(`${sc}/${period}`) ? (lim.get(`${sc}/${period}`) as number) : null,
      usedMicros: pick(u.rows, sc, period),
      heldMicros: pick(h.rows, sc, period),
    }))
  })
}

export async function setBudget(db: Db, session: AdminSessionLike, input: { scope: unknown; period: unknown; limit: unknown }): Promise<void> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const slot = BUDGET_SLOTS.find(([s, p]) => s === input.scope && p === input.period)
  if (!slot) throw new AppError('invalid_input', 'unknown budget slot')
  const [sc, period] = slot
  await asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'write')
    const w = await requireWallet(tx, session.tenantId)
    const cur = w.currency as string
    const ex = await tx.query<Row>(`SELECT id, limit_micros FROM budget WHERE tenant_id = $1::uuid AND scope = $2::text AND period = $3::text FOR UPDATE`, [
      session.tenantId,
      sc,
      period,
    ])
    const row = ex.rows[0]
    if (input.limit === null) {
      if (!row) throw new AppError('invalid_transition', 'budget not set')
      await guard(() => tx.query(`DELETE FROM budget WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, row.id]))
      await audit(tx, session, 'budget.clear', 'budget', row.id as string, { scope: sc, period })
      return
    }
    const micros = settingMicros(input.limit, cur, 'limit')
    if (row && num(row.limit_micros) === micros) throw new AppError('invalid_transition', 'limit unchanged')
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by) VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::bigint, $6::uuid)
         ON CONFLICT (tenant_id, scope, period) DO UPDATE SET limit_micros = EXCLUDED.limit_micros, updated_by = EXCLUDED.updated_by RETURNING id`,
        [session.tenantId, cur, sc, period, micros, session.userId],
      ),
    )
    await audit(tx, session, 'budget.set', 'budget', r.rows[0]?.id ?? null, {
      scope: sc,
      period,
      fromMicros: row ? num(row.limit_micros) : null,
      toMicros: micros,
    })
  })
}

// ---------------------------------------------------------------- 15、16 价目表与发票

export interface PriceItemView {
  kind: string
  code: string
  unit: string
  provider: string | null
  model: string | null
  dataRegion: string | null
  feeType: string | null
  inputCostPerMtokMicros: number | null
  outputCostPerMtokMicros: number | null
  cachedCostPerMtokMicros: number | null
  inputPricePerMtokMicros: number | null
  outputPricePerMtokMicros: number | null
  cachedPricePerMtokMicros: number | null
  unitCostMicros: number | null
  unitPriceMicros: number | null
}

export async function getPriceList(
  db: Db,
  session: AdminSessionLike,
): Promise<{
  version: number
  markupBps: number
  effectiveFrom: Date
  changeNote: string | null
  items: PriceItemView[]
  upcoming: { version: number; effectiveFrom: Date; containsIncrease: boolean; changeNote: string | null } | null
} | null> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const l = await tx.query<Row>(`SELECT * FROM price_list WHERE id = a5_price_list_in_effect(now())`)
    const pl = l.rows[0]
    if (!pl) return null
    const it = await tx.query<Row>(`SELECT * FROM price_item WHERE price_list_id = $1::uuid ORDER BY kind, provider NULLS LAST, code`, [pl.id])
    const up = await tx.query<Row>(
      `SELECT version, effective_from, contains_increase, change_note FROM price_list
        WHERE status = 'PUBLISHED' AND effective_from > now() ORDER BY effective_from, version LIMIT 1`,
    )
    const u = up.rows[0]
    return {
      version: num(pl.version),
      markupBps: num(pl.markup_bps),
      effectiveFrom: toDate(pl.effective_from),
      changeNote: (pl.change_note as string | null) ?? null,
      items: it.rows.map((x) => ({
        kind: x.kind as string,
        code: x.code as string,
        unit: x.unit as string,
        provider: (x.provider as string | null) ?? null,
        model: (x.model as string | null) ?? null,
        dataRegion: (x.data_region as string | null) ?? null,
        feeType: (x.fee_type as string | null) ?? null,
        inputCostPerMtokMicros: numOrNull(x.input_cost_per_mtok_micros),
        outputCostPerMtokMicros: numOrNull(x.output_cost_per_mtok_micros),
        cachedCostPerMtokMicros: numOrNull(x.cached_cost_per_mtok_micros),
        inputPricePerMtokMicros: numOrNull(x.input_price_per_mtok_micros),
        outputPricePerMtokMicros: numOrNull(x.output_price_per_mtok_micros),
        cachedPricePerMtokMicros: numOrNull(x.cached_price_per_mtok_micros),
        unitCostMicros: numOrNull(x.unit_cost_micros),
        unitPriceMicros: numOrNull(x.unit_price_micros),
      })),
      upcoming: u
        ? {
            version: num(u.version),
            effectiveFrom: toDate(u.effective_from),
            containsIncrease: u.contains_increase === true,
            changeNote: (u.change_note as string | null) ?? null,
          }
        : null,
    }
  })
}

export interface InvoiceItem {
  id: string
  docType: string
  number: string
  currency: string
  totalMinor: number
  taxMinor: number
  issuedAt: Date
  periodStart: string | null
  periodEnd: string | null
  topupId: string | null
  hasFile: boolean
  voided: boolean
}

export async function listInvoices(db: Db, session: AdminSessionLike): Promise<InvoiceItem[]> {
  return asMember(db, session, async (tx) => {
    await scope(tx, session, 'wallet.manage', 'read')
    const r = await tx.query<Row>(
      `SELECT id, doc_type, number, currency, total_minor, tax_minor, issued_at, period_start, period_end, topup_id, (file_storage_key IS NOT NULL) AS has_file, voided_at
         FROM invoice_ref WHERE tenant_id = $1::uuid ORDER BY issued_at DESC, id`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({
      id: x.id as string,
      docType: x.doc_type as string,
      number: x.number as string,
      currency: x.currency as string,
      totalMinor: num(x.total_minor),
      taxMinor: num(x.tax_minor),
      issuedAt: toDate(x.issued_at),
      periodStart: dateOnly(x.period_start),
      periodEnd: dateOnly(x.period_end),
      topupId: (x.topup_id as string | null) ?? null,
      hasFile: x.has_file === true,
      voided: x.voided_at !== null && x.voided_at !== undefined,
    }))
  })
}
