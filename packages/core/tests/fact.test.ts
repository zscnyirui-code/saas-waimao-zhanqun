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
  const 跑 = (): NonNullable<typeof 结果> => {
    if (结果) return 结果
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', 脚本], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' })
    const 超时 = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.signal === 'SIGKILL'
    if (超时) throw new Error('遇到环状对象 20 秒还没返回：遍历没有防环，停不下来')
    if (r.status !== 0) throw new Error(`子进程出错（退出码 ${String(r.status)}）：${r.stderr}`)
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
