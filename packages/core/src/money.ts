// 金额。两条规矩（数据库设计规则，共用规范 §4）：
//   1. 一律是“整数 + 币种”，不用浮点做金额运算。
//   2. 真金白银经过支付机构的金额（报价、收款、充值、退款）用最小货币单位（美元是分，越南盾是盾）。
// 第三条是本项目定的（ADR-0006）：模型用量的成本和钱包流水用“币种的百万分之一”为单位，叫 micros。
//   单次模型调用常常不足一分钱，按分取整会多扣；验收要求同一笔消耗折回美元相差不超过一个最小货币单位。
//
// 应用层用 number 存这些整数，并处处断言它是安全整数（|n| ≤ 2^53-1）：
//   单个钱包、单笔交易远在这个范围之内（9×10^15 micros = 90 亿个货币单位）；
//   全平台的汇总在 SQL 里算（bigint / numeric），不在应用层累加。

import { AppError } from './errors.ts'

export const MICROS_PER_UNIT = 1_000_000

/** 钱包首批开放的五种币种（A5-05，决策 69） */
export const WALLET_CURRENCIES = ['USD', 'MYR', 'SGD', 'VND', 'CNY'] as const
export type WalletCurrency = (typeof WALLET_CURRENCIES)[number]
export const isWalletCurrency = (v: unknown): v is WalletCurrency => typeof v === 'string' && (WALLET_CURRENCIES as readonly string[]).includes(v)

/** 最小货币单位的小数位数（ISO 4217）。表里没有的按 2 位。 */
const EXPONENT: Record<string, number> = {
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
}

export const isCurrencyCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{3}$/.test(v)

export function currencyExponent(currency: string): number {
  assertCurrency(currency)
  return EXPONENT[currency] ?? 2
}

function assertCurrency(currency: string): void {
  if (!isCurrencyCode(currency)) throw new AppError('invalid_input', `invalid currency code: ${String(currency)}`)
}

/** 断言是安全整数并原样返回；从数据库的 bigint 字符串转过来时也用它 */
export function safeInt(v: number | string | bigint, what = 'amount'): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (typeof v === 'string' && !/^-?\d+$/.test(v.trim())) throw new AppError('invalid_input', `${what} is not an integer: ${v}`)
  if (!Number.isSafeInteger(n)) throw new AppError('invalid_input', `${what} is not a safe integer: ${String(v)}`)
  return n === 0 ? 0 : n // 把 -0 归一成 0
}

/** 最小货币单位的金额 */
export interface Money {
  readonly amount: number
  readonly currency: string
}

export function money(amount: number | string | bigint, currency: string): Money {
  assertCurrency(currency)
  return Object.freeze({ amount: safeInt(amount), currency })
}

export const zero = (currency: string): Money => money(0, currency)

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new AppError('invalid_input', `currency mismatch: ${a.currency} vs ${b.currency}`)
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b)
  return money(safeInt(a.amount + b.amount), a.currency)
}
export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b)
  return money(safeInt(a.amount - b.amount), a.currency)
}
export function compare(a: Money, b: Money): number {
  sameCurrency(a, b)
  return a.amount === b.amount ? 0 : a.amount < b.amount ? -1 : 1
}
export function sum(items: readonly Money[], currency: string): Money {
  let total = zero(currency)
  for (const m of items) total = add(total, m)
  return total
}
export const isZero = (m: Money): boolean => m.amount === 0
export const isNegative = (m: Money): boolean => m.amount < 0

export type Rounding = 'half_up' | 'half_even' | 'up' | 'down'

/**
 * 整数乘以一个分数再取整：n × num ÷ den。全程用 BigInt，不经过浮点。
 * up / down 指远离零 / 朝向零。
 */
export function mulDiv(n: number, num: number | bigint, den: number | bigint, rounding: Rounding = 'half_up'): number {
  const N = BigInt(safeInt(n))
  const A = BigInt(num)
  const B = BigInt(den)
  if (B === 0n) throw new AppError('invalid_input', 'division by zero')
  let p = N * A
  let d = B
  if (d < 0n) {
    p = -p
    d = -d
  }
  const neg = p < 0n
  const abs = neg ? -p : p
  let q = abs / d
  const r = abs % d
  if (r !== 0n) {
    const twice = r * 2n
    if (rounding === 'up') q += 1n
    else if (rounding === 'half_up' && twice >= d) q += 1n
    else if (rounding === 'half_even' && (twice > d || (twice === d && q % 2n === 1n))) q += 1n
  }
  return safeInt(neg ? -q : q)
}

/** 把十进制字符串严格解析成“值 × 10^scale”的整数；小数位超过 scale 就拒绝，不悄悄截断 */
export function parseDecimal(text: string, scale: number, what = 'amount'): number {
  const s = text.trim()
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) throw new AppError('invalid_input', `${what} is not a decimal number: ${text}`)
  const frac = m[3] ?? ''
  if (frac.length > scale) throw new AppError('invalid_input', `${what} has more than ${scale} decimal places: ${text}`)
  const digits = `${m[2]}${frac.padEnd(scale, '0')}`
  return safeInt(`${m[1]}${digits.replace(/^0+(?=\d)/, '')}`, what)
}

function formatScaled(n: number, scale: number): string {
  const neg = n < 0
  const digits = String(Math.abs(n)).padStart(scale + 1, '0')
  const head = digits.slice(0, digits.length - scale)
  const tail = scale > 0 ? `.${digits.slice(digits.length - scale)}` : ''
  return `${neg ? '-' : ''}${head}${tail}`
}

/** "12.34" 美元 → 1234 分；"1500" 越南盾 → 1500 */
export function fromMajor(major: string, currency: string): Money {
  return money(parseDecimal(major, currencyExponent(currency)), currency)
}

/** 1234 分 → "12.34"。给接口、导出、对账用；给人看的用 formatMoney。 */
export function toMajorString(m: Money): string {
  return formatScaled(m.amount, currencyExponent(m.currency))
}

/** 按语言习惯格式化，带币种符号 */
export function formatMoney(m: Money, locale: string): string {
  const exp = currencyExponent(m.currency)
  return new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, minimumFractionDigits: exp, maximumFractionDigits: exp }).format(
    Number(toMajorString(m)),
  )
}

// ---------------------------------------------------------------- micros

/** 最小货币单位 → micros（精确，不会丢位） */
export function toMicros(m: Money): number {
  return safeInt(BigInt(m.amount) * BigInt(MICROS_PER_UNIT / 10 ** currencyExponent(m.currency)), 'micros')
}

/** micros → 最小货币单位。必须说明怎么取整：向商户收钱用 up，给商户退钱用 down。 */
export function microsToMoney(micros: number, currency: string, rounding: Rounding): Money {
  return money(mulDiv(micros, 1, MICROS_PER_UNIT / 10 ** currencyExponent(currency), rounding), currency)
}

/** "0.66" → 660000 micros */
export const microsFromMajor = (major: string): number => parseDecimal(major, 6, 'micros')
/** 660000 micros → "0.660000" */
export const microsToMajorString = (micros: number): string => formatScaled(safeInt(micros, 'micros'), 6)

/**
 * 加价（A5-03）：商户价 = 原价 ×（1 + 加价率）。加价率用万分比表示，30% 是 3000；结果向上取整到 1 micro。
 * 全平台统一，可在 20% 到 50% 之间调（决策 26、65）。
 */
export const MARKUP_BPS_DEFAULT = 3000
export const MARKUP_BPS_MIN = 2000
export const MARKUP_BPS_MAX = 5000

export function applyMarkup(costMicros: number, markupBps: number = MARKUP_BPS_DEFAULT): number {
  if (!Number.isInteger(markupBps) || markupBps < MARKUP_BPS_MIN || markupBps > MARKUP_BPS_MAX) {
    throw new AppError('invalid_input', `markup must be between ${MARKUP_BPS_MIN} and ${MARKUP_BPS_MAX} bps`)
  }
  if (safeInt(costMicros) < 0) throw new AppError('invalid_input', 'cost must not be negative')
  return mulDiv(costMicros, 10_000 + markupBps, 10_000, 'up')
}

/**
 * 汇率（A5-21）：价目以美元定价，扣费时按当日参考汇率折成钱包币种。
 * rate 是“1 个 base 等于多少个 quote”的十进制字符串，最多 8 位小数；每笔消耗记下所用汇率的版本。
 */
export interface FxRate {
  base: string
  quote: string
  rate: string
  /** 汇率表的版本，一般是生效日期 */
  version: string
}

const FX_SCALE = 8

/** 把 base 币种的 micros 折成 quote 币种的 micros。同币种时原样返回。 */
export function convertMicros(micros: number, from: string, to: string, fx: FxRate | null, rounding: Rounding = 'half_up'): number {
  assertCurrency(from)
  assertCurrency(to)
  if (from === to) return safeInt(micros, 'micros')
  if (!fx) throw new AppError('precondition_failed', `no fx rate for ${from} → ${to}`)
  const scaled = parseDecimal(fx.rate, FX_SCALE, 'fx rate')
  if (scaled <= 0) throw new AppError('invalid_input', 'fx rate must be positive')
  if (fx.base === from && fx.quote === to) return mulDiv(micros, scaled, 10 ** FX_SCALE, rounding)
  if (fx.base === to && fx.quote === from) return mulDiv(micros, 10 ** FX_SCALE, scaled, rounding)
  throw new AppError('invalid_input', `fx rate ${fx.base}/${fx.quote} does not cover ${from} → ${to}`)
}

/**
 * 模型调用的成本（A5-02）：token 数 × 每百万 token 的价格。价格单位是 micros / 百万 token。
 * 输入、输出、缓存分列；各项分别向上取整到 1 micro。
 */
export function tokenCostMicros(tokens: number, pricePerMillionMicros: number): number {
  if (safeInt(tokens, 'tokens') < 0 || safeInt(pricePerMillionMicros, 'price') < 0) throw new AppError('invalid_input', 'tokens and price must not be negative')
  return mulDiv(tokens, pricePerMillionMicros, 1_000_000, 'up')
}
