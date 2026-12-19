// 运营台 /referrals 纯模型（服务端与测试共用，不声明 use client）：
// 所有者 2026-12-18 决定（ADR-0009 / R-146）：返利比例是平台级、只增不改的万分比，基数是被推荐方实际消耗的平台加价部分。

export type ReferralsStatus = 'saved' | 'invalid' | 'forbidden' | 'unavailable'

const STATUSES: ReadonlySet<string> = new Set<ReferralsStatus>(['saved', 'invalid', 'forbidden', 'unavailable'])
const PERCENT_RE = /^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/
const WRITE_ROLES: ReadonlySet<string> = new Set(['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPS_SUPER_ADMIN'])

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
export function parseShareRateForm(form: FormData): ShareRateFormResult {
  const percentRaw = text(form, 'percent')
  const reason = text(form, 'reason')
  const effective = parseEffectiveFrom(text(form, 'effectiveFrom'))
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

/** 美元 micros → "$1.23"（按分向下取整，千分位） */
export function formatUsdMicros(micros: string): string {
  let n: bigint
  try {
    n = BigInt(micros)
  } catch {
    n = 0n
  }
  const negative = n < 0n
  const cents = (negative ? -n : n) / 10_000n
  const dollars = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const rest = (cents % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}$${dollars}.${rest}`
}

/** 万分比 → 百分比文本（去掉多余小数） */
export function formatBpsAsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100)
  const frac = String(Math.abs(bps % 100))
    .padStart(2, '0')
    .replace(/0+$/, '')
  return frac ? `${whole}.${frac}%` : `${whole}%`
}
