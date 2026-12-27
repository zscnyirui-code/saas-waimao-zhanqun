// C4-05：AI 提议的文字里，每个数字和证书都要有依据：本工作区已确认且未过期的事实（数值和单位相同），
// 或同一区块原文里本来就有。其余一律按原文写法拒绝。由程序判定，不看模型怎么说。
import { inspectTextForHardcodedClaims } from '@/components/editor/fact-guard'

export interface Num {
  /** a string is a dotted writing that is no single value (phone, date): compared as written */
  n: number | string
  unit: string
  shown: string
}
export interface Claims {
  nums: Num[]
  certs: { key: string; shown: string }[]
}
export interface Fact {
  value: unknown
  unit: string | null
  display: string
}

// 互相认得的写法。表里没有的单位照样要依据，只是按它自己的写法比对
const SAME: Record<string, string> = {
  w: 'w watt watts 瓦 瓦特 واط وات वाट',
  v: 'v volt volts 伏 伏特',
  a: 'a amp amps ampere amperes 安 安培',
  k: 'k kelvin 开尔文',
  mah: 'mah 毫安时',
  wh: 'wh 瓦时',
  kwh: 'kwh 千瓦时 度电',
  hz: 'hz hertz 赫兹',
  lm: 'lm lumen lumens 流明',
  mm: 'mm millimeter millimeters millimetre millimetres 毫米',
  cm: 'cm centimeter centimeters centimetre centimetres 厘米',
  m: 'm meter meters metre metres 米',
  km: 'km 公里 千米',
  inch: 'in inch inches " 英寸 寸',
  ft: 'ft foot feet 英尺',
  sqm: 'sqm m2 squaremeter squaremeters squaremetre squaremetres 平方米 平米 平方',
  m3: 'm3 cbm 立方米',
  kg: 'kg kgs kilogram kilograms 千克 公斤',
  g: 'g gram grams 克',
  t: 't ton tons tonne tonnes 吨',
  l: 'l liter liters litre litres 升',
  ml: 'ml 毫升',
  pcs: 'pcs pc piece pieces unit units 件 个 只',
  set: 'set sets 套',
  '%': '% percent',
  '°c': '°c c 摄氏度 度',
  '°f': '°f 华氏度',
  h: 'h hr hrs hour hours 小时',
  day: 'day days 天',
  week: 'week weeks 周',
  month: 'month months 个月',
  year: 'year years yr yrs 年',
  workday: '工作日 个工作日 workday workdays workingday workingdays businessday businessdays',
  usd: '$ us$ usd',
  cny: '¥ cny rmb 元',
  eur: '€ eur',
}
// 只认自己写法的单位：登记在这里，才不会被当成普通名词
for (const u of 'va kva kv mv ma ah mwh wp kwp khz mhz ghz db nm um µm μm pa kpa mpa bar psi rpm gsm mb gb tb mbps lux cd ohm kn hp ppm cfm mph 兆帕 千帕 帕 分贝 马力 伏安 千伏安 赫'.split(
  ' ',
))
  SAME[u] = u
const ALIAS = new Map(Object.entries(SAME).flatMap(([k, v]) => v.split(' ').map((s) => [s, k] as const)))
const CJK_UNITS = [...ALIAS.keys()]
  .filter((k) => /[\u4e00-\u9fff]/.test(k))
  .concat('千瓦', '兆瓦')
  .sort((a, b) => b.length - a.length)
// 大小写有别：mW 是毫瓦，MW 是兆瓦
const SCALE = new Map<string, number>([
  ['kw', 1e3],
  ['kW', 1e3],
  ['Kw', 1e3],
  ['KW', 1e3],
  ['千瓦', 1e3],
  ['kilowatt', 1e3],
  ['kilowatts', 1e3],
  ['MW', 1e6],
  ['兆瓦', 1e6],
  ['mW', 1e-3],
])
const MAG: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, k: 1e3, m: 1e6, 千: 1e3, 万: 1e4, 亿: 1e8 }
// 这些词不是单位，前面的数字按没有单位算
const FILLER = /^(?:for|and|or|in|with|to|of|per|from|by|at|as|on|the|a|an|is|are|we|our|up|each)$/i

export function normal(raw: string): string {
  return (
    raw
      .replaceAll('²', '\uE002')
      .replaceAll('³', '\uE003')
      .normalize('NFKC')
      .replaceAll('\uE002', '2')
      .replaceAll('\uE003', '3')
      // 阿拉伯、波斯、印地数字按 0-9 读
      .replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f]/g, (d) => {
        const code = d.charCodeAt(0)
        return String(code - (code < 0x6f0 ? 0x660 : code < 0x900 ? 0x6f0 : 0x966))
      })
      .replaceAll('\u066b', '.')
      .replaceAll('\u066c', ',')
      .replace(/[−]/g, '-')
      .replace(/′′|″|”(?=\s|$)/g, '"')
      // 连续空白读作一个空格，后面带 \s* 的匹配式才不会在长段空白上反复回溯
      .replace(/\s+/g, ' ')
      .replace(/\b(IP|IK)\s+(?=\d{2}\b)/g, '$1')
  )
}
function canon(unit: string): { unit: string; by: number } {
  const u = normal(unit).replace(/[\s.]+/g, '')
  const by = SCALE.get(u)
  if (by !== undefined) return { unit: 'w', by }
  const low = u.toLowerCase()
  const count = /^([a-z]+|[\u4e00-\u9fff]+)\/(?:month|mo|year|yr|day|week|月|年|天|日|周)$/.exec(low)
  if (count && ['pcs', 'set'].includes(ALIAS.get(count[1] ?? '') ?? '')) return { unit: ALIAS.get(count[1] ?? '') ?? low, by: 1 }
  return { unit: ALIAS.get(low) ?? low, by: 1 }
}

const YEAR = '(?:19\\d\\d|20\\d\\d|2100)'
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\.?'
const START = '(?<![\\w.,/$€¥+-])'
// 年份、日期后面只许跟这些，这样 "in 2000 hotels" 仍算数量
const AFTER = '(?=\\s*(?:$|[.,;:!?)，。；、）]|(?:we|our|and|as|by|with|the|to|for|at|on|起|以来|至今)(?![a-z])))'
// 不用依据的常见说法。B2B、2D 这类整词是名称，不是数值
const FREE = [
  `${START}${YEAR}([-/.])(?:0?[1-9]|1[0-2])\\1(?:0?[1-9]|[12]\\d|3[01])(?![\\w-])`,
  `${START}(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+${YEAR}(?!\\d))?${AFTER}`,
  `\\b${MONTH}\\s+(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?\\s+${YEAR}${AFTER}`,
  `\\b${MONTH}\\s+${YEAR}${AFTER}`,
  `(?<!\\d)${YEAR}年(?:1?\\d月(?:[1-3]?\\d日)?)?`,
  '(?<!\\d)1?\\d月[1-3]?\\d日',
  `(?<=\\b(?:in|since)\\s+)${YEAR}${AFTER}`,
  `(?<=自)${YEAR}${AFTER}`,
  `${START}24/7(?=\\s*(?:$|[.,;!?)，。]|(?:support|service|online|help|hotline|customer|支持|服务|客服)))`,
  `${START}24 hours a day\\b`,
  `${START}7 days a week\\b`,
  `${START}\\d{1,2}\\s+(?:(?:easy|simple|quick|clear|short)\\s+)?steps?\\b`,
  '第\\d{1,2}步',
  '\\bStep \\d{1,2}(?=\\s*(?:$|[:.：]))',
  `${START}\\d{1,2}[- ]in[- ]1(?![\\d.])`,
].map((s) => new RegExp(s, 'gi'))
FREE.push(/(?<![A-Za-z0-9.,])(?:[Bb]2[BbCcGg]|[23]D)(?![A-Za-z0-9])/g)

const NUMBER = /\d+(?:[.,]\d+)*|\.\d+/g
const JOIN = /^\s*(?:[-‐‑–—~/×x*]|to\b|up\s+to\b|至|到)\s*(?:(?:AC|DC)\s*)?-?(?=\.?\d)/i
function parse(raw: string): number | string {
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) return Number(raw.replaceAll(',', ''))
  if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(raw)) return Number(raw.replaceAll('.', ''))
  if (/^\d+,\d+$/.test(raw)) return Number(raw.replace(',', '.'))
  const n = Number(raw)
  return Number.isNaN(n) ? raw : n
}

// 用词写的数字只在单位前才算数。先整段匹配数词，再看后面是什么，长文本也只扫一遍
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const WORD = `(?:${[...ONES, ...TENS, 'hundred', 'thousand'].join('|')})\\b`
const EN_WORDS = new RegExp(`\\b${WORD}(?:(?:(?<=hundred|thousand)[\\s-]+and)?[\\s-]+${WORD})*`, 'gi')
const EN_UNITS = [...ALIAS.keys()].filter((k) => /^[a-z]{3,}$/.test(k)).concat('(?:working|business|square)\\s+[a-z]+', 'kilowatts?')
const EN_UNIT_NEXT = new RegExp(`[\\s-]+(?:${EN_UNITS.join('|')})\\b`, 'iy')
const ZH_WORDS = /[一二两三四五六七八九十][〇零一二两三四五六七八九十百千万]*/g
const ZH_UNIT_NEXT = new RegExp(CJK_UNITS.join('|'), 'y')
// one-piece、一个、一套是日常说法；“一个月”“一个工作日”是承诺
const ONE_THING = /[\s-]*(?:(?:piece|unit|set)\b|[个件只套](?!月|工作日))/iy

const follows = (re: RegExp, text: string, at: number) => {
  re.lastIndex = at
  return re.test(text)
}
function english(words: string): number {
  let [sum, part] = [0, 0]
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (ONES.includes(w)) part += ONES.indexOf(w)
    else if (TENS.includes(w)) part += (TENS.indexOf(w) + 2) * 10
    else if (w === 'hundred') part = (part || 1) * 100
    else if (w === 'thousand') [sum, part] = [sum + (part || 1) * 1000, 0]
  }
  return sum + part
}
function chinese(s: string): number {
  const digit = (c: string) => (c === '两' ? 2 : c === '〇' ? 0 : '零一二三四五六七八九'.indexOf(c))
  if (!/[十百千万]/.test(s)) return Number([...s].map(digit).join(''))
  let [sum, part, d] = [0, 0, 0]
  for (const c of s) {
    const by = { 十: 10, 百: 100, 千: 1000 }[c]
    if (by) [part, d] = [part + (d || 1) * by, 0]
    else if (c === '万') [sum, part, d] = [(sum + part + d) * 10_000, 0, 0]
    else d = digit(c)
  }
  return sum + part + d
}
function digits(text: string): string {
  const en = text.replace(EN_WORDS, (m, at: number, all: string) => {
    const end = at + m.length
    return !follows(EN_UNIT_NEXT, all, end) || (/^one$/i.test(m) && follows(ONE_THING, all, end)) ? m : String(english(m))
  })
  return en.replace(ZH_WORDS, (m, at: number, all: string) => {
    const end = at + m.length
    // 第一年、几十年、数十年不是数量
    const ordinal = /[\d第几数]\s*$/.test(all.slice(Math.max(0, at - 4), at))
    return ordinal || !follows(ZH_UNIT_NEXT, all, end) || (m === '一' && follows(ONE_THING, all, end)) ? m : String(chinese(m))
  })
}

const matcher = (name: string) => new RegExp(`(?<![A-Za-z0-9-])${normal(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`, 'gi')
/** 只给文字里真的出现的名称建匹配式，长的在前 */
function matchers(texts: readonly string[], names: readonly string[]): RegExp[] {
  const all = normal(texts.join('\n')).toLowerCase()
  return names
    .filter((n) => /\d/.test(n) && /\p{L}/u.test(n) && all.includes(normal(n).toLowerCase()))
    .sort((a, b) => b.length - a.length)
    .map(matcher)
}

export function claims(raw: string, names: readonly RegExp[] = []): Claims {
  let text = normal(raw)
  const blank = (re: RegExp) => {
    text = text.replace(re, (m) => '\u0001'.repeat(m.length))
  }
  for (const re of names) blank(re)
  text = digits(text)
  const certs: Claims['certs'] = []
  for (const c of inspectTextForHardcodedClaims(text)) {
    if (c.kind !== 'certificate_claim' && !/^I[PK][0-9X]{2}$/i.test(c.matched)) continue
    const key = c.matched
      .toUpperCase()
      .replace(/\b(?:CERTIFIED|MARKED|APPROVED|CERTIFICATE|COMPLIANCE|LISTED|RECOGNIZED)\b|通过|获得|具备|持有|体系认证|认证|证书|\s/g, '')
    certs.push({ key, shown: c.matched })
  }
  for (const c of certs) text = text.replaceAll(c.shown, (m) => '\u0001'.repeat(m.length))
  for (const re of FREE) blank(re)

  const found: (Num & { joined: boolean })[] = []
  let unitEnd = -1
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index
    if (at < unitEnd) continue // m2 里的 2
    const before = text.slice(Math.max(0, at - 64), at)
    const prefix = /([A-Za-z]+)-?$/.exec(before)?.[1]
    const signed = /-$/.test(before) && unitEnd !== at - 1 && !/[A-Za-z0-9]-$/.test(before)
    let end = at + m[0].length
    let n = parse(m[0])
    if (signed && typeof n === 'number') n = -n
    let rest = text.slice(end)
    const mag = /^\s*(thousand|million|billion)\b|^\s*(千(?![瓦克米])|万|亿)|^([KkM])(?=\s*(?:pcs|pc|pieces?|units?|sets?|件|个|只|套)(?![a-z]))/i.exec(rest)
    if (mag) {
      if (typeof n === 'number') n *= MAG[(mag[1] ?? mag[2] ?? mag[3] ?? '').toLowerCase()] ?? 1
      end += mag[0].length
      rest = text.slice(end)
    }
    const joined = JOIN.test(rest)
    let unit = ''
    if (!joined) {
      const symbol = /^\s*(?:°\s*[CF]|["%$€¥])/.exec(rest)
      const word =
        /^(\s*(?:[+(]\s*)?(?:-\s*)?)((?:(?:square|working|business)\s+)?[A-Za-zµμΩ°\p{Script=Arabic}\p{Script=Devanagari}]+[23]?(?:\s*\/\s*[A-Za-z]+[23]?)?)/u.exec(
          rest,
        )
      const cjk = /^\s*(?:[+多余]+\s*)?([\u4e00-\u9fff]+(?:\/[\u4e00-\u9fff])?)/.exec(rest)
      if (symbol) {
        unit = symbol[0]
        end += symbol[0].length
      } else if (word && !(FILLER.test(word[2] ?? '') && word[1] !== '' && !word[1]?.includes('-'))) {
        unit = word[2] ?? ''
        end += word[0].length
      } else if (cjk) {
        const run = cjk[1] ?? ''
        unit = CJK_UNITS.find((u) => run.startsWith(u)) ?? run
        end += cjk[0].length - run.length + unit.length
      }
    }
    const money = /(US\$|\$|€|¥|\b(?:USD|EUR|CNY|RMB)\s)\s*$/.exec(before)
    if (money && unit === '') unit = (money[1] ?? '').trim()
    else if (money) unit = `${(money[1] ?? '').trim()} ${unit}`
    // M8、T5、X500 是代号，只和它自己相等
    if (prefix && !/^(?:AC|DC|x)$/i.test(prefix) && /[A-Za-z]-?$/.test(before)) unit = `${prefix}#${unit}`
    unitEnd = end
    const c = canon(unit)
    found.push({ n: typeof n === 'number' ? n * c.by : n, unit: c.unit, shown: `${signed ? '-' : ''}${text.slice(at, end)}`.trim(), joined })
  }
  // 100-240V、999×600×20 mm：单位写在最后一个数后面
  for (let i = found.length - 2; i >= 0; i--) {
    const [a, b] = [found[i], found[i + 1]]
    if (a?.joined && a.unit === '' && b) a.unit = b.unit
  }
  return { nums: found, certs }
}

const NOT_TEXT = new Set([
  'id',
  '_v',
  '_variant',
  '$fact',
  'link',
  'assetId',
  'video',
  'kind',
  'icon',
  'align',
  'aspect',
  'ratio',
  'anchor',
  'width',
  'padding',
  'background',
  'size',
  'stackOrder',
  'source',
  'extraFields',
  'type',
])
const isBlock = (v: unknown): v is { type: string; props: Record<string, unknown> } =>
  v !== null && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string' && typeof (v as { props?: unknown }).props === 'object'
const isRun = (v: unknown) => v !== null && typeof v === 'object' && Object.keys(v).every((k) => ['text', 'bold', 'italic', 'link', '$fact'].includes(k))

/** 按区块收集访客能看到的文字；"" 是页面本身 */
function textsByBlock(page: { root: unknown; content: unknown[] }): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const walk = (node: unknown, block: string): void => {
    if (typeof node === 'string') {
      out.set(block, [...(out.get(block) ?? []), node])
      return
    }
    if (Array.isArray(node)) {
      // 分段加粗的文字按访客看到的整句读
      if (node.length > 0 && node.every(isRun)) walk(node.map((r) => (typeof r.text === 'string' ? r.text : '▢')).join(''), block)
      else for (const x of node) walk(x, block)
      return
    }
    if (isBlock(node)) {
      walk(node.props, String(node.props.id))
      return
    }
    if (node !== null && typeof node === 'object') {
      if ('rows' in node) walk((node as { rows: unknown }).rows, block) // SpecTable 的行标题
      for (const [k, v] of Object.entries(node)) {
        if (k === 'source') {
          if (v !== null && typeof v === 'object' && 'rows' in v) walk(v.rows, block)
        } else if (!NOT_TEXT.has(k)) walk(v, block)
      }
    }
  }
  walk(page.root, '')
  walk(page.content, '')
  return out
}

const same = (a: Num['n'], b: Num['n']) =>
  typeof a === 'string' || typeof b === 'string' ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
/** 不是单位的普通名词（employees、名员工）；换个说法或换种语言仍是原来那个数 */
const plainWord = (unit: string) => !Object.hasOwn(SAME, unit) && /^[\p{L}\p{M}]{2,}$/u.test(unit)
/** 原文里的 o 能否支持现在的 x；电话、日期这类写法不看后面的词 */
const kept = (o: Num, x: Num) => same(o.n, x.n) && (typeof x.n === 'string' || o.unit === x.unit || (plainWord(o.unit) && plainWord(x.unit)))

/** 提案里没有依据的数字和证书（原文写法）；区间事实只支持它的两端 */
export function unsupported(
  before: Parameters<typeof textsByBlock>[0],
  after: Parameters<typeof textsByBlock>[0],
  facts: readonly Fact[],
  names: readonly string[],
): string[] {
  const known: Claims = { nums: [], certs: [] }
  for (const f of facts) {
    const v = (f.value ?? {}) as { n?: unknown; min?: unknown; max?: unknown; unit?: unknown }
    const c = canon(typeof v.unit === 'string' && v.unit !== '' ? v.unit : (f.unit ?? ''))
    const plain = [v.n, v.min, v.max].filter((x): x is number => typeof x === 'number')
    if (plain.length > 0) known.nums.push(...plain.map((n) => ({ n: n * c.by, unit: c.unit, shown: '' })))
    else {
      const t = claims(f.display)
      known.nums.push(...t.nums)
      known.certs.push(...t.certs)
    }
  }
  const old = textsByBlock(before)
  const now = textsByBlock(after)
  const own = matchers([...old.values(), ...now.values()].flat(), names)
  const out = new Set<string>()
  for (const [id, texts] of now) {
    const had = (old.get(id) ?? []).map((t) => claims(t, own))
    for (const t of texts) {
      const c = claims(t, own)
      for (const x of c.nums) {
        const byFact = known.nums.some((f) => same(f.n, x.n) && (f.unit === '' || x.unit === '' || f.unit === x.unit))
        if (!byFact && !had.some((h) => h.nums.some((o) => kept(o, x)))) out.add(x.shown)
      }
      for (const x of c.certs) if (!known.certs.some((f) => f.key === x.key) && !had.some((h) => h.certs.some((o) => o.key === x.key))) out.add(x.shown)
    }
  }
  return [...out]
}
