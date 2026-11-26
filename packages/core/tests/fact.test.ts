// 验收测试：事实的值、事实引用、发布前校验、替换与格式化。
// 期望值的出处：
//   B2-01 带类型的值（文本、数值加单位、范围、枚举、日期、布尔、列表）
//   B2-03 只有“已确认”的事实能对外用    B2-10 证书到期：到期当天事实转为已过期
//   B2-12 发布前校验：内容里的每个事实引用都指向已确认且未过期的事实，不通过就不能发布
//   C1-03 事实引用：属性值可以是 {"$fact": "<事实编号>"}；渲染时取已确认的值并按语言格式化
//   C5-03 数值不翻译，按地区格式化
//   B2-01 主体、B2-02 来源类型、B2-04 风险等级
//   B2 验收：抽查已发布页面，事实错误为零（显示出来的数必须就是商户确认的那个数）
//   docs/SECURITY.md 威胁清单：恶意构造的 JSON（原型污染、超深嵌套）
//   RFC 6901 JSON Pointer 的转义（~ → ~0，/ → ~1）
//   docs/spec/rulings.md R-001（到期日当天起不可用）、R-013（带类型标签的值）
//   docs/spec/rulings.md R-033（同一个对象被两处共用但不成环：两处都照常扫描、各报一条；只有真正的环——对象出现在自己的祖先里——记为畸形并停止深入）

import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  AppError,
  FACT_ORIGINS,
  FACT_RISK_LEVELS,
  FACT_STATUSES,
  FACT_SUBJECT_TYPES,
  checkFactRefs,
  factRef,
  formatFactValue,
  isFactRef,
  isFactUsable,
  parseFactValue,
  resolveFactRefs,
  scanFactRefs,
  toPlainDecimal,
} from '../src/index.ts'
import type { FactRefLocation, FactRefProblem, FactState, FactValue, ResolvableFact } from '../src/index.ts'

function 抛出的错误(fn: () => unknown): AppError {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e
    throw new Error(`抛出的不是 AppError：${String(e)}`)
  }
  throw new Error('应当抛出错误，但没有抛')
}

/** 造一个合法的事实编号（第 4 版 UUID 的形状）。前缀里特意带十六进制字母：这样“大写的编号”才真的和小写的不一样 */
const 编号 = (n: number): string => `c0ffee0a-0000-4000-8000-${String(n).padStart(12, '0')}`
const 引用 = (n: number): { $fact: string } => ({ $fact: 编号(n) })

/** 独立写的 RFC 6901 解析：按指针从根取值，用来核对扫描报出的位置 */
function 按指针取值(根: unknown, 指针: string): unknown {
  if (指针 === '') return 根
  if (!指针.startsWith('/')) throw new Error(`不是合法的 JSON Pointer：${指针}`)
  let 当前: unknown = 根
  for (const 段 of 指针.slice(1).split('/')) {
    const 键 = 段.replace(/~1/g, '/').replace(/~0/g, '~')
    if (当前 === null || typeof 当前 !== 'object') throw new Error(`指针 ${指针} 走不通`)
    当前 = Array.isArray(当前) ? 当前[Number(键)] : (当前 as Record<string, unknown>)[键]
  }
  return 当前
}

// ---------------------------------------------------------------- 主体、来源、风险等级、状态（B2-01 至 B2-04）

describe('事实的主体、来源类型、风险等级、状态', () => {
  it('主体有公司、品牌、产品、规格变体、证书（B2-01）', () => {
    for (const 主体 of ['COMPANY', 'BRAND', 'PRODUCT', 'VARIANT', 'CERTIFICATE']) expect(FACT_SUBJECT_TYPES as readonly string[], 主体).toContain(主体)
    expect(new Set(FACT_SUBJECT_TYPES).size).toBe(FACT_SUBJECT_TYPES.length)
  })

  it('来源类型恰好四种：商户录入、从文件抽取、从旧站导入、由其他事实换算（B2-02）', () => {
    expect([...FACT_ORIGINS].sort()).toEqual(['DERIVED', 'EXTRACTED', 'IMPORTED', 'OWNER_INPUT'])
  })

  it('风险等级恰好三级，由低到高：低、中、高（B2-04）', () => {
    expect([...FACT_RISK_LEVELS]).toEqual(['LOW', 'MEDIUM', 'HIGH'])
  })

  it('状态恰好五种：候选、已确认、已被替代、已拒绝、已过期（B2-03）', () => {
    expect([...FACT_STATUSES].sort()).toEqual(['CONFIRMED', 'DRAFT', 'EXPIRED', 'REJECTED', 'SUPERSEDED'])
  })
})

// ---------------------------------------------------------------- 七种带类型的值（B2-01）

describe('七种带类型的值：合法的例子', () => {
  const 合法: [string, unknown][] = [
    ['文本：公司名称', { t: 'text', text: 'Shenzhen Brightway Lighting Co., Ltd.' }],
    ['文本：带语言标记', { t: 'text', text: '深圳市明途照明有限公司', lang: 'zh-CN' }],
    ['数值加单位：功率 18 W', { t: 'number', n: 18, unit: 'W' }],
    ['数值：小数（功率因数 0.95）', { t: 'number', n: 0.95 }],
    ['数值：负数（最低工作温度 −20 °C）', { t: 'number', n: -20, unit: '°C' }],
    ['数值：零', { t: 'number', n: 0, unit: 'kg' }],
    ['范围：色温 3000–6500 K', { t: 'range', min: 3000, max: 6500, unit: 'K' }],
    ['范围：只有下限（起订量不少于 500 件）', { t: 'range', min: 500, unit: 'pcs' }],
    ['范围：只有上限（交期不超过 15 天）', { t: 'range', max: 15, unit: 'days' }],
    ['范围：不带单位', { t: 'range', min: 1, max: 5 }],
    ['枚举：防护等级', { t: 'enum', code: 'ip65' }],
    ['日期：证书有效期', { t: 'date', date: '2027-03-31' }],
    ['日期：闰年的 2 月 29 日', { t: 'date', date: '2028-02-29' }],
    ['布尔：是', { t: 'boolean', b: true }],
    ['布尔：否', { t: 'boolean', b: false }],
    ['列表：认证名称', { t: 'list', items: ['CE', 'RoHS', 'UL'] }],
    ['列表：数值（适用电压）', { t: 'list', items: [110, 220, 240] }],
    ['列表：只有一项', { t: 'list', items: ['CE'] }],
  ]
  for (const [名称, 值] of 合法) {
    it(名称, () => {
      expect(parseFactValue(值)).toEqual(值)
    })
  }

  it('七种类型都认', () => {
    const 类型 = new Set(合法.map(([, v]) => parseFactValue(v).t))
    expect([...类型].sort()).toEqual(['boolean', 'date', 'enum', 'list', 'number', 'range', 'text'])
  })
})

describe('七种带类型的值：非法的例子（一律 validation_failed，HTTP 422）', () => {
  const 非法: [string, unknown][] = [
    // 文本
    ['文本：空字符串', { t: 'text', text: '' }],
    ['文本：不是字符串', { t: 'text', text: 123 }],
    ['文本：缺正文', { t: 'text' }],
    ['文本：多了别的字段', { t: 'text', text: 'LED', html: '<b>LED</b>' }],
    // 数值
    ['数值：写成了字符串', { t: 'number', n: '18', unit: 'W' }],
    ['数值：NaN', { t: 'number', n: Number.NaN }],
    ['数值：无穷大', { t: 'number', n: Number.POSITIVE_INFINITY, unit: 'W' }],
    ['数值：空值', { t: 'number', n: null }],
    ['数值：缺数值', { t: 'number', unit: 'W' }],
    ['数值：单位不是字符串', { t: 'number', n: 18, unit: 5 }],
    ['数值：单位是空字符串', { t: 'number', n: 18, unit: '' }],
    ['数值：多了别的字段', { t: 'number', n: 18, unit: 'W', approx: true }],
    // 范围
    ['范围：两端都没有', { t: 'range', unit: 'K' }],
    ['范围：下限大于上限', { t: 'range', min: 6500, max: 3000, unit: 'K' }],
    ['范围：下限不是数', { t: 'range', min: '3000', max: 6500 }],
    ['范围：上限是无穷大', { t: 'range', min: 0, max: Number.POSITIVE_INFINITY }],
    ['范围：下限是 NaN', { t: 'range', min: Number.NaN, max: 10 }],
    // 枚举
    ['枚举：缺代码', { t: 'enum' }],
    ['枚举：代码是空字符串', { t: 'enum', code: '' }],
    ['枚举：代码不是字符串', { t: 'enum', code: 65 }],
    ['枚举：多了别的字段', { t: 'enum', code: 'ip65', label: 'IP65' }],
    // 日期
    ['日期：2 月 30 日', { t: 'date', date: '2027-02-30' }],
    ['日期：平年的 2 月 29 日', { t: 'date', date: '2027-02-29' }],
    ['日期：13 月', { t: 'date', date: '2027-13-01' }],
    ['日期：4 月 31 日', { t: 'date', date: '2027-04-31' }],
    ['日期：没补零', { t: 'date', date: '2027-3-1' }],
    ['日期：日月年的写法', { t: 'date', date: '31/03/2027' }],
    ['日期：带了时间', { t: 'date', date: '2027-03-31T00:00:00Z' }],
    ['日期：空字符串', { t: 'date', date: '' }],
    ['日期：写成了数字', { t: 'date', date: 20270331 }],
    ['日期：缺日期', { t: 'date' }],
    // 布尔
    ['布尔：写成了字符串', { t: 'boolean', b: 'true' }],
    ['布尔：写成了 1', { t: 'boolean', b: 1 }],
    ['布尔：空值', { t: 'boolean', b: null }],
    ['布尔：缺取值', { t: 'boolean' }],
    // 列表
    ['列表：空的', { t: 'list', items: [] }],
    ['列表：不是数组', { t: 'list', items: 'CE, RoHS' }],
    ['列表：里面有对象', { t: 'list', items: ['CE', { name: 'RoHS' }] }],
    ['列表：里面有空值', { t: 'list', items: ['CE', null] }],
    ['列表：里面有空字符串', { t: 'list', items: ['CE', ''] }],
    ['列表：里面套了数组', { t: 'list', items: [['CE']] }],
    ['列表：里面有 NaN', { t: 'list', items: [110, Number.NaN] }],
    ['列表：缺条目', { t: 'list' }],
    // 类型标签
    ['没有类型标签：只有正文', { text: 'LED' }],
    ['没有类型标签：只有数值', { n: 1500 }],
    ['不认识的类型标签', { t: 'money', amount: 100, currency: 'USD' }],
    ['类型标签大小写不对', { t: 'TEXT', text: 'LED' }],
    ['类型标签与内容对不上：标的是数值，给的是正文', { t: 'number', text: '18 W' }],
    ['空值', null],
    ['未定义', undefined],
    ['裸字符串', '18 W'],
    ['裸数字', 18],
    ['裸布尔', true],
    ['数组', [{ t: 'text', text: 'LED' }]],
    ['空对象', {}],
  ]
  for (const [名称, 值] of 非法) {
    it(名称, () => {
      const e = 抛出的错误(() => parseFactValue(值))
      expect(e.code).toBe('validation_failed')
      expect(e.status).toBe(422)
    })
  }
})

// ---------------------------------------------------------------- 事实引用的识别（C1-03）

describe('事实引用的识别：{"$fact": "<事实编号>"}', () => {
  it('形状正好是一个 $fact 键、值是事实编号的，才是引用', () => {
    expect(isFactRef({ $fact: 编号(1) })).toBe(true)
    // UUID 不分大小写（RFC 9562）：大写写法同样是合法的编号。先核对测试数据本身——大写确实和小写不是同一个字符串
    expect(编号(1).toUpperCase()).not.toBe(编号(1))
    expect(isFactRef({ $fact: 编号(1).toUpperCase() })).toBe(true)
    expect(isFactRef(JSON.parse(`{"$fact": "${编号(2)}"}`))).toBe(true)
  })

  it('别的形状都不是引用', () => {
    const 不是: unknown[] = [
      { $fact: 编号(1), label: 'Power' },
      { $fact: 'power' },
      { $fact: '' },
      { $fact: 123 },
      { $fact: null },
      { $fact: [编号(1)] },
      { $fact: { id: 编号(1) } },
      { fact: 编号(1) },
      { $FACT: 编号(1) },
      {},
      null,
      undefined,
      编号(1),
      `{"$fact":"${编号(1)}"}`,
      [{ $fact: 编号(1) }],
      [编号(1)],
      42,
    ]
    for (const v of 不是) expect(isFactRef(v), JSON.stringify(v)).toBe(false)
  })

  it('factRef 造出来的就是合法的引用；编号不合法时报错', () => {
    const r = factRef(编号(7))
    expect(isFactRef(r)).toBe(true)
    expect(Object.keys(r)).toEqual(['$fact'])
    expect(r.$fact.toLowerCase()).toBe(编号(7))
    for (const 坏 of ['', 'power', '123', `${编号(1)}x`, ` ${编号(1)}`]) expect(抛出的错误(() => factRef(坏)).code, JSON.stringify(坏)).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- 扫描

describe('扫描内容里的全部事实引用', () => {
  const 内容 = {
    title: 'LED Panel Light 600×600',
    specs: [
      { label: 'Power', value: 引用(1) },
      { label: 'CCT', value: 引用(2) },
    ],
    hero: { badge: 引用(3), text: 'Made for offices' },
    'a/b': 引用(4),
    'm~n': 引用(5),
    '~1': 引用(6),
    '': 引用(7),
    nested: [[引用(8)], 'plain', 3, null],
    deep: { 'x/y~z': [{ '': 引用(9) }] },
  }

  it('对象、数组、嵌套里的引用都找得到，位置用 JSON Pointer 表示', () => {
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    const 位置 = Object.fromEntries(refs.map((r) => [r.pointer, r.factId]))
    expect(位置).toEqual({
      '/specs/0/value': 编号(1),
      '/specs/1/value': 编号(2),
      '/hero/badge': 编号(3),
      '/a~1b': 编号(4),
      '/m~0n': 编号(5),
      '/~01': 编号(6),
      '/': 编号(7),
      '/nested/0/0': 编号(8),
      '/deep/x~1y~0z/0/': 编号(9),
    })
    expect(refs).toHaveLength(9)
  })

  it('JSON Pointer 的转义：键里的 / 写成 ~1，~ 写成 ~0，先转 ~ 再转 /', () => {
    const 位置 = scanFactRefs(内容).refs.map((r) => r.pointer)
    expect(位置).toContain('/a~1b')
    expect(位置).toContain('/m~0n')
    // 键本身就叫 "~1"：必须写成 ~01，写成 ~1 会被读成 "/"
    expect(位置).toContain('/~01')
    expect(位置).not.toContain('/~1')
    expect(位置).not.toContain('/a/b')
  })

  it('报出的每个位置，按 RFC 6901 从根取值，取到的正是那个引用', () => {
    for (const r of scanFactRefs(内容).refs) expect(按指针取值(内容, r.pointer), r.pointer).toEqual({ $fact: r.factId })
  })

  it('根本身就是引用时，位置是空字符串', () => {
    expect(scanFactRefs(引用(1))).toEqual({ refs: [{ pointer: '', factId: 编号(1) }], malformed: [] })
  })

  it('同一条事实被引用两次，两处都报', () => {
    const { refs } = scanFactRefs({ a: 引用(1), b: [引用(1)] })
    expect(refs.map((r) => r.pointer).sort()).toEqual(['/a', '/b/0'])
    expect(refs.every((r) => r.factId === 编号(1))).toBe(true)
  })

  it('没有引用的内容：什么都不报', () => {
    for (const v of [{}, [], null, undefined, 'text', 42, true, { a: { b: [1, 'two', null, { c: false }] } }]) {
      expect(scanFactRefs(v), JSON.stringify(v)).toEqual({ refs: [], malformed: [] })
    }
  })

  it('长得像引用的字符串不是引用', () => {
    expect(scanFactRefs({ a: `{"$fact":"${编号(1)}"}`, b: '$fact', c: 编号(1), d: ['$fact', 编号(1)] })).toEqual({ refs: [], malformed: [] })
  })

  it('大写的事实编号按同一条事实对待', () => {
    const { refs } = scanFactRefs({ a: { $fact: 编号(10).toUpperCase() } })
    expect(refs).toEqual([{ pointer: '/a', factId: 编号(10) }])
  })

  it('畸形引用（带 $fact 键但形状不对）一律报出来，不当成普通数据放过', () => {
    const 畸形 = {
      a: { $fact: 'not-a-uuid' },
      b: { $fact: 编号(1), extra: true },
      c: { $fact: 123 },
      d: { $fact: null },
      e: [{ $fact: '' }],
      f: { $fact: { id: 编号(1) } },
      g: { 'x/y': { $fact: [编号(1)] } },
      ok: 引用(2),
    }
    const { refs, malformed } = scanFactRefs(畸形)
    expect([...malformed].sort()).toEqual(['/a', '/b', '/c', '/d', '/e/0', '/f', '/g/x~1y'])
    expect(refs).toEqual([{ pointer: '/ok', factId: 编号(2) }])
  })

  it('扫描不改动传入的内容', () => {
    const 前 = JSON.stringify(内容)
    scanFactRefs(内容)
    expect(JSON.stringify(内容)).toBe(前)
  })
})

// ---------------------------------------------------------------- 已确认且未过期

describe('“已确认且未过期”的判定', () => {
  const 已确认 = (valid_until: string | null): FactState => ({ status: 'CONFIRMED', valid_until })

  it('已确认、没有有效期：一直可用', () => {
    expect(isFactUsable(已确认(null), '2026-11-25')).toBe(true)
    expect(isFactUsable(已确认(null), '2099-12-31')).toBe(true)
  })

  it('已确认、有效期还没到：可用', () => {
    expect(isFactUsable(已确认('2027-03-31'), '2026-11-25')).toBe(true)
    expect(isFactUsable(已确认('2027-03-31'), '2027-03-01')).toBe(true)
  })

  it('有效期的前一天：可用', () => {
    expect(isFactUsable(已确认('2027-03-31'), '2027-03-30')).toBe(true)
  })

  it('有效期当天：按 B2-10“到期当天事实转为已过期”，当天起就不能再对外使用', () => {
    expect(isFactUsable(已确认('2027-03-31'), '2027-03-31')).toBe(false)
  })

  it('有效期的次日：不可用', () => {
    expect(isFactUsable(已确认('2027-03-31'), '2027-04-01')).toBe(false)
  })

  it('过了有效期很久：不可用', () => {
    expect(isFactUsable(已确认('2027-03-31'), '2028-01-01')).toBe(false)
    expect(isFactUsable(已确认('2020-01-01'), '2026-11-25')).toBe(false)
  })

  it('跨月、跨年的日期比较不出错', () => {
    expect(isFactUsable(已确认('2027-01-01'), '2026-12-31')).toBe(true)
    expect(isFactUsable(已确认('2026-12-31'), '2027-01-01')).toBe(false)
    expect(isFactUsable(已确认('2027-10-01'), '2027-09-30')).toBe(true)
    expect(isFactUsable(已确认('2027-09-30'), '2027-10-01')).toBe(false)
    expect(isFactUsable(已确认('2027-02-28'), '2027-03-01')).toBe(false)
  })

  it('没确认的事实不可用，不管有效期：候选、已拒绝、已过期、已被替代', () => {
    for (const status of ['DRAFT', 'REJECTED', 'EXPIRED', 'SUPERSEDED'] as const) {
      expect(isFactUsable({ status, valid_until: null }, '2026-11-25'), status).toBe(false)
      expect(isFactUsable({ status, valid_until: '2099-12-31' }, '2026-11-25'), status).toBe(false)
    }
  })

  /** 判成可用才算没守住：返回 false 或者报错，都算守住了 */
  const 判成了可用 = (fact: FactState, today: string): boolean => {
    try {
      return isFactUsable(fact, today)
    } catch {
      return false
    }
  }

  it('“今天”写得不是 YYYY-MM-DD 时，不能把六年前就过期的事实判成可用（返回 false 或报错都算守住）', () => {
    // 典型的出错方式：调用方传了按地区习惯写的日期（11/25/2026）、空串、或别的格式
    const 早已过期 = 已确认('2020-01-01')
    for (const 坏 of ['', '0', '11/25/2026', '1/1/2030', '20261125', 'today', '2026-1-5', '2026/11/25']) {
      expect(判成了可用(早已过期, 坏), `今天 = ${JSON.stringify(坏)}`).toBe(false)
    }
  })

  it('有效期写得不是 YYYY-MM-DD（看不出过没过期）的事实，不能判成可用', () => {
    // 典型的出错方式：数据层把 date 列读成了 Date 对象再转成字符串，或按地区习惯写了日月年
    for (const 坏 of ['31/03/2020', '3/31/2020', 'Wed Mar 31 2020', 'N/A', 'forever', '2020', '']) {
      expect(判成了可用(已确认(坏), '2026-11-25'), `有效期 = ${JSON.stringify(坏)}`).toBe(false)
    }
  })
})

// ---------------------------------------------------------------- 发布前校验（B2-12）

describe('发布前校验：每个事实引用都要指向已确认且未过期的事实', () => {
  const 今天 = '2026-11-25'
  const 账本 = new Map<string, FactState>([
    [编号(1), { status: 'CONFIRMED', valid_until: null }],
    [编号(2), { status: 'CONFIRMED', valid_until: '2030-01-01' }],
    [编号(3), { status: 'DRAFT', valid_until: null }],
    [编号(4), { status: 'REJECTED', valid_until: null }],
    [编号(5), { status: 'SUPERSEDED', valid_until: null }],
    [编号(6), { status: 'EXPIRED', valid_until: '2026-06-30' }],
    [编号(7), { status: 'CONFIRMED', valid_until: '2026-11-24' }],
    // 编号 8 不在账本里
  ])

  it('全部指向已确认且未过期的事实：通过（返回空）', () => {
    expect(checkFactRefs({ a: 引用(1), b: [引用(2), { c: 引用(1) }] }, 账本, 今天)).toEqual([])
  })

  it('没有任何引用的内容：通过', () => {
    expect(checkFactRefs({ title: 'About us', blocks: [{ text: 'Hello' }] }, 账本, 今天)).toEqual([])
    expect(checkFactRefs(null, 账本, 今天)).toEqual([])
    expect(checkFactRefs('plain', new Map(), 今天)).toEqual([])
  })

  it('原因：引用了候选事实（还没确认）', () => {
    expect(checkFactRefs({ power: 引用(3) }, 账本, 今天)).toEqual([{ pointer: '/power', factId: 编号(3), reason: 'not_confirmed' }])
  })

  it('原因：引用了已拒绝的事实', () => {
    expect(checkFactRefs({ power: 引用(4) }, 账本, 今天)).toEqual([{ pointer: '/power', factId: 编号(4), reason: 'not_confirmed' }])
  })

  it('原因：引用了已被替代的旧值', () => {
    expect(checkFactRefs({ power: 引用(5) }, 账本, 今天)).toEqual([{ pointer: '/power', factId: 编号(5), reason: 'not_confirmed' }])
  })

  it('原因：引用了状态已是“已过期”的事实', () => {
    expect(checkFactRefs({ cert: 引用(6) }, 账本, 今天)).toEqual([{ pointer: '/cert', factId: 编号(6), reason: 'expired' }])
  })

  it('原因：事实还标着已确认，但有效期已经过了（定时任务还没来得及改状态）', () => {
    expect(checkFactRefs({ cert: 引用(7) }, 账本, 今天)).toEqual([{ pointer: '/cert', factId: 编号(7), reason: 'expired' }])
  })

  it('原因：到期当天也算过期（B2-10：到期当天事实转为已过期）', () => {
    const 当天到期 = new Map<string, FactState>([[编号(1), { status: 'CONFIRMED', valid_until: 今天 }]])
    expect(checkFactRefs({ cert: 引用(1) }, 当天到期, 今天)).toEqual([{ pointer: '/cert', factId: 编号(1), reason: 'expired' }])
  })

  it('原因：账本里查不到（不存在，或是别的租户的事实）', () => {
    expect(checkFactRefs({ power: 引用(8) }, 账本, 今天)).toEqual([{ pointer: '/power', factId: 编号(8), reason: 'missing' }])
    expect(checkFactRefs({ power: 引用(1) }, new Map(), 今天)).toEqual([{ pointer: '/power', factId: 编号(1), reason: 'missing' }])
  })

  it('原因：畸形引用', () => {
    expect(checkFactRefs({ power: { $fact: 'power-18w' } }, 账本, 今天)).toEqual([{ pointer: '/power', factId: null, reason: 'malformed' }])
    expect(checkFactRefs({ power: { $fact: 编号(1), fallback: '18 W' } }, 账本, 今天)).toEqual([{ pointer: '/power', factId: null, reason: 'malformed' }])
  })

  it('多处有问题时逐处报出，位置和原因都对；好的引用不报', () => {
    const 内容 = {
      ok: 引用(1),
      specs: [{ value: 引用(3) }, { value: 引用(2) }, { value: 引用(8) }],
      'cert/ce': 引用(6),
      bad: { $fact: 'x' },
      again: 引用(3),
    }
    const 问题 = checkFactRefs(内容, 账本, 今天)
    const 按位置 = Object.fromEntries(问题.map((p) => [p.pointer, `${p.reason}:${String(p.factId)}`]))
    expect(按位置).toEqual({
      '/specs/0/value': `not_confirmed:${编号(3)}`,
      '/specs/2/value': `missing:${编号(8)}`,
      '/cert~1ce': `expired:${编号(6)}`,
      '/bad': 'malformed:null',
      '/again': `not_confirmed:${编号(3)}`,
    })
    expect(问题).toHaveLength(5)
  })

  it('有效期在今天之后的照常通过，今天之前的报过期', () => {
    const 账 = new Map<string, FactState>([
      [编号(1), { status: 'CONFIRMED', valid_until: '2026-11-26' }],
      [编号(2), { status: 'CONFIRMED', valid_until: '2026-11-24' }],
    ])
    expect(checkFactRefs([引用(1)], 账, 今天)).toEqual([])
    expect(checkFactRefs([引用(2)], 账, 今天)).toEqual([{ pointer: '/0', factId: 编号(2), reason: 'expired' }])
  })

  it('事实的有效期写得看不出过没过期时，校验不能当作通过（报出问题或报错都算守住）', () => {
    for (const 坏 of ['31/03/2020', 'Wed Mar 31 2020', 'N/A']) {
      const 账 = new Map<string, FactState>([[编号(1), { status: 'CONFIRMED', valid_until: 坏 }]])
      let 问题: FactRefProblem[]
      try {
        问题 = checkFactRefs({ cert: 引用(1) }, 账, 今天)
      } catch {
        continue
      }
      expect(问题.map((p) => p.pointer), `有效期 = ${JSON.stringify(坏)}`).toEqual(['/cert'])
    }
  })

  it('原因：有效期写坏了（不是真实存在的 YYYY-MM-DD，看不出过没过期）报 invalid_validity，不报成过期，更不当作通过', () => {
    const 坏的 = ['2027-02-30', 'N/A', '2027-02-29', '2027-13-01', '2027-04-31', '2027-3-31', '31/03/2027', 'Wed Mar 31 2027', '2027-03-31T00:00:00Z', 'forever', '']
    for (const 坏 of 坏的) {
      const 账 = new Map<string, FactState>([[编号(1), { status: 'CONFIRMED', valid_until: 坏 }]])
      expect(checkFactRefs({ cert: 引用(1) }, 账, 今天), `有效期 = ${JSON.stringify(坏)}`).toEqual([{ pointer: '/cert', factId: 编号(1), reason: 'invalid_validity' }])
    }
  })

  it('原因：有效期根本不是字符串（数据层读成了日期对象、数字，或这一列没取出来）同样报 invalid_validity', () => {
    const 坏的: unknown[] = [new Date('2099-12-31T00:00:00Z'), 20991231, undefined, {}]
    for (const 坏 of 坏的) {
      const 账 = new Map<string, FactState>([[编号(1), { status: 'CONFIRMED', valid_until: 坏 as string }]])
      expect(checkFactRefs({ cert: 引用(1) }, 账, 今天), `有效期 = ${String(坏)}`).toEqual([{ pointer: '/cert', factId: 编号(1), reason: 'invalid_validity' }])
    }
  })

  it('有效期写坏的事实混在别的引用中间：只这一处报 invalid_validity，好的引用照常通过', () => {
    const 账 = new Map<string, FactState>([...账本, [编号(30), { status: 'CONFIRMED', valid_until: '2027-02-30' }]])
    const 问题 = checkFactRefs({ ok: 引用(1), specs: [引用(2), { cert: 引用(30) }] }, 账, 今天)
    expect(问题).toEqual([{ pointer: '/specs/1/cert', factId: 编号(30), reason: 'invalid_validity' }])
  })

  it('替换时遇到有效期写坏的事实：拒绝替换（fact_unconfirmed），说明原因是 invalid_validity', () => {
    const 账 = new Map<string, ResolvableFact>([[编号(1), { status: 'CONFIRMED', valid_until: 'N/A', value: { t: 'text', text: 'CE' } }]])
    const e = 抛出的错误(() => resolveFactRefs({ cert: 引用(1) }, 账, { locale: 'en', today: 今天 }))
    expect(e.code).toBe('fact_unconfirmed')
    expect(e.details).toEqual({ problems: [{ pointer: '/cert', factId: 编号(1), reason: 'invalid_validity' }] })
  })

  it('引用里的编号大小写不同，仍对到同一条事实', () => {
    expect(checkFactRefs({ a: { $fact: 编号(1).toUpperCase() } }, 账本, 今天)).toEqual([])
    expect(checkFactRefs({ a: { $fact: 编号(3).toUpperCase() } }, 账本, 今天)).toEqual([{ pointer: '/a', factId: 编号(3), reason: 'not_confirmed' }])
  })

  it('“今天”必须是真实的日期：写错了直接报错，不稀里糊涂地放行', () => {
    for (const 坏 of ['', 'today', '2026-13-01', '2026-02-30', '2026-1-5', '25/11/2026', '2026-11-25T00:00:00Z']) {
      expect(抛出的错误(() => checkFactRefs({ a: 引用(1) }, 账本, 坏)).code, JSON.stringify(坏)).toBe('invalid_input')
    }
  })
})

// ---------------------------------------------------------------- 按语言格式化（C1-03、C5-03）

describe('事实的值按语言格式化', () => {
  it('文本原样输出，不随语言变', () => {
    const v: FactValue = { t: 'text', text: 'Shenzhen Brightway Lighting Co., Ltd.' }
    for (const 语言 of ['en', 'de', 'zh-CN', 'ar']) expect(formatFactValue(v, 语言)).toBe('Shenzhen Brightway Lighting Co., Ltd.')
  })

  it('数值按地区格式化：英文 1,234.5，德文 1.234,5；单位跟在后面，不翻译', () => {
    const v: FactValue = { t: 'number', n: 1234.5, unit: 'W' }
    const 英 = formatFactValue(v, 'en')
    const 德 = formatFactValue(v, 'de')
    expect(英).toContain('1,234.5')
    expect(英).toContain('W')
    expect(英.indexOf('1,234.5')).toBeLessThan(英.lastIndexOf('W'))
    expect(德).toContain('1.234,5')
    expect(德).toContain('W')
    expect(formatFactValue(v, 'zh-CN')).toContain('1,234.5')
  })

  it('小数不被悄悄抹掉', () => {
    expect(formatFactValue({ t: 'number', n: 0.95 }, 'en')).toBe('0.95')
    expect(formatFactValue({ t: 'number', n: 0.95 }, 'de')).toBe('0,95')
    expect(formatFactValue({ t: 'number', n: 18 }, 'en')).toBe('18')
    expect(formatFactValue({ t: 'number', n: -20, unit: '°C' }, 'en')).toContain('20')
    expect(formatFactValue({ t: 'number', n: -20, unit: '°C' }, 'en')).toMatch(/^[-−]/)
  })

  it('格式化只换写法、不改数值：小数位再多也不四舍五入，极小的数不显示成别的数（B2 验收：事实错误为零）', () => {
    expect(formatFactValue({ t: 'number', n: 1.23456789 }, 'en')).toBe('1.23456789')
    expect(formatFactValue({ t: 'number', n: 1.23456789 }, 'de')).toBe('1,23456789')
    // 商户确认的是 0.0000005 A：显示成 0.000001 A 就是把数值翻了一倍，显示成 0 A 就是把它抹掉了
    const 极小 = formatFactValue({ t: 'number', n: 0.0000005, unit: 'A' }, 'en')
    expect(极小).toContain('0.0000005')
    expect(极小).toContain('A')
    const 范围 = formatFactValue({ t: 'range', min: 0.0000001, max: 0.0000004, unit: 'A' }, 'en')
    expect(范围).toContain('0.0000001')
    expect(范围).toContain('0.0000004')
    expect(formatFactValue({ t: 'list', items: [0.12345678, 2] }, 'en')).toContain('0.12345678')
  })

  it('大的整数逐位显示，不变成科学计数法', () => {
    expect(formatFactValue({ t: 'number', n: 1_250_000, unit: 'pcs' }, 'en')).toContain('1,250,000')
    expect(formatFactValue({ t: 'number', n: 9_007_199_254_740_991 }, 'en')).toBe('9,007,199,254,740,991')
    expect(formatFactValue({ t: 'number', n: 1_250_000 }, 'en')).not.toMatch(/e/i)
  })

  it('范围：两端和单位都在，下限在前', () => {
    const 文字 = formatFactValue({ t: 'range', min: 3000, max: 6500, unit: 'K' }, 'en')
    expect(文字).toContain('3,000')
    expect(文字).toContain('6,500')
    expect(文字).toContain('K')
    expect(文字.indexOf('3,000')).toBeLessThan(文字.indexOf('6,500'))
    const 德 = formatFactValue({ t: 'range', min: 3000, max: 6500, unit: 'K' }, 'de')
    expect(德).toContain('3.000')
    expect(德).toContain('6.500')
  })

  it('范围：只有下限、只有上限、确切数值，三者显示出来必须分得清', () => {
    const 下限 = formatFactValue({ t: 'range', min: 500, unit: 'pcs' }, 'en')
    const 上限 = formatFactValue({ t: 'range', max: 500, unit: 'pcs' }, 'en')
    const 确切 = formatFactValue({ t: 'number', n: 500, unit: 'pcs' }, 'en')
    for (const s of [下限, 上限, 确切]) {
      expect(s).toContain('500')
      expect(s).toContain('pcs')
    }
    expect(下限).not.toBe(上限)
    expect(下限).not.toBe(确切)
    expect(上限).not.toBe(确切)
  })

  it('枚举：有这门语言的叫法就用叫法，没有就显示代码', () => {
    const v: FactValue = { t: 'enum', code: 'ip65' }
    expect(formatFactValue(v, 'en', { enumLabels: { ip65: 'IP65 (dust-tight, water jets)', ip44: 'IP44' } })).toBe('IP65 (dust-tight, water jets)')
    expect(formatFactValue(v, 'zh-CN', { enumLabels: { ip65: 'IP65 防尘防水' } })).toBe('IP65 防尘防水')
    expect(formatFactValue(v, 'en')).toContain('ip65')
    expect(formatFactValue(v, 'en', { enumLabels: { ip44: 'IP44' } })).toContain('ip65')
  })

  it('日期按语言写：中文是“2027年3月31日”，英文里有年份和日', () => {
    const v: FactValue = { t: 'date', date: '2027-03-31' }
    expect(formatFactValue(v, 'zh-CN')).toContain('2027年3月31日')
    const 英 = formatFactValue(v, 'en')
    expect(英).toContain('2027')
    expect(英).toContain('31')
    expect(英).not.toBe(formatFactValue(v, 'zh-CN'))
  })

  it('日期不因服务器所在时区偏一天', () => {
    const 原时区 = process.env.TZ
    try {
      for (const 时区 of ['Pacific/Honolulu', 'Pacific/Kiritimati', 'Asia/Ho_Chi_Minh', 'UTC']) {
        process.env.TZ = 时区
        expect(formatFactValue({ t: 'date', date: '2027-03-31' }, 'zh-CN'), 时区).toContain('2027年3月31日')
        expect(formatFactValue({ t: 'date', date: '2027-01-01' }, 'zh-CN'), 时区).toContain('2027年1月1日')
        expect(formatFactValue({ t: 'date', date: '2026-12-31' }, 'zh-CN'), 时区).toContain('2026年12月31日')
      }
    } finally {
      if (原时区 === undefined) delete process.env.TZ
      else process.env.TZ = 原时区
    }
  })

  it('布尔按语言显示：是与否分得清，中文和英文的写法不同', () => {
    const 英是 = formatFactValue({ t: 'boolean', b: true }, 'en')
    const 英否 = formatFactValue({ t: 'boolean', b: false }, 'en')
    const 中是 = formatFactValue({ t: 'boolean', b: true }, 'zh-CN')
    const 中否 = formatFactValue({ t: 'boolean', b: false }, 'zh-CN')
    for (const s of [英是, 英否, 中是, 中否]) expect(s.length).toBeGreaterThan(0)
    expect(英是).not.toBe(英否)
    expect(中是).not.toBe(中否)
    expect(中是).not.toBe(英是)
    expect(中否).not.toBe(英否)
    // 不把程序里的 true / false 直接给买家看
    for (const s of [英是, 英否, 中是, 中否]) expect(s).not.toMatch(/^(true|false)$/)
  })

  it('布尔的是与否不能颠倒：“否”的写法带否定词，“是”的写法不带', () => {
    const 英文否定 = /\b(no|not|none)\b/i
    const 中文否定 = /[否不无没]/
    expect(formatFactValue({ t: 'boolean', b: false }, 'en')).toMatch(英文否定)
    expect(formatFactValue({ t: 'boolean', b: true }, 'en')).not.toMatch(英文否定)
    expect(formatFactValue({ t: 'boolean', b: false }, 'zh-CN')).toMatch(中文否定)
    expect(formatFactValue({ t: 'boolean', b: true }, 'zh-CN')).not.toMatch(中文否定)
    // 没有专门写法的语言，也不能把是与否弄反
    expect(formatFactValue({ t: 'boolean', b: false }, 'sw')).not.toBe(formatFactValue({ t: 'boolean', b: true }, 'en'))
  })

  it('没有专门写法的语言，布尔也有输出', () => {
    expect(formatFactValue({ t: 'boolean', b: true }, 'sw').length).toBeGreaterThan(0)
    expect(formatFactValue({ t: 'boolean', b: true }, 'sw')).not.toBe(formatFactValue({ t: 'boolean', b: false }, 'sw'))
  })

  it('列表：每一项都在，顺序不变；数值项按地区格式化', () => {
    const 文字 = formatFactValue({ t: 'list', items: ['CE', 'RoHS', 'UL'] }, 'en')
    expect(文字.indexOf('CE')).toBeGreaterThanOrEqual(0)
    expect(文字.indexOf('CE')).toBeLessThan(文字.indexOf('RoHS'))
    expect(文字.indexOf('RoHS')).toBeLessThan(文字.indexOf('UL'))
    expect(文字).not.toBe('CERoHSUL')
    const 数 = formatFactValue({ t: 'list', items: [1100, 2200.5] }, 'de')
    expect(数).toContain('1.100')
    expect(数).toContain('2.200,5')
  })
})

// ---------------------------------------------------------------- 格式化不改数值（C5-03、B2 验收）

describe('格式化只换写法、不改数值：显示出来的数必须就是商户确认的那个数', () => {
  /** 这门语言的千分位、小数点、负号的写法：按 Intl 自己报出的部件取，不在测试里写死 */
  const 符号 = (语言: string): { 千分位: string; 小数点: string; 负号: string } => {
    const 部件 = new Intl.NumberFormat(语言).formatToParts(-1234567.5)
    const 取 = (type: string): string => 部件.find((p) => p.type === type)?.value ?? ''
    return { 千分位: 取('group'), 小数点: 取('decimal'), 负号: 取('minusSign') }
  }
  /** 把按地区写出来的数还原成普通的十进制写法：去掉千分位，负号换回 "-"，小数点换回 "." */
  const 还原 = (文字: string, 语言: string): string => {
    const { 千分位, 小数点, 负号 } = 符号(语言)
    let s = 文字
    if (千分位) s = s.split(千分位).join('')
    if (负号) s = s.split(负号).join('-')
    if (小数点) s = s.split(小数点).join('.')
    return s
  }
  const 数值 = (n: number, 语言: string): string => formatFactValue({ t: 'number', n }, 语言)

  it('十五位有效数字的小数原样显示，不四舍五入：0.123456789012345', () => {
    expect(数值(0.123456789012345, 'en')).toBe('0.123456789012345')
    expect(数值(0.123456789012345, 'de')).toBe('0,123456789012345')
    expect(数值(123456789.123456, 'en')).toBe('123,456,789.123456')
  })

  it('极小的数逐位显示，不显示成 0：1e-21 显示成 0.000000000000000000001', () => {
    expect(数值(1e-21, 'en')).toBe('0.000000000000000000001')
    expect(数值(-1e-21, 'en')).toMatch(/^[-−]0\.000000000000000000001$/)
    expect(数值(1e-21, 'de')).toBe('0,000000000000000000001')
  })

  it('极大的数逐位显示，不出现指数写法：1e21', () => {
    expect(数值(1e21, 'en')).toBe('1,000,000,000,000,000,000,000')
    expect(数值(1e21, 'en')).not.toMatch(/e/i)
    expect(数值(1.2345e25, 'en')).toBe('12,345,000,000,000,000,000,000,000')
    // 能表示的最大的数，同样一位一位写出来
    const 最大 = 数值(Number.MAX_VALUE, 'en')
    expect(最大).not.toMatch(/e/i)
    expect(还原(最大, 'en')).toBe(`17976931348623157${'0'.repeat(292)}`)
  })

  // 每种语言只换小数点、千分位和负号的写法：还原回普通写法以后，一位数字都不能差
  const 原值: readonly (readonly [number, string])[] = [
    [1234567.125, '1234567.125'],
    [0.123456789012345, '0.123456789012345'],
    [-9876543.21, '-9876543.21'],
    [1e21, '1000000000000000000000'],
    [1e-21, '0.000000000000000000001'],
    [5e-7, '0.0000005'],
    [-0.000000123, '-0.000000123'],
    [1.2345e25, '12345000000000000000000000'],
    [9_007_199_254_740_991, '9007199254740991'],
    [1.23456789, '1.23456789'],
  ]
  it.each(['en', 'de', 'fr', 'es', 'pt', 'ru', 'zh-CN', 'zh-TW', 'ja', 'ko', 'vi', 'id', 'ms', 'th'])('%s：只换小数点、千分位与负号的写法，数字一位不差', (语言) => {
    for (const [n, 普通写法] of 原值) {
      const 文字 = 数值(n, 语言)
      expect(文字, `${String(n)} 在 ${语言} 下写成 ${文字}`).not.toMatch(/e/i)
      expect(还原(文字, 语言), `${String(n)} 在 ${语言} 下写成 ${文字}`).toBe(普通写法)
    }
  })

  it('范围与列表里的数同样逐位显示', () => {
    const 范围 = formatFactValue({ t: 'range', min: 1e-21, max: 0.123456789012345, unit: 'A' }, 'en')
    expect(范围).toContain('0.000000000000000000001')
    expect(范围).toContain('0.123456789012345')
    const 列表 = formatFactValue({ t: 'list', items: [1e21, 0.123456789012345] }, 'en')
    expect(列表).toContain('1,000,000,000,000,000,000,000')
    expect(列表).toContain('0.123456789012345')
  })

  it('小数部分超过 100 位的数显示不了原值：抛应用错误，不显示成 0，也不四舍五入', () => {
    for (const n of [1e-101, 1.5e-101, -1e-101, 1.234e-120, 1e-200, Number.MIN_VALUE]) {
      for (const 语言 of ['en', 'de']) {
        expect(() => 数值(n, 语言), `${String(n)}（${语言}）`).toThrow(AppError)
      }
      expect(() => formatFactValue({ t: 'range', min: n, max: 1 }, 'en'), `范围下限 ${String(n)}`).toThrow(AppError)
      expect(() => formatFactValue({ t: 'list', items: ['CE', n] }, 'en'), `列表里的 ${String(n)}`).toThrow(AppError)
    }
  })

  it('小数部分正好 100 位（1e-100）：要么逐位显示原值，要么抛应用错误，不能显示成 0 或四舍五入', () => {
    let 文字: string
    try {
      文字 = 数值(1e-100, 'en')
    } catch (e) {
      expect(e).toBeInstanceOf(AppError)
      return
    }
    expect(文字).toBe(`0.${'0'.repeat(99)}1`)
  })

  it('替换内容里的事实时遇到显示不了原值的数：整份拒绝（应用错误），不把四舍五入后的数放出去', () => {
    const 账 = new Map<string, ResolvableFact>([[编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 1e-101, unit: 'A' } }]])
    expect(() => resolveFactRefs({ current: 引用(1) }, 账, { locale: 'en', today: '2026-11-25' })).toThrow(AppError)
  })
})

describe('toPlainDecimal：把数写成不带指数的十进制', () => {
  /** 有效数字：去掉指数、符号、小数点，再去掉首尾的 0 */
  const 有效数字 = (s: string): string =>
    (s.split(/e/i)[0] ?? '')
      .replace(/[-+.]/g, '')
      .replace(/^0+/, '')
      .replace(/0+$/, '')

  // [写法, 期望, 数]
  const 例子: readonly (readonly [string, string, number])[] = [
    ['5e-7', '0.0000005', 5e-7],
    ['-0', '0', -0],
    ['0', '0', 0],
    ['1e21', '1000000000000000000000', 1e21],
    ['1e-21', '0.000000000000000000001', 1e-21],
    ['-1.5e-10', '-0.00000000015', -1.5e-10],
    ['1.2345e25', '12345000000000000000000000', 1.2345e25],
    ['1.23456789', '1.23456789', 1.23456789],
    ['0.1', '0.1', 0.1],
    ['123.456', '123.456', 123.456],
    ['-42', '-42', -42],
  ]
  it.each(例子)('%s 写成 %s', (_写法, 期望, n) => {
    expect(toPlainDecimal(n)).toBe(期望)
  })

  it('写出来的十进制能还原成同一个数，不带指数，有效数字与 String(n) 相同（不展开二进制的近似值）', () => {
    for (const n of [Number.MIN_VALUE, Number.MAX_VALUE, Number.EPSILON, 1 / 3, Math.PI, -2.5e-300, 1e300, 0.1 + 0.2, 1.23456789, 2 ** 60]) {
      const s = toPlainDecimal(n)
      expect(s, String(n)).not.toMatch(/e/i)
      expect(Number(s), String(n)).toBe(n)
      expect(有效数字(s), String(n)).toBe(有效数字(String(n)))
    }
  })

  it('不是有限的数（NaN、无穷大）：抛应用错误，不写成 "NaN"、"Infinity"', () => {
    for (const n of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => toPlainDecimal(n), String(n)).toThrow(AppError)
    }
  })
})

// ---------------------------------------------------------------- 语言标签写坏了

describe('语言标签写坏了（zh_CN、空串……）：用不到数字格式的照常返回；用得到的抛 invalid_input，不抛 RangeError', () => {
  const 坏语言 = ['zh_CN', '', 'en_US', '-']

  it.each(坏语言.map((l) => [JSON.stringify(l), l] as const))('%s：文本、枚举、布尔照常返回', (_名, 语言) => {
    expect(formatFactValue({ t: 'text', text: 'Shenzhen Brightway Lighting Co., Ltd.' }, 语言)).toBe('Shenzhen Brightway Lighting Co., Ltd.')
    expect(formatFactValue({ t: 'enum', code: 'ip65' }, 语言, { enumLabels: { ip65: 'IP65' } })).toBe('IP65')
    expect(formatFactValue({ t: 'enum', code: 'ip65' }, 语言)).toContain('ip65')
    const 是 = formatFactValue({ t: 'boolean', b: true }, 语言)
    const 否 = formatFactValue({ t: 'boolean', b: false }, 语言)
    expect(是.length).toBeGreaterThan(0)
    expect(否.length).toBeGreaterThan(0)
    expect(是).not.toBe(否)
  })

  const 要格式化数字的: readonly (readonly [string, FactValue])[] = [
    ['数值', { t: 'number', n: 18, unit: 'W' }],
    ['范围（两端）', { t: 'range', min: 3000, max: 6500, unit: 'K' }],
    ['范围（只有下限）', { t: 'range', min: 500, unit: 'pcs' }],
    ['列表里的数', { t: 'list', items: ['CE', 110] }],
    ['日期', { t: 'date', date: '2027-03-31' }],
  ]
  for (const 语言 of 坏语言) {
    it.each(要格式化数字的)(`${JSON.stringify(语言)}：%s 抛应用错误 invalid_input`, (_名, 值) => {
      const e = 抛出的错误(() => formatFactValue(值, 语言))
      expect(e.code).toBe('invalid_input')
      expect(e.status).toBe(400)
    })
  }

  it('替换内容里的事实时语言标签写坏：同样是应用错误 invalid_input，不是 RangeError', () => {
    const 账 = new Map<string, ResolvableFact>([[编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 36, unit: 'W' } }]])
    const e = 抛出的错误(() => resolveFactRefs({ power: 引用(1) }, 账, { locale: 'zh_CN', today: '2026-11-25' }))
    expect(e.code).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- 环状对象

describe('环状对象：扫描与校验在有限时间内返回，把环所在的位置报成畸形', () => {
  // 从 JSON 解析出来的内容不会有环，但进程内直接传进来的对象可能有。没有防环的遍历会永远停不下来——
  // 同步的死循环在本进程里没法被测试超时打断（整个测试文件会卡死），所以放到子进程里跑，限时 20 秒，卡住就到点杀掉，测试明确失败。
  const 源码 = new URL('../src/index.ts', import.meta.url).href
  const 脚本 = `
const { checkFactRefs, scanFactRefs, resolveFactRefs, AppError } = await import(${JSON.stringify(源码)})
const today = '2026-11-25'
const id1 = ${JSON.stringify(编号(1))}
const id3 = ${JSON.stringify(编号(3))}
const out = {}
const a = { x: null }; a.x = a
out.object = { scan: scanFactRefs(a), problems: checkFactRefs(a, new Map(), today) }
const list = []; list.push(list)
out.array = { scan: scanFactRefs(list), problems: checkFactRefs(list, new Map(), today) }
const page = { title: 'x', spec: { $fact: id3 }, ok: { $fact: id1 }, nested: { list: [] } }
page.nested.list.push(page)
const facts = new Map([[id1, { status: 'CONFIRMED', valid_until: null }], [id3, { status: 'DRAFT', valid_until: null }]])
out.mixed = { scan: scanFactRefs(page), problems: checkFactRefs(page, facts, today) }
try {
  resolveFactRefs(a, new Map(), { locale: 'en', today })
  out.resolve = 'returned'
} catch (e) {
  out.resolve = e instanceof AppError ? 'AppError' : 'other:' + String(e && e.name)
}
process.stdout.write(JSON.stringify(out))
`
  type 扫描 = { refs: FactRefLocation[]; malformed: string[] }
  let 结果: { object: { scan: 扫描; problems: FactRefProblem[] }; array: { scan: 扫描; problems: FactRefProblem[] }; mixed: { scan: 扫描; problems: FactRefProblem[] }; resolve: string } | undefined
  let 失败: Error | undefined
  /** 子进程只跑一次，几条用例共用结果；失败也记下来，不让每条用例各等 20 秒 */
  const 跑 = (): NonNullable<typeof 结果> => {
    if (结果) return 结果
    if (失败) throw 失败
    // 子进程直接加载 src 下的 .ts：Node 22.18 起默认能去掉类型注解，22.12 到 22.17 要显式打开（package.json 要求 node >= 22.12）
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', 脚本], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' })
    const 超时 = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.signal === 'SIGKILL'
    if (超时) 失败 = new Error('遇到环状对象 20 秒还没返回：遍历没有防环，停不下来')
    else if (r.status !== 0) 失败 = new Error(`子进程出错（退出码 ${String(r.status)}）：${r.stderr}`)
    if (失败) throw 失败
    结果 = JSON.parse(r.stdout) as NonNullable<typeof 结果>
    return 结果
  }
  const 按位置 = <T extends { pointer: string }>(xs: readonly T[]): T[] => [...xs].sort((p, q) => (p.pointer < q.pointer ? -1 : p.pointer > q.pointer ? 1 : 0))

  it('const a = { x: null }; a.x = a：扫描报出 /x 是畸形，没有引用', () => {
    expect(跑().object.scan).toEqual({ refs: [], malformed: ['/x'] })
  })

  it('同一个对象交给发布前校验：返回而不是卡住，/x 报成 malformed', () => {
    expect(跑().object.problems).toEqual([{ pointer: '/x', factId: null, reason: 'malformed' }])
  })

  it('数组里放着它自己：/0 报成畸形', () => {
    expect(跑().array.scan).toEqual({ refs: [], malformed: ['/0'] })
    expect(跑().array.problems).toEqual([{ pointer: '/0', factId: null, reason: 'malformed' }])
  })

  it('环藏在深处、旁边还有引用：环所在的位置报畸形，别的引用照常找到、照常核对', () => {
    const { scan, problems } = 跑().mixed
    expect(scan.malformed).toEqual(['/nested/list/0'])
    expect(按位置(scan.refs)).toEqual([
      { pointer: '/ok', factId: 编号(1) },
      { pointer: '/spec', factId: 编号(3) },
    ])
    expect(按位置(problems)).toEqual([
      { pointer: '/nested/list/0', factId: null, reason: 'malformed' },
      { pointer: '/spec', factId: 编号(3), reason: 'not_confirmed' },
    ])
  })

  it('替换环状内容：以应用错误拒绝，不卡住、不撑爆调用栈', () => {
    expect(跑().resolve).toBe('AppError')
  })
})

// ---------------------------------------------------------------- 共用对象（裁定 R-033）

describe('同一个对象被内容里两处共用（不成环）：不算畸形，两处都照常扫描、各报一条（R-033）', () => {
  // 进程内的调用方可能把同一个对象放到两处（例如迁移函数把同一个事实引用复制到两个属性）。这不是环，扫描停得下来：
  // 两处都要照常扫描、各报一条引用（各带自己的位置），发布前校验对两处都按事实状态判断。
  // 这里的内容都没有环，就算实现退化也不会卡死，所以直接在本进程里跑。
  const 今天 = '2026-11-25'
  const 账本 = new Map<string, FactState>([
    [编号(1), { status: 'CONFIRMED', valid_until: null }],
    [编号(2), { status: 'CONFIRMED', valid_until: '2030-01-01' }],
    [编号(3), { status: 'DRAFT', valid_until: null }],
    [编号(6), { status: 'EXPIRED', valid_until: '2026-06-30' }],
    [编号(7), { status: 'CONFIRMED', valid_until: '2026-11-24' }],
    // 编号 8 不在账本里
  ])
  /** 把共用的对象展开成各自独立的副本：JSON 往返一次，得到一棵没有任何共用的树（内容里没有环时才能这样做） */
  const 展开 = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  const 位置 = (xs: readonly { pointer: string }[]): string[] => xs.map((x) => x.pointer).sort()
  const 按位置 = <T extends { pointer: string }>(xs: readonly T[]): T[] => [...xs].sort((p, q) => (p.pointer < q.pointer ? -1 : p.pointer > q.pointer ? 1 : 0))

  it('同一个引用对象放在两个属性上（迁移函数把引用复制到两处）：两处各报一条、各带自己的位置，没有畸形', () => {
    const 引 = 引用(1)
    const 内容 = { power: 引, summary: { power: 引 } }
    // 先核对测试数据本身：两处确实是同一个对象
    expect(内容.summary.power).toBe(内容.power)
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    expect(按位置(refs)).toEqual([
      { pointer: '/power', factId: 编号(1) },
      { pointer: '/summary/power', factId: 编号(1) },
    ])
  })

  it('同一个引用对象在数组里出现三次：三处都报', () => {
    const 引 = 引用(2)
    const { refs, malformed } = scanFactRefs({ list: [引, 引, 引] })
    expect(malformed).toEqual([])
    expect(位置(refs)).toEqual(['/list/0', '/list/1', '/list/2'])
    expect(refs.every((r) => r.factId === 编号(2))).toBe(true)
  })

  it('根本身是数组、里面放同一个引用对象两次：两处都报', () => {
    const 引 = 引用(1)
    expect(scanFactRefs([引, 引])).toEqual({
      refs: [
        { pointer: '/0', factId: 编号(1) },
        { pointer: '/1', factId: 编号(1) },
      ],
      malformed: [],
    })
  })

  it('共用的是装着引用的对象（同一个规格行出现在两张表里）：里面的每个引用两处都报', () => {
    const 规格行 = { label: 'Power', value: 引用(1), cct: 引用(2) }
    const 内容 = { specs: [规格行, 规格行], hero: { highlight: 规格行 } }
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    expect(位置(refs)).toEqual(['/hero/highlight/cct', '/hero/highlight/value', '/specs/0/cct', '/specs/0/value', '/specs/1/cct', '/specs/1/value'])
  })

  it('菱形共用（两条路径汇到同一个对象）：不是环，两条路径上都报', () => {
    const 叶子 = { v: 引用(1) }
    const 内容 = { left: { leaf: 叶子 }, right: { leaf: 叶子 } }
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    expect(位置(refs)).toEqual(['/left/leaf/v', '/right/leaf/v'])
  })

  it('同一个对象在不同深度共用（一处在顶层，一处藏在深处）：先见过不等于成环，两处都报', () => {
    const 引 = 引用(1)
    const 内容 = { top: 引, deep: { a: [{ b: [[引]] }] } }
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    expect(位置(refs)).toEqual(['/deep/a/0/b/0/0', '/top'])
  })

  it('兄弟属性指向同一个子对象（不是指回祖先）：不是环', () => {
    const 子 = { cert: 引用(2) }
    const 内容: Record<string, unknown> = { a: 子, b: { inner: 子, again: 子 } }
    const { refs, malformed } = scanFactRefs(内容)
    expect(malformed).toEqual([])
    expect(位置(refs)).toEqual(['/a/cert', '/b/again/cert', '/b/inner/cert'])
  })

  it('共用的畸形引用对象：两处都报畸形（照常扫描，不因为第二次见到就放过）', () => {
    const 坏 = { $fact: 'not-a-uuid' }
    const 内容 = { a: 坏, b: [坏], c: { d: 坏 } }
    const { refs, malformed } = scanFactRefs(内容)
    expect(refs).toEqual([])
    expect([...malformed].sort()).toEqual(['/a', '/b/0', '/c/d'])
  })

  it('共用对象的扫描结果，与把它展开成各自独立的副本以后的扫描结果完全一样（位置、编号、先后、畸形都一样）', () => {
    const 引 = 引用(1)
    const 坏 = { $fact: 编号(2), extra: true }
    const 规格行 = { value: 引, cert: 引用(3), bad: 坏 }
    const 内容 = { a: 引, rows: [规格行, { nested: 规格行 }, 规格行], b: { c: 引, d: [引, [引]] }, bad1: 坏, bad2: [坏], 'x/y': 规格行 }
    const 共用的结果 = scanFactRefs(内容)
    expect(共用的结果).toEqual(scanFactRefs(展开(内容)))
    // 防止上面的比较是“两边都空”：引用 = 顶层 1 + 三处规格行各 2 + b 里 3 + x/y 里 2；畸形 = 四处规格行里的 bad 各 1 + bad1 + bad2
    expect(共用的结果.refs).toHaveLength(12)
    expect(共用的结果.malformed).toHaveLength(6)
  })

  it('报出的每个位置，按 RFC 6901 从根取值，取到的正是那个引用', () => {
    const 引 = 引用(1)
    const 规格行 = { 'a/b': 引, '~k': [引用(2), 引] }
    const 内容 = { rows: [规格行, 规格行], top: 引 }
    const { refs } = scanFactRefs(内容)
    expect(refs).toHaveLength(7)
    for (const r of refs) expect(按指针取值(内容, r.pointer), r.pointer).toEqual({ $fact: r.factId })
  })

  it('扫描不改动传入的内容，共用关系也不被拆开', () => {
    const 引 = 引用(1)
    const 内容 = { a: 引, b: [引] }
    const 前 = JSON.stringify(内容)
    scanFactRefs(内容)
    expect(JSON.stringify(内容)).toBe(前)
    expect(内容.b[0]).toBe(内容.a)
  })

  it('发布前校验：共用的引用指向已确认且未过期的事实时，两处都没问题（返回空）', () => {
    const 引 = 引用(1)
    const 有有效期的 = 引用(2)
    const 规格行 = { power: 引, cct: 有有效期的 }
    expect(checkFactRefs({ a: 引, b: [引, { c: 引 }] }, 账本, 今天)).toEqual([])
    expect(checkFactRefs({ rows: [规格行, 规格行], hero: 规格行 }, 账本, 今天)).toEqual([])
    expect(checkFactRefs([有有效期的, 有有效期的], 账本, 今天)).toEqual([])
  })

  it('发布前校验：共用的引用指向没确认、已过期、过了有效期、查不到的事实时，两处各报一条，原因按事实状态，不报畸形', () => {
    const 候选 = 引用(3)
    const 已过期 = 引用(6)
    const 过了有效期 = 引用(7)
    const 查不到 = 引用(8)
    const 内容 = { a: 候选, b: { c: 候选 }, d: 已过期, e: [已过期], f: 过了有效期, g: 过了有效期, h: 查不到, i: { j: 查不到 } }
    expect(按位置(checkFactRefs(内容, 账本, 今天))).toEqual([
      { pointer: '/a', factId: 编号(3), reason: 'not_confirmed' },
      { pointer: '/b/c', factId: 编号(3), reason: 'not_confirmed' },
      { pointer: '/d', factId: 编号(6), reason: 'expired' },
      { pointer: '/e/0', factId: 编号(6), reason: 'expired' },
      { pointer: '/f', factId: 编号(7), reason: 'expired' },
      { pointer: '/g', factId: 编号(7), reason: 'expired' },
      { pointer: '/h', factId: 编号(8), reason: 'missing' },
      { pointer: '/i/j', factId: 编号(8), reason: 'missing' },
    ])
  })

  it('发布前校验：共用的规格行里一个引用可用、一个不可用——只有不可用的那个在两处各报一条', () => {
    const 规格行 = { power: 引用(1), cert: 引用(3) }
    expect(按位置(checkFactRefs({ x: 规格行, y: [规格行] }, 账本, 今天))).toEqual([
      { pointer: '/x/cert', factId: 编号(3), reason: 'not_confirmed' },
      { pointer: '/y/0/cert', factId: 编号(3), reason: 'not_confirmed' },
    ])
  })

  it('发布前校验：共用内容的结果，与展开成各自独立的副本以后的结果完全一样', () => {
    const 规格行 = { power: 引用(1), cert: 引用(3), lapsed: 引用(7), gone: 引用(8), bad: { $fact: 'x' } }
    const 内容 = { rows: [规格行, 规格行], hero: { row: 规格行 }, top: 规格行.cert }
    const 问题 = checkFactRefs(内容, 账本, 今天)
    expect(问题).toEqual(checkFactRefs(展开(内容), 账本, 今天))
    // 三处规格行 × 四个有问题的引用（候选、过了有效期、查不到、畸形），再加顶层共用的候选引用
    expect(问题).toHaveLength(13)
  })

  it('替换：共用的已确认引用两处都换成格式化后的值，不当作畸形拒绝', () => {
    const 账 = new Map<string, ResolvableFact>([[编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 36, unit: 'W' } }]])
    const 引 = 引用(1)
    const 规格行 = { label: 'Power', value: 引 }
    const 结果 = resolveFactRefs({ power: 引, summary: { power: 引 }, list: [引, 引], rows: [规格行, 规格行] }, 账, { locale: 'en', today: 今天 })
    const 文字 = formatFactValue({ t: 'number', n: 36, unit: 'W' }, 'en')
    expect(结果).toEqual({
      power: 文字,
      summary: { power: 文字 },
      list: [文字, 文字],
      rows: [
        { label: 'Power', value: 文字 },
        { label: 'Power', value: 文字 },
      ],
    })
  })

  it('替换：共用的引用指向候选事实时拒绝（fact_unconfirmed），报的是两处 not_confirmed，不是畸形', () => {
    const 账 = new Map<string, ResolvableFact>([
      [编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 36, unit: 'W' } }],
      [编号(20), { status: 'DRAFT', valid_until: null, value: { t: 'text', text: 'UNCONFIRMED-DRAFT-VALUE-9911' } }],
    ])
    const 候选 = 引用(20)
    const e = 抛出的错误(() => resolveFactRefs({ ok: 引用(1), a: 候选, b: [候选] }, 账, { locale: 'en', today: 今天 }))
    expect(e.code).toBe('fact_unconfirmed')
    const 问题 = (e.details as { problems: FactRefProblem[] }).problems
    expect(按位置(问题)).toEqual([
      { pointer: '/a', factId: 编号(20), reason: 'not_confirmed' },
      { pointer: '/b/0', factId: 编号(20), reason: 'not_confirmed' },
    ])
  })
})

describe('真正的环仍报畸形、很深的共用对象也扫得完：都在有限时间内返回（R-033，子进程里限时跑）', () => {
  // 只有对象出现在自己的祖先里才是环：环所在的位置报畸形并停止深入，其余照常扫描。
  // 这些用例一旦退化（不防环，或防环的办法有问题）就可能永远停不下来；同步的死循环在本进程里没法被测试超时打断，
  // 所以和上面的环状对象一样放到子进程里跑，限时 20 秒，卡住就到点杀掉，测试明确失败，不会卡死整个测试文件。
  // 真正的环与很深的共用对象分两个子进程跑：哪一类卡住了，看失败的是哪一组就知道。
  const 源码 = new URL('../src/index.ts', import.meta.url).href
  /** 两段脚本共用的开头：加载实现、准备事实、扫描并校验、看替换的结果、往外一层层包 */
  const 前言 = `
const { checkFactRefs, scanFactRefs, resolveFactRefs, AppError } = await import(${JSON.stringify(源码)})
const today = '2026-11-25'
const id1 = ${JSON.stringify(编号(1))}
const id3 = ${JSON.stringify(编号(3))}
const facts = new Map([[id1, { status: 'CONFIRMED', valid_until: null }], [id3, { status: 'DRAFT', valid_until: null }]])
const run = (content) => ({ scan: scanFactRefs(content), problems: checkFactRefs(content, facts, today) })
const resolveOutcome = (content) => {
  try {
    resolveFactRefs(content, new Map(), { locale: 'en', today })
    return 'returned'
  } catch (e) {
    return e instanceof AppError ? 'AppError' : 'other:' + String(e && e.name)
  }
}
// 一层数组、一层对象地往外包：从里往外数第 i 层（0 起），偶数层包成 [当前]，奇数层包成 { k: 当前 }
const nest = (core, depth) => {
  let cur = core
  for (let i = 0; i < depth; i++) cur = i % 2 === 0 ? [cur] : { k: cur }
  return cur
}
const out = {}
`
  /** 真正的环：对象出现在自己的祖先里 */
  const 环脚本 = `${前言}
{ // 间接的环：a.b.c = a
  const a = { b: { c: null } }
  a.b.c = a
  out.indirect = { ...run(a), resolve: resolveOutcome(a) }
}
{ // 间接的环，旁边还有引用
  const page = { spec: { $fact: id1 }, b: { c: { d: null, cert: { $fact: id3 } } } }
  page.b.c.d = page
  out.indirectWithRefs = run(page)
}
{ // 数组里的环：外层数组里套着的数组，又装着外层数组
  const outer = [[], 'x']
  outer[0].push(outer)
  out.arrayIndirect = { ...run(outer), resolve: resolveOutcome(outer) }
}
{ // 数组里的环：数组的第二项是它自己，第一项是引用
  const list = [{ $fact: id1 }, null]
  list[1] = list
  out.arraySelfSecond = run(list)
}
{ // 对象和数组混着成环：root.items[0].owner = root
  const root = { items: [{ owner: null, ref: { $fact: id1 } }] }
  root.items[0].owner = root
  out.arrayObject = run(root)
}
{ // 两条路径进入同一个环：root.left 与 root.right 是同一个对象 n，n.up 指回 root
  const n = { up: null }
  const root = { left: n, right: n }
  n.up = root
  out.twoPaths = run(root)
}
{ // 自己成环的对象被两处共用
  const loop = { v: { $fact: id1 }, next: null }
  loop.next = loop
  out.sharedLoop = run({ a: loop, b: loop })
}
{ // 兄弟互指：A.sib = B，B.sib = A
  const A = { ref: { $fact: id1 } }
  const B = { ref: { $fact: id3 } }
  A.sib = B
  B.sib = A
  out.mutual = run({ a: A, b: B })
}
{ // 共用与环同时存在：同一个引用对象放两处，另有一处指回根
  const shared = { $fact: id1 }
  const root = { a: shared, b: { c: shared, back: null } }
  root.b.back = root
  out.sharedAndCycle = run(root)
}
{ // 很深的环：1000 层以下的对象指回根
  const root = {}
  let cur = root
  for (let i = 0; i < 1000; i++) {
    cur.k = {}
    cur = cur.k
  }
  cur.back = root
  cur.ref = { $fact: id1 }
  out.deepCycle = run(root)
}
process.stdout.write(JSON.stringify(out))
`
  /** 很深的共用对象：没有环，只是同一个对象出现在很深的层级、或出现很多次 */
  const 深脚本 = `${前言}
{ // 很深的共用：1000 层深的同一棵子树被两处共用（引用指向已确认的事实）
  const deep = nest({ v: { $fact: id1 } }, 1000)
  out.deepShared = run({ a: deep, b: deep })
}
{ // 同上，引用指向候选事实
  const deep = nest({ v: { $fact: id3 } }, 1000)
  out.deepSharedDraft = run({ a: deep, b: deep })
}
{ // 1000 层底下的对象里，同一个引用对象放了两处
  const shared = { $fact: id1 }
  out.deepBottomShared = run(nest({ x: shared, y: shared }, 1000))
}
{ // 同一个引用对象在 1000 层的每一层都出现一次
  const shared = { $fact: id1 }
  let node = { end: true }
  for (let i = 0; i < 1000; i++) node = { r: shared, n: node }
  out.everyLevel = run(node)
}
process.stdout.write(JSON.stringify(out))
`
  type 扫描 = { refs: FactRefLocation[]; malformed: string[] }
  type 一例 = { scan: 扫描; problems: FactRefProblem[]; resolve?: string }
  type 环用例 =
    | 'indirect'
    | 'indirectWithRefs'
    | 'arrayIndirect'
    | 'arraySelfSecond'
    | 'arrayObject'
    | 'twoPaths'
    | 'sharedLoop'
    | 'mutual'
    | 'sharedAndCycle'
    | 'deepCycle'
  type 深用例 = 'deepShared' | 'deepSharedDraft' | 'deepBottomShared' | 'everyLevel'
  /** 在子进程里跑一段脚本，限时 20 秒。只跑一次，几条用例共用结果；失败也记下来，不让每条用例各等 20 秒 */
  const 子进程跑 = <K extends string>(哪一组: string, 脚本: string): (() => Record<K, 一例>) => {
    let 结果: Record<K, 一例> | undefined
    let 失败: Error | undefined
    return () => {
      if (结果) return 结果
      if (失败) throw 失败
      // 每层都共用同一个引用的那一例报出 1000 条长位置，输出超过 1 MB：放大输出缓冲，免得子进程因为缓冲满了被杀
      const r = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', 脚本], {
        encoding: 'utf8',
        timeout: 20_000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024 * 1024,
      })
      const 错误码 = (r.error as NodeJS.ErrnoException | undefined)?.code
      if (错误码 === 'ETIMEDOUT' || (r.error === undefined && r.signal === 'SIGKILL')) 失败 = new Error(`${哪一组}：20 秒还没返回，扫描停不下来`)
      else if (r.error) 失败 = new Error(`${哪一组}：子进程没能跑完（${错误码 ?? String(r.error)}）`)
      else if (r.status !== 0) 失败 = new Error(`${哪一组}：子进程出错（退出码 ${String(r.status)}）：${r.stderr}`)
      if (失败) throw 失败
      结果 = JSON.parse(r.stdout) as Record<K, 一例>
      return 结果
    }
  }
  const 跑 = 子进程跑<环用例>('真正的环', 环脚本)
  const 跑深 = 子进程跑<深用例>('很深的共用对象', 深脚本)
  const 按位置 = <T extends { pointer: string }>(xs: readonly T[]): T[] => [...xs].sort((p, q) => (p.pointer < q.pointer ? -1 : p.pointer > q.pointer ? 1 : 0))
  const 畸形 = (pointer: string): FactRefProblem => ({ pointer, factId: null, reason: 'malformed' })
  /** 与脚本里的 nest 相同的包法，算出从根到内核的位置：最外层在前 */
  const 套娃指针 = (层数: number): string => {
    let p = ''
    for (let i = 层数 - 1; i >= 0; i--) p += i % 2 === 0 ? '/0' : '/k'
    return p
  }

  it('先核对算位置的辅助函数：包两层是 /k/0，包三层是 /0/k/0', () => {
    expect(套娃指针(2)).toBe('/k/0')
    expect(套娃指针(3)).toBe('/0/k/0')
    expect(套娃指针(1000)).toHaveLength(2000)
  })

  it('间接的环 a.b.c = a：/b/c 报畸形，没有引用；校验报 malformed；替换以应用错误拒绝', () => {
    const { scan, problems, resolve } = 跑().indirect
    expect(scan).toEqual({ refs: [], malformed: ['/b/c'] })
    expect(problems).toEqual([畸形('/b/c')])
    expect(resolve).toBe('AppError')
  })

  it('间接的环旁边还有引用：环所在的位置报畸形，别的引用照常找到、照常按事实状态核对', () => {
    const { scan, problems } = 跑().indirectWithRefs
    expect(scan.malformed).toEqual(['/b/c/d'])
    expect(按位置(scan.refs)).toEqual([
      { pointer: '/b/c/cert', factId: 编号(3) },
      { pointer: '/spec', factId: 编号(1) },
    ])
    expect(按位置(problems)).toEqual([{ pointer: '/b/c/cert', factId: 编号(3), reason: 'not_confirmed' }, 畸形('/b/c/d')])
  })

  it('数组里的环（外层数组里套着的数组又装着外层数组）：/0/0 报畸形；替换以应用错误拒绝', () => {
    const { scan, problems, resolve } = 跑().arrayIndirect
    expect(scan).toEqual({ refs: [], malformed: ['/0/0'] })
    expect(problems).toEqual([畸形('/0/0')])
    expect(resolve).toBe('AppError')
  })

  it('数组的第二项是它自己、第一项是引用：/1 报畸形，/0 的引用照常报', () => {
    const { scan, problems } = 跑().arraySelfSecond
    expect(scan).toEqual({ refs: [{ pointer: '/0', factId: 编号(1) }], malformed: ['/1'] })
    expect(problems).toEqual([畸形('/1')])
  })

  it('对象和数组混着成环（root.items[0].owner = root）：/items/0/owner 报畸形，旁边的引用照常报', () => {
    const { scan, problems } = 跑().arrayObject
    expect(scan).toEqual({ refs: [{ pointer: '/items/0/ref', factId: 编号(1) }], malformed: ['/items/0/owner'] })
    expect(problems).toEqual([畸形('/items/0/owner')])
  })

  it('两条路径进入同一个环：两条路径上各自在指回祖先的那一处报畸形（按当前路径判断，共用的入口本身不算畸形）', () => {
    const { scan, problems } = 跑().twoPaths
    expect(scan.refs).toEqual([])
    expect([...scan.malformed].sort()).toEqual(['/left/up', '/right/up'])
    expect(按位置(problems)).toEqual([畸形('/left/up'), 畸形('/right/up')])
  })

  it('自己成环的对象被两处共用：两处各在 next 报畸形并停止深入，两处的引用都照常报', () => {
    const { scan, problems } = 跑().sharedLoop
    expect([...scan.malformed].sort()).toEqual(['/a/next', '/b/next'])
    // 停止深入：不会顺着环再报出 /a/next/v、/a/next/next/v……
    expect(按位置(scan.refs)).toEqual([
      { pointer: '/a/v', factId: 编号(1) },
      { pointer: '/b/v', factId: 编号(1) },
    ])
    expect(按位置(problems)).toEqual([畸形('/a/next'), 畸形('/b/next')])
  })

  it('兄弟互指（A.sib = B，B.sib = A）：绕回来的那一处报畸形，沿途的引用都报、都按事实状态核对', () => {
    const { scan, problems } = 跑().mutual
    expect([...scan.malformed].sort()).toEqual(['/a/sib/sib', '/b/sib/sib'])
    expect(按位置(scan.refs)).toEqual([
      { pointer: '/a/ref', factId: 编号(1) },
      { pointer: '/a/sib/ref', factId: 编号(3) },
      { pointer: '/b/ref', factId: 编号(3) },
      { pointer: '/b/sib/ref', factId: 编号(1) },
    ])
    expect(按位置(problems)).toEqual([
      { pointer: '/a/sib/ref', factId: 编号(3), reason: 'not_confirmed' },
      畸形('/a/sib/sib'),
      { pointer: '/b/ref', factId: 编号(3), reason: 'not_confirmed' },
      畸形('/b/sib/sib'),
    ])
  })

  it('共用与环同时存在：共用的引用两处都报、不算畸形，只有指回根的那一处报畸形', () => {
    const { scan, problems } = 跑().sharedAndCycle
    expect(scan.malformed).toEqual(['/b/back'])
    expect(按位置(scan.refs)).toEqual([
      { pointer: '/a', factId: 编号(1) },
      { pointer: '/b/c', factId: 编号(1) },
    ])
    expect(problems).toEqual([畸形('/b/back')])
  })

  it('很深的环（1000 层以下指回根）：在有限时间内返回，指回根的那一处报畸形，旁边的引用照常报', () => {
    const { scan, problems } = 跑().deepCycle
    const 底层 = '/k'.repeat(1000)
    expect(scan).toEqual({ refs: [{ pointer: `${底层}/ref`, factId: 编号(1) }], malformed: [`${底层}/back`] })
    expect(problems).toEqual([畸形(`${底层}/back`)])
  })

  it('1000 层深的同一棵子树被两处共用：在有限时间内扫完，两处各报一条，没有畸形；已确认就都没问题', () => {
    const { scan, problems } = 跑深().deepShared
    const 深处 = 套娃指针(1000)
    expect(scan.malformed).toEqual([])
    expect(按位置(scan.refs)).toEqual([
      { pointer: `/a${深处}/v`, factId: 编号(1) },
      { pointer: `/b${深处}/v`, factId: 编号(1) },
    ])
    expect(problems).toEqual([])
  })

  it('同上，引用指向候选事实：两处各报一条 not_confirmed，不报畸形', () => {
    const { scan, problems } = 跑深().deepSharedDraft
    const 深处 = 套娃指针(1000)
    expect(scan.malformed).toEqual([])
    expect(按位置(problems)).toEqual([
      { pointer: `/a${深处}/v`, factId: 编号(3), reason: 'not_confirmed' },
      { pointer: `/b${深处}/v`, factId: 编号(3), reason: 'not_confirmed' },
    ])
  })

  it('1000 层底下的对象里同一个引用对象放了两处：两处都报，没有畸形', () => {
    const { scan, problems } = 跑深().deepBottomShared
    const 深处 = 套娃指针(1000)
    expect(scan.malformed).toEqual([])
    expect(按位置(scan.refs)).toEqual([
      { pointer: `${深处}/x`, factId: 编号(1) },
      { pointer: `${深处}/y`, factId: 编号(1) },
    ])
    expect(problems).toEqual([])
  })

  it('同一个引用对象在 1000 层的每一层都出现一次：1000 处都报、各带自己的位置，没有畸形', () => {
    const { scan, problems } = 跑深().everyLevel
    expect(scan.malformed).toEqual([])
    expect(scan.refs).toHaveLength(1000)
    expect(scan.refs.every((r) => r.factId === 编号(1))).toBe(true)
    const 期望 = Array.from({ length: 1000 }, (_, i) => `${'/n'.repeat(i)}/r`).sort()
    expect(scan.refs.map((r) => r.pointer).sort()).toEqual(期望)
    expect(problems).toEqual([])
  })
})

// ---------------------------------------------------------------- 替换成已确认的值

describe('把内容里的事实引用换成已确认的值', () => {
  const 今天 = '2026-11-25'
  const 已确认 = (value: FactValue, valid_until: string | null = null): ResolvableFact => ({ status: 'CONFIRMED', valid_until, value })
  const 账本 = new Map<string, ResolvableFact>([
    [编号(1), 已确认({ t: 'number', n: 36, unit: 'W' })],
    [编号(2), 已确认({ t: 'range', min: 3000, max: 6500, unit: 'K' })],
    [编号(3), 已确认({ t: 'enum', code: 'ip65' })],
    [编号(4), 已确认({ t: 'list', items: ['CE', 'RoHS'] }, '2027-03-31')],
    [编号(5), 已确认({ t: 'text', text: 'Shenzhen Brightway Lighting Co., Ltd.' })],
    [编号(6), 已确认({ t: 'number', n: 1234.5, unit: 'lm' })],
    [编号(20), { status: 'DRAFT', valid_until: null, value: { t: 'text', text: 'UNCONFIRMED-DRAFT-VALUE-9911' } }],
    [编号(21), { status: 'EXPIRED', valid_until: '2026-06-30', value: { t: 'list', items: ['EXPIRED-CERT-7788'] } }],
    [编号(22), { status: 'SUPERSEDED', valid_until: null, value: { t: 'number', n: 40, unit: 'W' } }],
    [编号(23), { status: 'CONFIRMED', valid_until: '2026-11-01', value: { t: 'text', text: 'LAPSED-CERT-5566' } }],
  ])
  const 页面 = (): Record<string, unknown> => ({
    title: 'LED Panel Light 600×600',
    company: 引用(5),
    specs: [
      { label: 'Power', value: 引用(1) },
      { label: 'CCT', value: 引用(2) },
      { label: 'IP rating', value: 引用(3) },
      { label: 'Luminous flux', value: 引用(6) },
    ],
    certs: { badge: 引用(4), note: 'See certificates page' },
    count: 3,
    visible: true,
    nothing: null,
  })

  it('引用都换成了格式化后的文字，其余内容原样保留', () => {
    const 结果 = resolveFactRefs(页面(), 账本, { locale: 'en', today: 今天, enumLabels: { ip65: 'IP65' } }) as {
      title: string
      company: string
      specs: { label: string; value: string }[]
      certs: { badge: string; note: string }
      count: number
      visible: boolean
      nothing: null
    }
    expect(结果.title).toBe('LED Panel Light 600×600')
    expect(结果.company).toBe('Shenzhen Brightway Lighting Co., Ltd.')
    expect(结果.specs.map((s) => s.label)).toEqual(['Power', 'CCT', 'IP rating', 'Luminous flux'])
    expect(结果.specs[0]?.value).toBe(formatFactValue({ t: 'number', n: 36, unit: 'W' }, 'en'))
    expect(结果.specs[0]?.value).toContain('36')
    expect(结果.specs[0]?.value).toContain('W')
    expect(结果.specs[1]?.value).toContain('3,000')
    expect(结果.specs[1]?.value).toContain('6,500')
    expect(结果.specs[2]?.value).toBe('IP65')
    expect(结果.specs[3]?.value).toContain('1,234.5')
    expect(结果.certs.badge).toContain('CE')
    expect(结果.certs.badge).toContain('RoHS')
    expect(结果.certs.note).toBe('See certificates page')
    expect(结果.count).toBe(3)
    expect(结果.visible).toBe(true)
    expect(结果.nothing).toBeNull()
  })

  it('换完之后内容里不再有任何事实引用', () => {
    const 结果 = resolveFactRefs(页面(), 账本, { locale: 'en', today: 今天 })
    expect(scanFactRefs(结果)).toEqual({ refs: [], malformed: [] })
    expect(JSON.stringify(结果)).not.toContain('$fact')
  })

  it('同一份内容按不同语言渲染：数值按地区格式化', () => {
    const 英 = resolveFactRefs(页面(), 账本, { locale: 'en', today: 今天 }) as { specs: { value: string }[] }
    const 德 = resolveFactRefs(页面(), 账本, { locale: 'de', today: 今天 }) as { specs: { value: string }[] }
    expect(英.specs[3]?.value).toContain('1,234.5')
    expect(德.specs[3]?.value).toContain('1.234,5')
    expect(德.specs[1]?.value).toContain('3.000')
  })

  it('返回新对象，不改动传入的内容', () => {
    const 原 = 页面()
    const 前 = JSON.stringify(原)
    const 结果 = resolveFactRefs(原, 账本, { locale: 'en', today: 今天 })
    expect(JSON.stringify(原)).toBe(前)
    expect(结果).not.toBe(原)
    expect((结果 as { specs: unknown }).specs).not.toBe(原.specs)
    expect(scanFactRefs(原).refs).toHaveLength(6)
  })

  it('根本身是引用、数组里的引用、深层的引用都能换', () => {
    expect(resolveFactRefs(引用(5), 账本, { locale: 'en', today: 今天 })).toBe('Shenzhen Brightway Lighting Co., Ltd.')
    expect(resolveFactRefs([引用(5), 'x', [引用(5)]], 账本, { locale: 'en', today: 今天 })).toEqual([
      'Shenzhen Brightway Lighting Co., Ltd.',
      'x',
      ['Shenzhen Brightway Lighting Co., Ltd.'],
    ])
    expect(resolveFactRefs({ a: { b: { c: [{ d: 引用(5) }] } } }, 账本, { locale: 'en', today: 今天 })).toEqual({
      a: { b: { c: [{ d: 'Shenzhen Brightway Lighting Co., Ltd.' }] } },
    })
  })

  it('没有引用的内容原样返回（值相等）', () => {
    const 内容 = { title: 'About', blocks: [{ text: 'Hello' }, 1, null, false] }
    expect(resolveFactRefs(内容, 账本, { locale: 'en', today: 今天 })).toEqual(内容)
  })

  it('引用里的编号写成大写，照样换成同一条事实的值；交给自定义替换的编号是归一后的小写', () => {
    const 大写引用 = { $fact: 编号(5).toUpperCase() }
    expect(resolveFactRefs({ company: 大写引用 }, 账本, { locale: 'en', today: 今天 })).toEqual({ company: 'Shenzhen Brightway Lighting Co., Ltd.' })
    const 收到: string[] = []
    resolveFactRefs({ company: 大写引用 }, 账本, {
      locale: 'en',
      today: 今天,
      replace: (_fact, ref) => {
        收到.push(ref.factId)
        return null
      },
    })
    expect(收到).toEqual([编号(5)])
  })

  it('组件需要结构化的值时，可以自己决定换成什么，并拿到事实和位置', () => {
    const 收到: FactRefLocation[] = []
    const 结果 = resolveFactRefs({ specs: [{ value: 引用(1) }], 'a/b': 引用(2) }, 账本, {
      locale: 'en',
      today: 今天,
      replace: (fact, ref) => {
        收到.push(ref)
        return { raw: fact.value, at: ref.pointer }
      },
    })
    expect(结果).toEqual({
      specs: [{ value: { raw: { t: 'number', n: 36, unit: 'W' }, at: '/specs/0/value' } }],
      'a/b': { raw: { t: 'range', min: 3000, max: 6500, unit: 'K' }, at: '/a~1b' },
    })
    expect(收到.map((r) => r.factId).sort()).toEqual([编号(1), 编号(2)])
  })

  it('有效期没到的事实照常替换', () => {
    expect(resolveFactRefs({ badge: 引用(4) }, 账本, { locale: 'en', today: '2027-03-01' })).toEqual({ badge: formatFactValue({ t: 'list', items: ['CE', 'RoHS'] }, 'en') })
  })
})

describe('有任何不可用的引用时拒绝替换（宁可渲染失败，也不把未确认的值放出去）', () => {
  const 今天 = '2026-11-25'
  const 账本 = new Map<string, ResolvableFact>([
    [编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 36, unit: 'W' } }],
    [编号(20), { status: 'DRAFT', valid_until: null, value: { t: 'text', text: 'UNCONFIRMED-DRAFT-VALUE-9911' } }],
    [编号(21), { status: 'EXPIRED', valid_until: '2026-06-30', value: { t: 'list', items: ['EXPIRED-CERT-7788'] } }],
    [编号(22), { status: 'SUPERSEDED', valid_until: null, value: { t: 'number', n: 40, unit: 'W' } }],
    [编号(23), { status: 'CONFIRMED', valid_until: '2026-11-01', value: { t: 'text', text: 'LAPSED-CERT-5566' } }],
    [编号(24), { status: 'REJECTED', valid_until: null, value: { t: 'text', text: 'REJECTED-VALUE-3344' } }],
  ])
  const 选项 = { locale: 'en', today: 今天 }

  const 场景: [string, unknown, string, string | null][] = [
    ['引用了候选事实', { ok: 引用(1), power: 引用(20) }, 'not_confirmed', 编号(20)],
    ['引用了已拒绝的事实', { ok: 引用(1), power: 引用(24) }, 'not_confirmed', 编号(24)],
    ['引用了已被替代的旧值', { ok: 引用(1), power: 引用(22) }, 'not_confirmed', 编号(22)],
    ['引用了已过期的事实', { ok: 引用(1), power: 引用(21) }, 'expired', 编号(21)],
    ['引用的事实过了有效期', { ok: 引用(1), power: 引用(23) }, 'expired', 编号(23)],
    ['引用的事实查不到', { ok: 引用(1), power: 引用(99) }, 'missing', 编号(99)],
    ['有畸形引用', { ok: 引用(1), power: { $fact: 'power' } }, 'malformed', null],
  ]
  for (const [名称, 内容, 原因, 事实编号] of 场景) {
    it(`${名称}：抛 fact_unconfirmed（HTTP 422），并说明是哪一处、什么原因`, () => {
      const e = 抛出的错误(() => resolveFactRefs(内容, 账本, 选项))
      expect(e.code).toBe('fact_unconfirmed')
      expect(e.status).toBe(422)
      expect(e.details).toEqual({ problems: [{ pointer: '/power', factId: 事实编号, reason: 原因 }] })
    })
  }

  it('一百个引用里只要有一个不可用，整份内容都不替换', () => {
    const 内容 = { items: Array.from({ length: 99 }, () => 引用(1)), last: 引用(20) }
    expect(抛出的错误(() => resolveFactRefs(内容, 账本, 选项)).code).toBe('fact_unconfirmed')
  })

  it('拒绝发生在任何替换之前：自定义替换一次都不会被调用', () => {
    let 调用次数 = 0
    const 内容 = { first: 引用(1), second: 引用(20), third: 引用(1) }
    expect(() =>
      resolveFactRefs(内容, 账本, {
        ...选项,
        replace: () => {
          调用次数 += 1
          return 'x'
        },
      }),
    ).toThrow(AppError)
    expect(调用次数).toBe(0)
  })

  it('报错信息里不带出未确认、已过期的值本身', () => {
    const 内容 = { a: 引用(20), b: 引用(21), c: 引用(23), d: 引用(24) }
    const e = 抛出的错误(() => resolveFactRefs(内容, 账本, 选项))
    const 文字 = `${e.message} ${JSON.stringify(e)} ${JSON.stringify(e.details)}`
    for (const 值 of ['UNCONFIRMED-DRAFT-VALUE-9911', 'EXPIRED-CERT-7788', 'LAPSED-CERT-5566', 'REJECTED-VALUE-3344']) expect(文字).not.toContain(值)
  })

  it('“今天”写错时同样拒绝', () => {
    expect(抛出的错误(() => resolveFactRefs({ a: 引用(1) }, 账本, { locale: 'en', today: '2026/11/25' })).code).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- 恶意构造的内容

describe('恶意构造的内容：超深嵌套与原型污染（docs/SECURITY.md 威胁清单；内容可能来自模型或导入器，不能信任它的形状）', () => {
  const 今天 = '2026-11-25'
  const 账本 = new Map<string, ResolvableFact>([
    [编号(1), { status: 'CONFIRMED', valid_until: null, value: { t: 'number', n: 36, unit: 'W' } }],
    [编号(20), { status: 'DRAFT', valid_until: null, value: { t: 'text', text: 'UNCONFIRMED-DRAFT-VALUE-9911' } }],
  ])
  const 选项 = { locale: 'en', today: 今天 }

  /** 把内核一层数组、一层对象地包起来（不用递归） */
  const 套娃 = (内核: unknown, 层数: number): unknown => {
    let 当前 = 内核
    for (let i = 0; i < 层数; i++) 当前 = i % 2 === 0 ? [当前] : { k: 当前 }
    return 当前
  }

  it('嵌套两万层也藏不住未确认的引用：校验要么报出这一处、要么报错，不能当作通过', () => {
    const 内容 = 套娃({ power: 引用(20) }, 20_000)
    let 问题: FactRefProblem[]
    try {
      问题 = checkFactRefs(内容, 账本, 今天)
    } catch {
      return // 报错也是“不通过”
    }
    expect(问题).toHaveLength(1)
    expect(问题[0]?.reason).toBe('not_confirmed')
    expect(问题[0]?.factId).toBe(编号(20))
  })

  it('嵌套两万层、最里面是未确认的引用：替换一定失败，未确认的值出不来', () => {
    const 内容 = 套娃({ power: 引用(20) }, 20_000)
    expect(() => resolveFactRefs(内容, 账本, 选项)).toThrow()
  })

  it('嵌套两万层、引用都可用：替换要么成功、要么以应用错误拒绝，不能让调用栈溢出', () => {
    const 内容 = 套娃({ power: 引用(1) }, 20_000)
    let 结果: unknown
    try {
      结果 = resolveFactRefs(内容, 账本, 选项)
    } catch (e) {
      expect(e instanceof AppError, `抛出的是 ${e instanceof Error ? e.name : typeof e}，不是应用错误`).toBe(true)
      return
    }
    expect(scanFactRefs(结果).refs).toHaveLength(0)
  })

  it('正常深度的内容不受影响：十几层嵌套照常校验和替换', () => {
    const 内容 = 套娃({ power: 引用(1) }, 12)
    expect(checkFactRefs(内容, 账本, 今天)).toEqual([])
    const 结果 = resolveFactRefs(内容, 账本, 选项)
    expect(scanFactRefs(结果)).toEqual({ refs: [], malformed: [] })
    expect(JSON.stringify(结果)).toContain(formatFactValue({ t: 'number', n: 36, unit: 'W' }, 'en'))
  })

  it('藏在 __proto__、constructor、prototype 这些键下面的引用，同样逃不过校验', () => {
    const 内容: unknown = JSON.parse(`{"__proto__": {"$fact": "${编号(20)}"}, "constructor": {"prototype": {"$fact": "${编号(20)}"}}, "ok": {"$fact": "${编号(1)}"}}`)
    let 问题: FactRefProblem[]
    try {
      问题 = checkFactRefs(内容, 账本, 今天)
    } catch {
      return
    }
    expect(问题.map((p) => p.pointer).sort()).toEqual(['/__proto__', '/constructor/prototype'])
    expect(问题.map((p) => p.reason)).toEqual(['not_confirmed', 'not_confirmed'])
    expect(() => resolveFactRefs(内容, 账本, 选项)).toThrow()
  })

  it('内容里带 __proto__ 键：替换出来的对象不能被它改掉原型，全局对象也不受污染（整份拒绝也算守住）', () => {
    const 内容: unknown = JSON.parse(`{"__proto__": {"polluted": "yes", "isAdmin": true}, "title": "x", "power": {"$fact": "${编号(1)}"}}`)
    let 结果: Record<string, unknown>
    try {
      结果 = resolveFactRefs(内容, 账本, 选项) as Record<string, unknown>
    } catch (e) {
      expect(e instanceof AppError, '拒绝时应当抛应用错误').toBe(true)
      return
    }
    expect(({} as Record<string, unknown>).polluted, '全局对象的原型被污染了').toBeUndefined()
    // 内容给的 {"polluted": "yes", "isAdmin": true} 不能变成结果对象的原型：否则下游读 结果.isAdmin 会读到内容塞进来的值
    expect(结果.polluted, '结果对象从内容给的“原型”上继承了属性').toBeUndefined()
    expect(结果.isAdmin, '结果对象从内容给的“原型”上继承了属性').toBeUndefined()
    const 原型: unknown = Object.getPrototypeOf(结果)
    expect(原型 === Object.prototype || 原型 === null, '结果对象的原型被换掉了').toBe(true)
    expect(结果.title).toBe('x')
  })
})
