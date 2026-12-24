// 运营台 /referrals 纯模型（服务端与测试共用，不声明 use client）：
// 所有者 2026-12-18 决定（ADR-0009 / R-146）：返利比例是平台级、只增不改的万分比，基数是被推荐方实际消耗的平台加价部分。

export type ReferralsStatus = 'saved' | 'invalid' | 'forbidden' | 'unavailable'

const STATUSES: ReadonlySet<string> = new Set<ReferralsStatus>(['saved', 'invalid', 'forbidden', 'unavailable'])
const PERCENT_RE = /^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/
const WRITE_ROLES: ReadonlySet<string> = new Set(['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPS_SUPER_ADMIN'])
const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set(['JPY', 'VND'])

export interface OpsReferrerShareSummary {
  readonly referrerRef: string
  readonly referrerName: string
  readonly referralCode: string | null
  readonly referredCount: number
  readonly walletCurrency: string | null
  readonly accruedUsdMicros: string
  readonly paidUsdMicros: string
  readonly pendingUsdMicros: string
  readonly accruedWalletMicros: string | null
  readonly paidWalletMicros: string | null
  readonly pendingWalletMicros: string | null
  readonly pendingFxEffectiveDate: string | null
}

export interface OpsReferralPayoutItem {
  readonly payoutRef: string
  readonly referrerName: string
  readonly currency: string
  readonly amountUsdMicros: string
  readonly amountMicros: string
  readonly fxRate: string | null
  readonly fxEffectiveDate: string | null
  readonly fxSource: string | null
  readonly createdAtIso: string
}

export type ShareRateFormResult =
  | { readonly ok: true; readonly shareBps: number; readonly effectiveFrom: string | null; readonly reason: string }
  | { readonly ok: false; readonly errors: { readonly percent: boolean; readonly reason: boolean; readonly effectiveFrom: boolean } }

function text(form: FormData, key: string): string {
  const v = form.get(key)
  return typeof v === 'string' ? v.trim() : ''
}

/** 生效时间：datetime-local 无时区，一律按 UTC 解释；留空为立即生效 */
function parseEffectiveFrom(raw: string): { ok: true; value: string | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null }
  const m = LOCAL_DATETIME_RE.exec(raw)
  if (!m) return { ok: false }
  const [, y, mo, d, hh, mi, ss] = m
  const t = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mi), Number(ss ?? '0')))
  if (Number.isNaN(t.getTime()) || t.getUTCMonth() !== Number(mo) - 1 || t.getUTCDate() !== Number(d)) return { ok: false }
  return { ok: true, value: t.toISOString() }
}

/** 解析调整表单：百分比最多两位小数、0–100 → 万分比；原因 4–500 字 */
export function parseShareRateForm(formData: FormData): ShareRateFormResult {
  const percentRaw = text(formData, 'percent')
  const reason = text(formData, 'reason')
  const effective = parseEffectiveFrom(text(formData, 'effectiveFrom'))
  const percentOk = PERCENT_RE.test(percentRaw)
  const reasonOk = reason.length >= 4 && reason.length <= 500
  if (!percentOk || !reasonOk || !effective.ok) {
    return { ok: false, errors: { percent: !percentOk, reason: !reasonOk, effectiveFrom: !effective.ok } }
  }
  const [whole = '0', frac = ''] = percentRaw.split('.')
  const shareBps = Number(whole) * 100 + Number(frac.padEnd(2, '0'))
  return { ok: true, shareBps, effectiveFrom: effective.value, reason }
}

export function canWriteReferralShareRate(role: string | null | undefined): boolean {
  return typeof role === 'string' && WRITE_ROLES.has(role)
}

export function resolveReferralsStatus(raw: string | string[] | undefined): ReferralsStatus | null {
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && STATUSES.has(v) ? (v as ReferralsStatus) : null
}

export function normalizeMerchantFilter(raw: string | string[] | undefined): string {
  const v = Array.isArray(raw) ? raw[0] : raw
  if (typeof v !== 'string') return ''
  return v.trim().slice(0, 120)
}

function parseMicrosBigInt(micros: string): bigint {
  try {
    return BigInt(micros)
  } catch {
    return 0n
  }
}

function groupDigits(raw: string): string {
  return raw.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 美元 micros → "$1.23"（按分向下取整，千分位） */
export function formatUsdMicros(micros: string): string {
  const n = parseMicrosBigInt(micros)
  const negative = n < 0n
  const cents = (negative ? -n : n) / 10_000n
  const dollars = groupDigits((cents / 100n).toString())
  const rest = (cents % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}$${dollars}.${rest}`
}

/** 整数 micros 千分位格式化（用于精确展示美元 micros） */
export function formatExactMicrosCount(micros: string): string {
  const n = parseMicrosBigInt(micros)
  const negative = n < 0n
  const abs = (negative ? -n : n).toString()
  return `${negative ? '-' : ''}${groupDigits(abs)}`
}

/** 钱包币种 micros → "USD 1.23" / "MYR 5.48" / "VND 25,000"（按最小货币单位向下取整） */
export function formatWalletCurrencyMicros(micros: string, currency: string): string {
  const code = currency.trim().toUpperCase() || 'USD'
  if (code === 'USD') return formatUsdMicros(micros)
  const n = parseMicrosBigInt(micros)
  const negative = n < 0n
  const abs = negative ? -n : n
  const sign = negative ? '-' : ''
  if (ZERO_DECIMAL_CURRENCIES.has(code)) {
    const units = abs / 1_000_000n
    return `${sign}${code} ${groupDigits(units.toString())}`
  }
  const minor = abs / 10_000n
  const major = groupDigits((minor / 100n).toString())
  const rest = (minor % 100n).toString().padStart(2, '0')
  return `${sign}${code} ${major}.${rest}`
}

export function trimDecimalRate(rate: string): string {
  const trimmed = rate.trim()
  if (!trimmed.includes('.')) return trimmed
  return trimmed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')
}

/** 格式化单笔返利发放所使用的参考汇率版本 */
export function formatPayoutFxVersion(input: {
  readonly currency: string
  readonly fxRate: string | null
  readonly fxEffectiveDate: string | null
  readonly fxSource: string | null
  readonly usdDirectLabel: string
}): string {
  const code = input.currency.trim().toUpperCase() || 'USD'
  if (code === 'USD' || !input.fxRate) return input.usdDirectLabel
  const cleanRate = trimDecimalRate(input.fxRate)
  const datePrefix = input.fxEffectiveDate ? `${input.fxEffectiveDate} · ` : ''
  const sourceSuffix = input.fxSource ? ` (${input.fxSource})` : ''
  return `${datePrefix}1 USD = ${cleanRate} ${code}${sourceSuffix}`
}

/** 纯函数按商户名或推荐码筛选推荐关系 */
export function filterReferralsByMerchant<
  T extends {
    readonly referrerName: string
    readonly referredName: string
    readonly code: string
  },
>(items: readonly T[], merchantQuery: string): T[] {
  const q = merchantQuery.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter(
    (item) => item.referrerName.toLowerCase().includes(q) || item.referredName.toLowerCase().includes(q) || item.code.toLowerCase().includes(q),
  )
}

/** 万分比 → 百分比文本（去掉多余小数） */
export function formatBpsAsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100)
  const frac = String(Math.abs(bps % 100))
    .padStart(2, '0')
    .replace(/0+$/, '')
  return frac ? `${whole}.${frac}%` : `${whole}%`
}
