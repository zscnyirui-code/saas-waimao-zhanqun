// FIX-M-I6-B 独立验收测试（J2-03，非实现方编写）：I6-01 日志脱敏的误遮蔽与残留余项。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志不含个人数据；上报前清洗敏感字段”、I6-05“日志里没有明文密钥”），
// M-I6 修复后安全审查低级余项：
//   a) 带订单类标签的 00 开头单号被当成国际电话遮掉（排障时丢失订单号）；
//   b) 13–19 位纯数字不做 Luhn 校验一律当卡号遮掉（误伤流水号）；
//   c) 内部 UUID 保护占位符 __UUID_SLOT_n__ 可被输入伪造，导致真实 UUID 错位或字面量被吞；
//   d) 单串 8KB 截断、总量 32KB 预算在凭据中间截断时，截断后的残片不再匹配凭据规则而以明文留在输出里。
// 约定（接口）：createSecurityAndObservabilityService({ db }).redactSensitivePayload(value) 对字符串返回脱敏后的字符串、对对象逐值脱敏；
//   遮蔽标记沿用 [REDACTED_PHONE]、[REDACTED_CARD]，截断标记沿用 [TRUNCATED。
// 纯函数测试，不连数据库。凭据样例一律运行时拼接，避免被密钥扫描误报。

import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}
function redact(value: unknown): unknown {
  return svc().redactSensitivePayload(value)
}
function redactText(text: string): string {
  const v = redact(text)
  expect(typeof v, '字符串输入应返回字符串').toBe('string')
  return v as string
}

const J = (...parts: string[]) => parts.join('')
/** 确定性伪随机串，用于构造凭据主体（取线性同余的高位，避免低位短周期造成重复片段） */
function body(len: number, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', seed = 7): string {
  let out = ''
  let x = seed >>> 0
  for (let i = 0; i < len; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    out += alphabet[(x >>> 16) % alphabet.length]
  }
  return out
}

/** Luhn 校验：测试里自行确认样例号码是否合法 */
function luhnOk(digits: string): boolean {
  const d = digits.replace(/\D/g, '')
  let sum = 0
  let dbl = false
  for (let i = d.length - 1; i >= 0; i -= 1) {
    let n = Number(d[i])
    if (dbl) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    dbl = !dbl
  }
  return sum % 10 === 0
}

/** 返回 secret 中第一个长度为 minLen、出现在 output 里的子串；没有则返回 null */
function leakedFragment(output: string, secret: string, minLen: number): string | null {
  for (let i = 0; i + minLen <= secret.length; i += 1) {
    const frag = secret.slice(i, i + minLen)
    if (output.includes(frag)) return frag
  }
  return null
}

// ---------------------------------------------------------------- a) 订单号与 00 开头数字

const ORDER_LABELS = ['order', 'Order No.', 'order #', 'invoice', 'ref', 'PO', '订单', '订单号', '单号', '编号', '流水号', '发票号', '运单号', 'tracking']
const SEPARATORS = [' ', ': ', '：', '#', '.', ' #', ' : ']

describe('FIX-M-I6-B · a) 带订单类标签的 00 开头数字原样保留', () => {
  it('规格示例：订单号 0012345678901、Order No: 00987654321', () => {
    expect(redactText('订单号 0012345678901')).toBe('订单号 0012345678901')
    expect(redactText('Order No: 00987654321')).toBe('Order No: 00987654321')
  })

  let n = 0
  for (const label of ORDER_LABELS) {
    const sep = SEPARATORS[n++ % SEPARATORS.length] as string
    const text = `${label}${sep}0012345678901`
    it(`${JSON.stringify(text)} 原样保留`, () => {
      const out = redactText(text)
      expect(out, `${text} 的单号被遮蔽`).toBe(text)
      expect(out).not.toContain('[REDACTED_PHONE]')
    })
  }

  it('句中带标签的单号也保留：buyer asked about invoice: 0098765432100 yesterday', () => {
    const text = 'buyer asked about invoice: 0098765432100 yesterday'
    expect(redactText(text)).toBe(text)
  })
})

describe('FIX-M-I6-B · a) 没有标签的国际电话仍被遮蔽', () => {
  const PHONES: Array<[string, string]> = [
    ['0086 13800138000', '13800138000'],
    ['电话 0044 20 7946 0958', '7946 0958'],
    ['+86 138 0013 8000', '138 0013 8000'],
    ['+60123456789', '123456789'],
  ]
  for (const [text, digits] of PHONES) {
    it(`${JSON.stringify(text)} 含 [REDACTED_PHONE] 且不含号码原值`, () => {
      const out = redactText(text)
      expect(out).toContain('[REDACTED_PHONE]')
      expect(out).not.toContain(digits)
    })
  }
})

// ---------------------------------------------------------------- b) 卡号按 Luhn

describe('FIX-M-I6-B · b) 卡号按 Luhn 校验判定', () => {
  const NOT_LUHN = ['2026120300012345', '1234567890123456']
  for (const num of NOT_LUHN) {
    it(`${num} 不通过 Luhn：原样保留，不出现 [REDACTED_CARD]`, () => {
      expect(luhnOk(num), `测试样例 ${num} 本应不通过 Luhn`).toBe(false)
      expect(redactText(num)).toBe(num)
      const text = `batch id ${num} done`
      const out = redactText(text)
      expect(out).not.toContain('[REDACTED_CARD]')
      expect(out).toBe(text)
    })
  }

  const LUHN_OK = ['4532015112830366', '4111 1111 1111 1111', '4111-1111-1111-1111']
  for (const num of LUHN_OK) {
    it(`${num} 通过 Luhn：被遮为 [REDACTED_CARD]`, () => {
      expect(luhnOk(num), `测试样例 ${num} 本应通过 Luhn`).toBe(true)
      const out = redactText(`card ${num} paid`)
      expect(out).toContain('[REDACTED_CARD]')
      expect(out).not.toContain(num)
      expect(out).not.toContain(num.replace(/\D/g, ''))
    })
  }
})

// ---------------------------------------------------------------- c) UUID 占位符注入

describe('FIX-M-I6-B · c) 输入里的 UUID 占位符字面量不可被利用', () => {
  const UUID = '123e4567-e89b-12d3-a456-426614174000'

  it('规格示例：字面量占位符与真实 UUID 混排，输出与输入完全相同', () => {
    const text = `a __UUID_SLOT_0__ b ${UUID} c __UUID_SLOT_7__`
    expect(redactText(text)).toBe(text)
  })

  it('只有字面量占位符、没有真实 UUID：原样保留', () => {
    const text = 'x __UUID_SLOT_0__ y __UUID_SLOT_7__ z'
    expect(redactText(text)).toBe(text)
  })

  it('占位符在真实 UUID 之前与之后各出现：真实 UUID 留在原位置', () => {
    const text = `__UUID_SLOT_0__ ${UUID} __UUID_SLOT_0__`
    const out = redactText(text)
    expect(out).toBe(text)
    expect(out.indexOf(UUID)).toBe(text.indexOf(UUID))
  })

  it('对象值里同样不被利用', () => {
    const value = { note: `id ${UUID} slot __UUID_SLOT_1__`, other: '__UUID_SLOT_0__' }
    expect(redact(value)).toEqual(value)
  })
})

// ---------------------------------------------------------------- d) 截断处残留

const FILLER_UNIT = 'lorem ipsum '
function filler(len: number): string {
  return FILLER_UNIT.repeat(Math.ceil(len / FILLER_UNIT.length) + 1).slice(0, len)
}

interface SecretCase {
  readonly label: string
  /** 完整的秘密文本（放进日志串里） */
  readonly text: string
  /** 不得残留的敏感部分及最短残留长度 */
  readonly sensitive: ReadonlyArray<readonly [string, number]>
}

const JWT_PAYLOAD = J('eyJ', body(297, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-', 41))
const JWT_SIG = body(43, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-', 42)
const URL_PW = body(40, undefined, 43)
const KV_PW = body(60, undefined, 44)

const SECRETS: SecretCase[] = [
  {
    label: 'JWT',
    text: J('eyJhbGci', 'OiJIUzI1NiJ9', '.', JWT_PAYLOAD, '.', JWT_SIG),
    sensitive: [
      [JWT_PAYLOAD, 8],
      [JWT_SIG, 8],
    ],
  },
  {
    label: 'URL userinfo 口令',
    text: J('https://', 'merchant', ':', URL_PW, '@example.com/x'),
    sensitive: [[URL_PW, 6]],
  },
  {
    label: 'password= 口令',
    text: J('pass', 'word', '=', KV_PW),
    sensitive: [[KV_PW, 6]],
  },
]

const OFFSETS_BEFORE_CUT = [10, 40, 120]

function expectNoResidue(label: string, output: string, c: SecretCase) {
  for (const [secret, minLen] of c.sensitive) {
    const frag = leakedFragment(output, secret, minLen)
    expect(frag, `${label}：输出残留了 ${c.label} 的片段 ${frag}`).toBeNull()
  }
}

describe('FIX-M-I6-B · d) 单串截断点落在秘密内部不得残留', () => {
  const CUT = 8192
  for (const c of SECRETS) {
    for (const k of OFFSETS_BEFORE_CUT) {
      it(`${c.label} 起点在第 ${CUT} 字符前 ${k} 处：输出不含秘密片段，且带 [TRUNCATED`, () => {
        const text = `${filler(CUT - k)}${c.text} ${filler(4000)}`
        expect(text.length).toBeGreaterThan(CUT)
        const out = redactText(text)
        expectNoResidue(`单串 k=${k}`, out, c)
        expect(out).toContain('[TRUNCATED')
      })
    }
  }
})

describe('FIX-M-I6-B · d) 对象总量预算在秘密中间耗尽不得残留', () => {
  const BUDGET = 32768
  const FIELD = 8000
  for (const c of SECRETS) {
    for (const k of OFFSETS_BEFORE_CUT) {
      it(`${c.label} 起点在总量第 ${BUDGET} 字符前 ${k} 处：输出不含秘密片段，且带 [TRUNCATED`, () => {
        // 4 个 8000 字符字段（各自不触发单串截断）先吃掉 32000，第 5 个字段里秘密起点落在累计 32768 - k 处
        const value: Record<string, string> = {}
        for (let i = 0; i < 4; i += 1) value[`f${i}`] = filler(FIELD)
        value.f4 = `${filler(BUDGET - 4 * FIELD - k)}${c.text} ${filler(500)}`
        value.f5 = filler(FIELD)
        const out = JSON.stringify(redact(value))
        expectNoResidue(`对象 k=${k}`, out, c)
        expect(out).toContain('[TRUNCATED')
      })
    }
  }

  it('数组形式：多元素累计到预算时秘密在中间被截，同样不得残留', () => {
    for (const c of SECRETS) {
      for (const k of OFFSETS_BEFORE_CUT) {
        const arr = [filler(8000), filler(8000), filler(8000), filler(8000), `${filler(768 - k)}${c.text} ${filler(500)}`, filler(8000)]
        const out = JSON.stringify(redact(arr))
        expectNoResidue(`数组 ${c.label} k=${k}`, out, c)
        expect(out).toContain('[TRUNCATED')
      }
    }
  })
})

// ---------------------------------------------------------------- e) 现有约定不变

describe('FIX-M-I6-B · e) 短的普通文本不受影响', () => {
  it('短普通文本原样保留，不出现 [TRUNCATED', () => {
    const text = 'buyer requested 200 units of SKU-1001, ship by sea, ORD-2026-0042'
    const out = redactText(text)
    expect(out).toBe(text)
    expect(out).not.toContain('[TRUNCATED')
  })

  it('普通对象原样保留', () => {
    const value = { orderId: 'ORD-1001', count: 3, tags: ['a', 'b'], note: 'hello world' }
    const out = redact(value)
    expect(out).toEqual(value)
    expect(JSON.stringify(out)).not.toContain('[TRUNCATED')
  })
})
