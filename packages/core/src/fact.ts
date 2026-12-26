// 事实的值、事实引用，以及“引用的事实是否都已确认且未过期”的校验（B2-01、B2-12、C1-03）。
// 这里全是纯函数：读写事实表在事实账本模块里，渲染在站点模块里，都调用这里。

import { z } from 'zod'
import { AppError } from './errors.ts'
import { factMachine } from './state-machines.ts'

export const FACT_SUBJECT_TYPES = ['COMPANY', 'BRAND', 'PRODUCT', 'VARIANT', 'CERTIFICATE', 'CASE', 'FACTORY'] as const
export type FactSubjectType = (typeof FACT_SUBJECT_TYPES)[number]

/** 来源类型（B2-02）：商户录入、从文件抽取、从旧站导入、由其他事实换算 */
export const FACT_ORIGINS = ['OWNER_INPUT', 'EXTRACTED', 'IMPORTED', 'DERIVED'] as const
export type FactOrigin = (typeof FACT_ORIGINS)[number]

/** 风险等级（B2-04）。高风险事实必须有证据并通过一致性检查才能确认（B2-05）。 */
export const FACT_RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const
export type FactRiskLevel = (typeof FACT_RISK_LEVELS)[number]

export const FACT_STATUSES = factMachine.states
export type FactStatus = (typeof FACT_STATUSES)[number]

const finite = z.number().refine((n) => Number.isFinite(n), 'must be a finite number')
const unit = z.string().min(1).max(32)

const isRealDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
export const isoDateSchema = z.string().refine(isRealDate, 'must be a real calendar date in YYYY-MM-DD')

/**
 * 带类型的值（B2-01）：文本、数值加单位、范围、枚举、日期、布尔、列表。
 * 存在 fact.value（jsonb）里；t 是类型标签，没有标签的值一律不认。
 */
export const factValueSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('text'), text: z.string().min(1).max(4000), lang: z.string().min(2).max(12).optional() }),
  z.strictObject({ t: z.literal('number'), n: finite, unit: unit.optional() }),
  z.strictObject({ t: z.literal('range'), min: finite.optional(), max: finite.optional(), unit: unit.optional() }),
  z.strictObject({ t: z.literal('enum'), code: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/) }),
  z.strictObject({ t: z.literal('date'), date: isoDateSchema }),
  z.strictObject({ t: z.literal('boolean'), b: z.boolean() }),
  z.strictObject({
    t: z.literal('list'),
    items: z
      .array(z.union([z.string().min(1).max(400), finite]))
      .min(1)
      .max(200),
  }),
])
export type FactValue = z.infer<typeof factValueSchema>

/** 解析并校验一个事实值；范围要求至少有一端，且下限不大于上限 */
export function parseFactValue(input: unknown): FactValue {
  const r = factValueSchema.safeParse(input)
  if (!r.success) throw new AppError('validation_failed', 'invalid fact value', { issues: r.error.issues })
  const v = r.data
  if (v.t === 'range') {
    if (v.min === undefined && v.max === undefined) throw new AppError('validation_failed', 'range needs min or max')
    if (v.min !== undefined && v.max !== undefined && v.min > v.max) throw new AppError('validation_failed', 'range min must not exceed max')
  }
  return v
}

// ---------------------------------------------------------------- 事实引用

/** 对外内容里的参数、证书、数字不直接写值，写成对一条事实的引用：{"$fact": "<事实编号>"} */
export const FACT_REF_KEY = '$fact'
export const factRefSchema = z.strictObject({ $fact: z.uuid() })
export type FactRef = z.infer<typeof factRefSchema>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isFactRef(v: unknown): v is FactRef {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const keys = Object.keys(v)
  return keys.length === 1 && keys[0] === FACT_REF_KEY && typeof (v as FactRef).$fact === 'string' && UUID_RE.test((v as FactRef).$fact)
}

export const factRef = (factId: string): FactRef => {
  if (!UUID_RE.test(factId)) throw new AppError('invalid_input', 'fact id must be a uuid')
  return { $fact: factId.toLowerCase() }
}

export interface FactRefLocation {
  /** RFC 6901 JSON Pointer，相对于传入的根 */
  pointer: string
  factId: string
}

export interface FactRefScan {
  refs: FactRefLocation[]
  /** 带 $fact 键但形状不对的对象（多了别的键，或编号不是 uuid）：一律当作错误，不当作普通数据放过 */
  malformed: string[]
}

const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1')

/**
 * 深度遍历任意 JSON，找出全部事实引用及其位置（按文档顺序）。
 * 内容可能来自模型或导入器，不能信任它的形状：这里用显式的栈而不是递归，嵌套再深也不会把调用栈撑爆。
 */
export function scanFactRefs(root: unknown): FactRefScan {
  const out: FactRefScan = { refs: [], malformed: [] }
  // 栈里放两种帧：进入某个节点，以及离开某个对象（离开时把它从“当前路径”上拿掉）。
  // 从 JSON 解析出来的内容不会有环；进程内直接传进来的对象可能有。只有真正的环（对象出现在自己的祖先里）记为畸形并不再深入，
  // 否则这个循环永远停不下来；同一个对象被两处共用但不成环（例如迁移函数把同一个引用复制到两个属性），两处都照常扫描（裁定 R-033）。
  type Frame = { node: unknown; pointer: string } | { leave: object }
  const stack: Frame[] = [{ node: root, pointer: '' }]
  const onPath = new Set<object>()
  while (stack.length > 0) {
    const frame = stack.pop() as Frame
    if ('leave' in frame) {
      onPath.delete(frame.leave)
      continue
    }
    const { node, pointer } = frame
    if (node === null || typeof node !== 'object') continue
    if (onPath.has(node)) {
      out.malformed.push(pointer)
      continue
    }
    onPath.add(node)
    stack.push({ leave: node })
    if (Array.isArray(node)) {
      // 倒着压栈，弹出来就是正序
      for (let i = node.length - 1; i >= 0; i--) stack.push({ node: node[i], pointer: `${pointer}/${i}` })
      continue
    }
    if (Object.hasOwn(node, FACT_REF_KEY)) {
      if (isFactRef(node)) out.refs.push({ pointer, factId: node.$fact.toLowerCase() })
      else out.malformed.push(pointer)
      continue
    }
    const entries = Object.entries(node)
    for (let i = entries.length - 1; i >= 0; i--) {
      const [k, v] = entries[i] as [string, unknown]
      stack.push({ node: v, pointer: `${pointer}/${escapePointer(k)}` })
    }
  }
  return out
}

/** 允许的最大嵌套层数。正常的页面、帖子、报价远用不到这么深；超过的一律当作恶意或损坏的数据。 */
export const MAX_CONTENT_DEPTH = 64

/** JSON 的嵌套层数是否在限度之内（不递归） */
export function withinDepth(root: unknown, max: number = MAX_CONTENT_DEPTH): boolean {
  const stack: [unknown, number][] = [[root, 0]]
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number]
    if (node === null || typeof node !== 'object') continue
    if (depth >= max) return false
    for (const v of Array.isArray(node) ? node : Object.values(node)) stack.push([v, depth + 1])
  }
  return true
}

/** 校验时需要的事实信息 */
export interface FactState {
  status: FactStatus
  /** YYYY-MM-DD；空表示不会过期 */
  valid_until: string | null
}

/** invalid_validity：事实的有效期不是真实存在的 YYYY-MM-DD，看不出过没过期（数据损坏），按不可用处理 */
export type FactRefProblemReason = 'malformed' | 'missing' | 'not_confirmed' | 'expired' | 'invalid_validity'
export interface FactRefProblem {
  pointer: string
  factId: string | null
  reason: FactRefProblemReason
}

/**
 * 这条事实今天能不能对外用：已确认，且没到期。
 * - valid_until 是到期日：B2-10“到期当天事实转为已过期”，所以到期当天起就不能用（today < valid_until 才算有效）。
 * - 失败关闭：today 或 valid_until 不是真实存在的 YYYY-MM-DD 日期时，看不出过没过期，一律判不可用。
 */
export function isFactUsable(fact: FactState, today: string): boolean {
  if (fact.status !== 'CONFIRMED') return false
  if (typeof today !== 'string' || !isRealDate(today)) return false
  if (fact.valid_until === null) return true
  if (typeof fact.valid_until !== 'string' || !isRealDate(fact.valid_until)) return false
  return today < fact.valid_until
}

/**
 * 发布前校验（B2-12）：内容里的每个事实引用都必须指向已确认且未过期的事实。
 * 返回空数组才算通过。facts 里只应放当前租户的事实——查不到的一律算 missing。
 */
export function checkFactRefs(content: unknown, facts: ReadonlyMap<string, FactState>, today: string): FactRefProblem[] {
  if (!isRealDate(today)) throw new AppError('invalid_input', 'today must be YYYY-MM-DD')
  const scan = scanFactRefs(content)
  const problems: FactRefProblem[] = scan.malformed.map((pointer) => ({ pointer, factId: null, reason: 'malformed' as const }))
  for (const ref of scan.refs) {
    const f = facts.get(ref.factId)
    if (!f) problems.push({ ...ref, reason: 'missing' })
    else if (f.status !== 'CONFIRMED') problems.push({ ...ref, reason: f.status === 'EXPIRED' ? 'expired' : 'not_confirmed' })
    else if (f.valid_until !== null && (typeof f.valid_until !== 'string' || !isRealDate(f.valid_until))) problems.push({ ...ref, reason: 'invalid_validity' })
    else if (!isFactUsable(f, today)) problems.push({ ...ref, reason: 'expired' })
  }
  return problems
}

// ---------------------------------------------------------------- 格式化与替换

const YES_NO: Record<string, [string, string]> = {
  en: ['Yes', 'No'],
  vi: ['Có', 'Không'],
  ms: ['Ya', 'Tidak'],
  th: ['ใช่', 'ไม่ใช่'],
  id: ['Ya', 'Tidak'],
  ar: ['نعم', 'لا'],
  es: ['Sí', 'No'],
  fr: ['Oui', 'Non'],
  de: ['Ja', 'Nein'],
  ru: ['Да', 'Нет'],
  pt: ['Sim', 'Não'],
  ja: ['はい', 'いいえ'],
  ko: ['예', '아니요'],
  zh: ['是', '否'],
}
const LIST_SEPARATOR: Record<string, string> = { zh: '、', ja: '、', ar: '، ' }
const baseOf = (locale: string): string => locale.split('-')[0]?.toLowerCase() ?? 'en'

export interface FormatFactOptions {
  /** 枚举值的显示文字：代码 → 这门语言下的叫法（来自行业包）。没有就原样显示代码。 */
  enumLabels?: Readonly<Record<string, string>>
  /** 事实的属性名。用来认出年份（founded_year 等）：年份不是数量，不加千分位。 */
  attributeKey?: string
}

const CALENDAR_YEAR_KEY = /(^|_)(founded|established|founding|incorporated|registered)_year$/

/**
 * 把数写成不带指数的十进制字符串，位数与 String(n) 相同（能还原成同一个数的最短写法）：5e-7 → "0.0000005"。
 * 不能直接把 number 交给 Intl.NumberFormat 并放开小数位：它会展开二进制的近似值（1.23456789 会写成 1.23456788999999989…）。
 */
export function toPlainDecimal(n: number): string {
  // 事实的值在入库时已经校验过是有限的数；这里遇到非有限的数是内部数据错误
  if (!Number.isFinite(n)) throw new AppError('internal', 'number must be finite', { value: String(n) })
  if (Object.is(n, -0)) return '0'
  const s = String(n)
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (!m) return s
  const [, sign = '', int = '', frac = '', exp = '0'] = m
  const digits = int + frac
  const point = int.length + Number(exp)
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

/** 把事实的值按语言格式化成给买家看的文字。只换小数点和千分位的写法，不改数值（C5-03：数值不翻译，按地区格式化）。 */
export function formatFactValue(value: FactValue, locale: string, opts: FormatFactOptions = {}): string {
  // 用到数值时才构造格式器：文本、枚举、布尔值不依赖 Intl，语言标签写坏了也照常返回。
  // 交给 Intl 的是十进制字符串（按十进制精确处理），小数位放到 Intl 的上限 100 位；超过 100 位的数显示不了原值，宁可报错也不四舍五入。
  let fmt: Intl.NumberFormat | null = null
  const num = (n: number): string => {
    const plain = toPlainDecimal(n)
    const fraction = plain.split('.')[1] ?? ''
    if (fraction.length > 100)
      throw new AppError('invalid_input', 'number has more than 100 decimal places and cannot be shown without rounding', { value: plain.slice(0, 40) })
    if (!fmt) {
      try {
        fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 100, useGrouping: !CALENDAR_YEAR_KEY.test(opts.attributeKey ?? '') })
      } catch {
        throw new AppError('invalid_input', `invalid locale: ${locale}`)
      }
    }
    return fmt.format(plain as Intl.StringNumericLiteral)
  }
  const withUnit = (text: string, u?: string): string => (u ? `${text} ${u}` : text)
  switch (value.t) {
    case 'text':
      return value.text
    case 'number':
      return withUnit(num(value.n), value.unit)
    case 'range': {
      if (value.min !== undefined && value.max !== undefined)
        return withUnit(value.min === value.max ? num(value.min) : `${num(value.min)}–${num(value.max)}`, value.unit)
      if (value.min !== undefined) return withUnit(`≥ ${num(value.min)}`, value.unit)
      return withUnit(`≤ ${num(value.max as number)}`, value.unit)
    }
    case 'enum':
      return opts.enumLabels?.[value.code] ?? value.code
    case 'date': {
      let df: Intl.DateTimeFormat
      try {
        df = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
      } catch {
        throw new AppError('invalid_input', `invalid locale: ${locale}`)
      }
      return df.format(new Date(`${value.date}T00:00:00Z`))
    }
    case 'boolean': {
      const pair = YES_NO[baseOf(locale)] ?? (YES_NO.en as [string, string])
      return value.b ? pair[0] : pair[1]
    }
    case 'list':
      return value.items.map((i) => (typeof i === 'number' ? num(i) : i)).join(LIST_SEPARATOR[baseOf(locale)] ?? ', ')
  }
}

export interface ResolvableFact extends FactState {
  value: FactValue
  attributeKey?: string
}

export interface ResolveOptions extends FormatFactOptions {
  locale: string
  today: string
  /**
   * 自定义替换：默认把引用换成格式化后的文字。组件需要结构化的值时可以自己决定换成什么。
   */
  replace?: (fact: ResolvableFact, ref: FactRefLocation) => unknown
}

/**
 * 把内容里的事实引用换成已确认的值（C1-03）。返回新对象，不改传入的内容。
 * 只要有一个引用不可用就抛 fact_unconfirmed——宁可渲染失败，也不把未确认的值放出去。
 */
export function resolveFactRefs<T>(content: T, facts: ReadonlyMap<string, ResolvableFact>, opts: ResolveOptions): T {
  // 下面的替换是递归的：先确认嵌套层数在限度之内，免得被恶意构造的深层数据撑爆调用栈
  if (!withinDepth(content)) throw new AppError('validation_failed', `content is nested deeper than ${MAX_CONTENT_DEPTH} levels`)
  const problems = checkFactRefs(content, facts, opts.today)
  if (problems.length > 0) throw new AppError('fact_unconfirmed', `${problems.length} fact reference(s) cannot be used`, { problems })
  const walk = (node: unknown, pointer: string): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, i) => walk(item, `${pointer}/${i}`))
    if (isFactRef(node)) {
      const id = node.$fact.toLowerCase()
      const fact = facts.get(id) as ResolvableFact
      return opts.replace
        ? opts.replace(fact, { pointer, factId: id })
        : formatFactValue(fact.value, opts.locale, { ...opts, ...(fact.attributeKey ? { attributeKey: fact.attributeKey } : {}) })
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node)) {
      // out['__proto__'] = … 会换掉结果对象的原型（内容就能往结果里“继承”属性）。正常内容不会有这个键，有就整份拒绝。
      if (k === '__proto__') throw new AppError('validation_failed', `content contains a forbidden key "__proto__" at ${pointer || '/'}`)
      out[k] = walk(v, `${pointer}/${escapePointer(k)}`)
    }
    return out
  }
  return walk(content, '') as T
}
