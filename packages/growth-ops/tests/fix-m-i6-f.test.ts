// 由非实现方编写的锁定验收测试（FIX-M-I6-F）。实现方不得修改本文件。
// 依据：docs/engineering/fix-m-i6-f-spec.md（A1–A9、B1–B4、C）；
//   docs/engineering/reviews/FIX-M-I6-E-cross-review.md 低-A 至低-F。
// 与已有锁定测试（fix-m-i6-e.test.ts 等）的契约保持一致：白名单可观测字段原样保留、
//   短标记 requestId/traceId 原样保留、redactSensitivePayload 普通对象原样保留、
//   renderWellKnownSecurityTxt 合法输入（expiresIso 2027-11-28）照常输出。
// 纯函数测试，不连数据库。测试数据全部为合成占位值；卡号、IBAN、密钥形字面量用拼接构造。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMediaStudioAndOpsPanoramaSuite, createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const TENANT_A = '16000000-0000-4000-8000-0000000000f1'
const TENANT_B = '16000000-0000-4000-8000-0000000000f2'
const TENANT_UPPER = '16000000-0000-4000-8000-0000000000FA'
const REQ_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const TRACE_HEX = '4bf92f3577b34da6a3ce929d0e0e4736'

const NAME_EN = 'Zhang Wei'
const ADDR_EN = '221B Baker Street'
const PHONE = '138' + '0013' + '8000'
const CARD = '4111' + '1111' + '1111' + '1111'
const IBAN = 'DE89' + '3704' + '0044' + '0532' + '0130' + '00'
const ID_CN_X = '110105' + '19491231' + '002X'
const ID_CN_DIGIT = '320106' + '19850412' + '3712'
const ID_CN_OLD15 = '110105' + '491231' + '002'
const EMAIL = 'bob' + '@' + 'example.com'

type LogInput = Parameters<ReturnType<typeof svc>['emitStructuredLog']>[0]

function emit(sec: ReturnType<typeof svc>, over: Record<string, unknown> = {}) {
  return sec.emitStructuredLog({
    level: 'INFO',
    tenantId: TENANT_A,
    requestId: REQ_UUID,
    traceId: TRACE_HEX,
    event: 'inquiry.received',
    context: {},
    ...over,
  } as unknown as LogInput)
}

function ctxOf(context: unknown) {
  const entry = emit(svc(), { context })
  return { entry, ctx: entry.sanitizedContext as Record<string, unknown>, json: JSON.stringify(entry) }
}

function expectInvalidInput(fn: () => unknown, label: string) {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, `${label}：应抛 AppError('invalid_input')`).toBeInstanceOf(AppError)
  expect((caught as AppError).code, label).toBe('invalid_input')
}

function expectAbsent(label: string, haystack: string, needles: readonly string[]) {
  for (const n of needles) {
    expect(haystack.includes(n), `${label}：输出里不应出现 ${JSON.stringify(n)}，实际 ${haystack.slice(0, 400)}`).toBe(false)
  }
}

const KEY_PLACEHOLDER_RE = /^\[key_\d+\]$/

// ================================================================ A. emitStructuredLog

describe('FIX-M-I6-F · A1 level 只接受枚举值', () => {
  for (const bad of [`${EMAIL} ${NAME_EN}`, 'info', 'FATAL', '', 3, null, undefined, { toString: () => 'INFO' }]) {
    it(`level=${JSON.stringify(String(bad))}（${typeof bad}）抛 invalid_input`, () => {
      expectInvalidInput(() => emit(svc(), { level: bad }), `level ${String(bad)}`)
    })
  }

  it('被拒绝的 level 不落日志', () => {
    const sec = svc()
    try {
      emit(sec, { level: 'TRACE' })
    } catch {
      // 预期抛错
    }
    expect(sec.listTenantLogs(TENANT_A)).toHaveLength(0)
  })

  it('放行：DEBUG、INFO、WARN、ERROR 原样写入', () => {
    const sec = svc()
    for (const level of ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const) {
      expect(emit(sec, { level }).level).toBe(level)
    }
    expect(sec.listTenantLogs(TENANT_A)).toHaveLength(4)
  })
})

describe('FIX-M-I6-F · A2 requestId / traceId 类型与纯数字校验', () => {
  for (const field of ['requestId', 'traceId'] as const) {
    it(`${field} 为带 toString 的对象：写 [INVALID_ID]，对象里的个人数据不进日志`, () => {
      const obj = { toString: () => 'req-ok-001', buyerName: NAME_EN, phone: PHONE }
      const entry = emit(svc(), { [field]: obj })
      expect(entry[field]).toBe('[INVALID_ID]')
      expect(typeof entry[field]).toBe('string')
      expectAbsent(field, JSON.stringify(entry), [NAME_EN, PHONE])
    })

    it(`${field} 为数字、布尔、数组：写 [INVALID_ID]`, () => {
      for (const bad of [12345, true, ['req-1']]) {
        const entry = emit(svc(), { [field]: bad })
        expect(entry[field], `${field}=${JSON.stringify(bad)}`).toBe('[INVALID_ID]')
      }
    })

    it(`${field} 是 7 位以上纯数字（手机号、卡号形）：写 [INVALID_ID]`, () => {
      for (const bad of [PHONE, CARD, '1234567']) {
        const entry = emit(svc(), { [field]: bad })
        expect(entry[field], `${field}=${bad}`).toBe('[INVALID_ID]')
        expectAbsent(field, JSON.stringify(entry), [bad])
      }
    })

    it(`放行：${field} 为 6 位纯数字、字母数字混合、UUID 时原样保留且是字符串`, () => {
      for (const ok of ['123456', 'req-1380013', REQ_UUID, TRACE_HEX, 'req-f-001']) {
        const entry = emit(svc(), { [field]: ok })
        expect(entry[field], `${field}=${ok}`).toBe(ok)
      }
    })
  }
})

describe('FIX-M-I6-F · A3 tenantId 大小写归一', () => {
  it('大写 UUID 存为小写，listTenantLogs 用小写或大写都能查到', () => {
    const sec = svc()
    const entry = emit(sec, { tenantId: TENANT_UPPER })
    expect(entry.tenantId).toBe(TENANT_UPPER.toLowerCase())
    expect(sec.listTenantLogs(TENANT_UPPER.toLowerCase())).toHaveLength(1)
    expect(sec.listTenantLogs(TENANT_UPPER)).toHaveLength(1)
  })

  it('小写写入、大写查询同样匹配', () => {
    const sec = svc()
    emit(sec, { tenantId: TENANT_A })
    expect(sec.listTenantLogs(TENANT_A.toUpperCase())).toHaveLength(1)
  })

  it('跨租户：大写变体写入只归本租户，B 租户（含大写查询）查不到', () => {
    const sec = svc()
    emit(sec, { tenantId: TENANT_A.toUpperCase(), context: { buyerName: NAME_EN } })
    expect(sec.listTenantLogs(TENANT_B)).toHaveLength(0)
    expect(sec.listTenantLogs(TENANT_B.toUpperCase())).toHaveLength(0)
    const a = sec.listTenantLogs(TENANT_A)
    expect(a).toHaveLength(1)
    expect(a[0]?.tenantId).toBe(TENANT_A)
  })

  it('拒绝：非 UUID 的 tenantId 仍抛 invalid_input', () => {
    for (const bad of [EMAIL, NAME_EN, `${TENANT_A} `, '16000000-0000-4000-8000-0000000000g1']) {
      expectInvalidInput(() => emit(svc(), { tenantId: bad }), `tenantId ${bad}`)
    }
  })

  it('放行：tenantId 为 null 时保留 null', () => {
    expect(emit(svc(), { tenantId: null }).tenantId).toBeNull()
  })
})

describe('FIX-M-I6-F · A4 上下文清洗不抛错', () => {
  it('非白名单键的 getter 抛错：该值写 [UNREADABLE]，原始 Error 不冒出', () => {
    const context = {
      get secretThing(): string {
        throw new Error(`boom ${NAME_EN}`)
      },
    }
    const { ctx, json } = ctxOf(context)
    expect(Object.values(ctx)).toContain('[UNREADABLE]')
    expectAbsent('getter', json, [NAME_EN, 'boom'])
  })

  it('白名单键的 getter 抛错：同样写 [UNREADABLE]', () => {
    const context = {
      get channel(): string {
        throw new TypeError(`fail ${NAME_EN}`)
      },
      statusCode: 200,
    }
    const { ctx, json } = ctxOf(context)
    expect(ctx.channel).toBe('[UNREADABLE]')
    expect(ctx.statusCode).toBe(200)
    expectAbsent('白名单 getter', json, [NAME_EN])
  })

  it('嵌套对象里的 getter 与 Proxy get 抛错：不抛错，写 [UNREADABLE]', () => {
    const proxied = new Proxy(
      { channel: 'x' },
      {
        get() {
          throw new Error(`proxy ${NAME_EN}`)
        },
      },
    )
    const nested = {
      inner: {
        get channel(): string {
          throw new Error(`nested ${NAME_EN}`)
        },
      },
      proxied,
    }
    let json = ''
    expect(() => {
      json = ctxOf(nested).json
    }).not.toThrow()
    expect(json).toContain('[UNREADABLE]')
    expectAbsent('嵌套 getter', json, [NAME_EN])
  })

  it('放行：正常 getter 的白名单值照常读出', () => {
    const { ctx } = ctxOf({
      get channel() {
        return 'WEB_FORM'
      },
    })
    expect(ctx.channel).toBe('WEB_FORM')
  })
})

describe('FIX-M-I6-F · A5 Date 与 Error', () => {
  it('Date 在非白名单键下写 [REDACTED]，不输出 ISO 时间', () => {
    const { json } = ctxOf({ birthDate: new Date('1990-03-07T00:00:00Z'), when: new Date('2026-01-02T03:04:05Z') })
    expectAbsent('Date', json.replace(/"timestampIso":"[^"]*"/, ''), ['1990', '2026-01-02'])
    const ctx = emit(svc(), { context: { birthDate: new Date('1990-03-07T00:00:00Z') } }).sanitizedContext
    expect(Object.values(ctx)).toEqual(['[REDACTED]'])
  })

  it('Date 在白名单键下同样写 [REDACTED]', () => {
    const { ctx } = ctxOf({ durationMs: new Date('1990-03-07T00:00:00Z'), channel: new Date('1990-03-07T00:00:00Z') })
    expect(ctx.durationMs).toBe('[REDACTED]')
    expect(ctx.channel).toBe('[REDACTED]')
  })

  it('Invalid Date 同样写 [REDACTED]', () => {
    const { ctx } = ctxOf({ channel: new Date('not a date') })
    expect(ctx.channel).toBe('[REDACTED]')
  })

  it('Error 自定义 name（人名、邮箱）写 [REDACTED]，message 不输出', () => {
    const err = Object.assign(new Error(`lookup ${ADDR_EN}`), { name: 'ZhangWei' })
    const err2 = Object.assign(new Error('m'), { name: 'bob_example_com' })
    const { json } = ctxOf({ err, errorCode: err2 })
    expectAbsent('Error 自定义 name', json, ['ZhangWei', 'bob_example_com', ADDR_EN, 'lookup'])
    expect(json).toContain('[REDACTED]')
  })

  it('放行：标准错误名（Error、TypeError、RangeError、SyntaxError、ReferenceError、AppError）保留，message 不输出', () => {
    const errors = [
      new Error(`a ${NAME_EN}`),
      new TypeError(`b ${NAME_EN}`),
      new RangeError(`c ${NAME_EN}`),
      new SyntaxError(`d ${NAME_EN}`),
      new ReferenceError(`e ${NAME_EN}`),
      new AppError('invalid_input', `f ${NAME_EN}`),
    ]
    for (const e of errors) {
      const { json } = ctxOf({ err: e })
      expect(json, `${e.name} 应保留`).toContain(`"${e.name}"`)
      expectAbsent(`${e.name} message`, json, [NAME_EN])
    }
  })
})

describe('FIX-M-I6-F · A6 白名单键下的数值范围与数组', () => {
  it('statusCode 超出 100–599 或非整数写 [REDACTED]', () => {
    for (const bad of [99, 600, 503.5, -200, Number(CARD), Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(ctxOf({ statusCode: bad }).ctx.statusCode, `statusCode=${bad}`).toBe('[REDACTED]')
    }
  })

  it('放行：statusCode 100、200、599 原样', () => {
    for (const ok of [100, 200, 599]) {
      expect(ctxOf({ statusCode: ok }).ctx.statusCode).toBe(ok)
    }
  })

  for (const key of ['durationMs', 'count', 'attempt'] as const) {
    it(`${key} 超出 0–10^9 或非有限数写 [REDACTED]`, () => {
      for (const bad of [-1, 1_000_000_001, Number(PHONE), Number.NaN, Number.NEGATIVE_INFINITY]) {
        expect(ctxOf({ [key]: bad }).ctx[key], `${key}=${bad}`).toBe('[REDACTED]')
      }
    })

    it(`放行：${key} 为 0、12.5、10^9 原样`, () => {
      for (const ok of [0, 12.5, 1_000_000_000]) {
        expect(ctxOf({ [key]: ok }).ctx[key], `${key}=${ok}`).toBe(ok)
      }
    })
  }

  it('手机号、卡号作为白名单键的数值不原样输出', () => {
    const { json } = ctxOf({ count: Number(PHONE), statusCode: Number(CARD) })
    expectAbsent('白名单数值', json, [PHONE, String(Number(CARD))])
  })

  it('白名单键下的数组整体写 [REDACTED]', () => {
    const { ctx, json } = ctxOf({ channel: ['ZhangWei', EMAIL, PHONE], errorCode: ['A', 'B'], count: [1, 2] })
    expect(ctx.channel).toBe('[REDACTED]')
    expect(ctx.errorCode).toBe('[REDACTED]')
    expect(ctx.count).toBe('[REDACTED]')
    expectAbsent('白名单数组', json, ['ZhangWei', EMAIL, PHONE])
  })
})

describe('FIX-M-I6-F · A7 非白名单键名一律换成 [key_n]', () => {
  it('标识符形状的非白名单键名（像人名、像邮箱）换成占位名', () => {
    const { ctx, json } = ctxOf({ ZhangWei: 1, bob_example_com: 2, stage: 'x' })
    expectAbsent('键名', json, ['ZhangWei', 'bob_example_com', '"stage"'])
    for (const k of Object.keys(ctx)) expect(k, `键名 ${k}`).toMatch(KEY_PLACEHOLDER_RE)
    expect(Object.keys(ctx)).toHaveLength(3)
  })

  it('嵌套对象里的非白名单键名同样替换，白名单键名保留', () => {
    const { ctx } = ctxOf({ inner: { JohnSmith: 1, channel: 'EMAIL' } })
    const [outerKey] = Object.keys(ctx)
    expect(outerKey).toMatch(KEY_PLACEHOLDER_RE)
    const inner = ctx[outerKey as string] as Record<string, unknown>
    expect(inner.channel).toBe('EMAIL')
    const others = Object.keys(inner).filter((k) => k !== 'channel')
    expect(others).toHaveLength(1)
    expect(others[0]).toMatch(KEY_PLACEHOLDER_RE)
  })

  it('同一层的多个非白名单键得到互不相同的占位名，不互相覆盖', () => {
    const { ctx } = ctxOf({ a: 1, b: 2, c: 3, d: 4 })
    const keys = Object.keys(ctx)
    expect(keys).toHaveLength(4)
    expect(new Set(keys).size).toBe(4)
  })

  it('放行：白名单键名原样保留', () => {
    const { ctx } = ctxOf({ channel: 'WEB_FORM', statusCode: 503, durationMs: 12, count: 3, attempt: 2, errorCode: 'UPSTREAM_TIMEOUT', retryable: false })
    expect(Object.keys(ctx).sort()).toEqual(['attempt', 'channel', 'count', 'durationMs', 'errorCode', 'retryable', 'statusCode'])
  })
})

describe('FIX-M-I6-F · A8 白名单字符串值总预算 2048', () => {
  const MARKERS = new Set(['[REDACTED]', '[TRUNCATED]', '[UNREADABLE]', '[BINARY]', '[CIRCULAR]', '[INVALID_ID]'])
  function collectStrings(v: unknown, out: string[]): void {
    if (typeof v === 'string') {
      if (!MARKERS.has(v)) out.push(v)
      return
    }
    if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out)
  }

  it('超出预算：字符串值合计不超过 2048，并出现 [TRUNCATED]', () => {
    const context: Record<string, unknown> = {}
    for (let i = 0; i < 40; i += 1) {
      context[`g${i}`] = { channel: `C${i}_${'a'.repeat(60)}`, errorCode: `E${i}_${'b'.repeat(60)}` }
    }
    const { ctx, json } = ctxOf(context)
    const strings: string[] = []
    collectStrings(ctx, strings)
    const total = strings.reduce((s, x) => s + x.length, 0)
    expect(total, `字符串合计 ${total}`).toBeLessThanOrEqual(2048)
    expect(json).toContain('[TRUNCATED]')
  })

  it('放行：预算内的白名单字符串原样，不出现 [TRUNCATED]', () => {
    const long = `X_${'a'.repeat(62)}`
    const { ctx, json } = ctxOf({ channel: long, errorCode: 'UPSTREAM_TIMEOUT', nested: { channel: 'EMAIL' } })
    expect(ctx.channel).toBe(long)
    expect(ctx.errorCode).toBe('UPSTREAM_TIMEOUT')
    expect(json).not.toContain('[TRUNCATED]')
  })
})

describe('FIX-M-I6-F · A9 二进制对象不展开', () => {
  const binaries: Array<[string, () => unknown]> = [
    ['Buffer', () => Buffer.from(`${NAME_EN} ${PHONE}`)],
    ['Uint8Array', () => new TextEncoder().encode(`${NAME_EN} ${PHONE}`)],
    ['Float64Array', () => new Float64Array([Number(PHONE)])],
    ['ArrayBuffer', () => new TextEncoder().encode(NAME_EN).buffer],
    ['DataView', () => new DataView(new TextEncoder().encode(NAME_EN).buffer)],
  ]
  for (const [name, make] of binaries) {
    it(`${name} 在非白名单键与白名单键下都写 [BINARY]`, () => {
      const { ctx, json } = ctxOf({ blob: make(), channel: make() })
      expect(ctx.channel).toBe('[BINARY]')
      expect(Object.values(ctx)).toEqual(['[BINARY]', '[BINARY]'])
      expectAbsent(name, json, [NAME_EN, PHONE, '"90"', '"0":'])
    })
  }

  it('放行：普通数组与对象（非白名单）仍按结构清洗，不当作二进制', () => {
    const { json } = ctxOf({ list: [1, 2], obj: { channel: 'EMAIL' } })
    expect(json).not.toContain('[BINARY]')
    expect(json).toContain('"EMAIL"')
  })
})

describe('FIX-M-I6-F · 回归：跨租户日志隔离', () => {
  it('A 租户写入的日志 B 租户查不到；A 查到的已脱敏', () => {
    const sec = svc()
    emit(sec, { tenantId: TENANT_A, context: { buyerName: NAME_EN, iban: IBAN, channel: 'WEB_FORM' } })
    emit(sec, { tenantId: TENANT_A, level: 'ERROR', context: { channel: 'EMAIL' } })
    expect(sec.listTenantLogs(TENANT_B)).toHaveLength(0)
    const a = sec.listTenantLogs(TENANT_A)
    expect(a).toHaveLength(2)
    expect(a.every((e) => e.tenantId === TENANT_A)).toBe(true)
    expectAbsent('A 列表', JSON.stringify(a), [NAME_EN, IBAN])
  })

  it('B 租户写入不落到 A；平台日志（null）不出现在任何租户列表', () => {
    const sec = svc()
    emit(sec, { tenantId: TENANT_B })
    emit(sec, { tenantId: null })
    expect(sec.listTenantLogs(TENANT_A)).toHaveLength(0)
    expect(sec.listTenantLogs(TENANT_B)).toHaveLength(1)
  })

  it('非法 tenantId 被拒绝后，合法租户的日志数不变', () => {
    const sec = svc()
    emit(sec, { tenantId: TENANT_A })
    expectInvalidInput(() => emit(sec, { tenantId: EMAIL }), 'tenantId 邮箱')
    expect(sec.listTenantLogs(TENANT_A)).toHaveLength(1)
    expect(sec.listTenantLogs(EMAIL)).toHaveLength(0)
  })
})

// ================================================================ B. redactSensitivePayload

describe('FIX-M-I6-F · B1 对象键名清洗', () => {
  const redact = (v: unknown) => svc().redactSensitivePayload(v) as Record<string, unknown>

  it('键名含邮箱、7 位以上数字串、IBAN、身份证号：换成 [key_n]，原文不出现', () => {
    const out = redact({ byBuyer: { [EMAIL]: 3, [PHONE]: 4, [`acct ${IBAN}`]: 5, [ID_CN_X]: 6, order1234567: 7 } })
    const json = JSON.stringify(out)
    expectAbsent('键名', json, [EMAIL, PHONE, IBAN, ID_CN_X, '1234567'])
    const inner = out.byBuyer as Record<string, unknown>
    const keys = Object.keys(inner)
    expect(keys).toHaveLength(5)
    for (const k of keys) expect(k, `键名 ${k}`).toMatch(KEY_PLACEHOLDER_RE)
    expect(new Set(keys).size).toBe(5)
  })

  it('键名经文本脱敏会被改写（密钥形）：换成 [key_n]', () => {
    const secretKey = 'sk' + '_live_' + 'Q'.repeat(24)
    const out = redact({ [secretKey]: 'x', [`Bearer ${'Z'.repeat(20)}`]: 'y' })
    const json = JSON.stringify(out)
    expectAbsent('密钥形键名', json, [secretKey, 'Z'.repeat(20)])
    for (const k of Object.keys(out)) expect(k).toMatch(KEY_PLACEHOLDER_RE)
  })

  it('放行：普通键名（含 6 位以下数字）原样', () => {
    const value = { orderId: 'ORD-1001', sku123456: 2, count: 3, note: 'hello world', filename: 'a.txt', hostname: 'h' }
    expect(redact(value)).toEqual(value)
  })
})

describe('FIX-M-I6-F · B2 自由文本 IBAN 与身份证变体', () => {
  const redactNote = (note: string) => JSON.stringify(svc().redactSensitivePayload({ note }))
  const ibanGroups = (sep: string) => ['DE89', '3704', '0044', '0532', '0130', '00'].join(sep)
  const toFullWidth = (s: string) => s.replace(/[A-Za-z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))

  const ibanCases: Array<[string, string]> = [
    ['小写连写', IBAN.toLowerCase()],
    ['单空格分组', ibanGroups(' ')],
    ['小写单空格分组', ibanGroups(' ').toLowerCase()],
    ['连字符分组', ibanGroups('-')],
    ['GB 字母段', 'GB82' + 'WEST' + '1234' + '5698' + '7654' + '32'],
    ['GB 单空格分组', ['GB82', 'WEST', '1234', '5698', '7654', '32'].join(' ')],
    ['全角字母数字', toFullWidth(IBAN)],
    ['全角国家码', `ＤＥ${IBAN.slice(2)}`],
    ['紧贴中文', `账户${IBAN}转账`],
    ['冒号后', `IBAN:${IBAN}`],
  ]
  for (const [label, iban] of ibanCases) {
    it(`IBAN ${label}：不原样输出，也不残留后半段`, () => {
      const out = redactNote(`pay to ${iban} today`)
      expectAbsent(label, out, [iban, '04400532', '0532 0130', '0532-0130', '56987654', toFullWidth('0532')])
      expect(out).toContain('today')
    })
  }

  const idCases: Array<[string, string]> = [
    ['18 位 X 大写', ID_CN_X],
    ['18 位 x 小写', ID_CN_X.toLowerCase()],
    ['18 位数字结尾', ID_CN_DIGIT],
    ['15 位旧号', ID_CN_OLD15],
    ['空格分组', '110105 19491231 002X'],
    ['连字符分组', '110105-19491231-002X'],
    ['全角数字', toFullWidth(ID_CN_X)],
    ['紧贴中文', `身份证${ID_CN_X}号`],
  ]
  for (const [label, id] of idCases) {
    it(`身份证 ${label}：不原样输出`, () => {
      const out = redactNote(`证件 ${id} 已核验`)
      expectAbsent(label, out, [id, '19491231', '491231002', toFullWidth('19491231')])
      expect(out).toContain('已核验')
    })
  }

  it('放行：普通订单文本、短数字与 UUID 原样', () => {
    const value = { note: 'buyer requested 200 units of SKU-1001, ORD-2026-0042', ref: 'Order No: 00987654321', id: REQ_UUID }
    expect(svc().redactSensitivePayload(value)).toEqual(value)
  })
})

describe('FIX-M-I6-F · B3 键名黑名单补齐', () => {
  const KEYS = [
    'displayName',
    'realName',
    'holderName',
    'accountHolder',
    'cardholder',
    'legalName',
    'consignee',
    'buyer',
    'street',
    'city',
    'zip',
    'postcode',
    'dob',
    'birthday',
    'idNo',
    'documentNumber',
  ]
  const MARK = 'Zq Placeholder Value'
  for (const key of KEYS) {
    it(`${key} 的值整体遮蔽（字符串与数字）`, () => {
      const out = svc().redactSensitivePayload({ [key]: MARK, nested: { [key]: 19900307 } }) as Record<string, unknown>
      const json = JSON.stringify(out)
      expectAbsent(key, json, [MARK, '19900307'])
    })
  }

  it('大小写、下划线、连字符变体同样遮蔽', () => {
    const variants = ['display_name', 'Real-Name', 'CARDHOLDER', 'account_holder', 'Post-Code', 'ID_NO', 'document-number', 'Birthday', 'ZIP', 'Legal_Name']
    for (const key of variants) {
      const json = JSON.stringify(svc().redactSensitivePayload({ [key]: MARK }))
      expectAbsent(key, json, [MARK])
    }
  })

  it('放行：不在黑名单的普通键原样', () => {
    const value = { orderId: 'ORD-1001', quantity: 3, currency: 'USD', status: 'OPEN', note: 'hello world', filename: 'a.txt', pathname: '/p' }
    expect(svc().redactSensitivePayload(value)).toEqual(value)
  })
})

describe('FIX-M-I6-F · B4 Error.message 按自由文本脱敏', () => {
  it('message 中的邮箱、手机号、IBAN、身份证号、卡号被遮蔽', () => {
    const err = new Error(`notify ${EMAIL} / ${PHONE}, refund ${IBAN}, id ${ID_CN_X}, card ${CARD}`)
    const json = JSON.stringify(svc().redactSensitivePayload({ e: err, list: [err] }))
    expectAbsent('Error.message', json, [EMAIL, PHONE, IBAN, ID_CN_X, CARD])
    expect(json).toContain('notify')
  })

  it('嵌套在对象里的 Error 同样处理，IBAN 小写变体也遮蔽', () => {
    const json = JSON.stringify(svc().redactSensitivePayload({ cause: { inner: new TypeError(`acct ${IBAN.toLowerCase()}`) } }))
    expectAbsent('嵌套 Error', json, [IBAN.toLowerCase()])
  })

  it('放行：普通 message 原样，name 保留', () => {
    const out = svc().redactSensitivePayload({ e: new RangeError('upstream timeout after 3 attempts') }) as { e: { name: string; message: string } }
    expect(out.e.name).toBe('RangeError')
    expect(out.e.message).toBe('upstream timeout after 3 attempts')
  })
})

// ================================================================ C. renderWellKnownSecurityTxt

describe('FIX-M-I6-F · C renderWellKnownSecurityTxt 字段格式校验', () => {
  const VALID = {
    securityEmail: 'security@trade-platform.example.com',
    canonicalUrl: 'https://trade-platform.example.com/.well-known/security.txt',
    expiresIso: '2027-11-28T00:00:00.000Z',
  }
  const render = (over: Record<string, unknown>) =>
    createMediaStudioAndOpsPanoramaSuite().renderWellKnownSecurityTxt({ ...VALID, ...over } as unknown as typeof VALID)

  afterEach(() => {
    vi.useRealTimers()
  })

  const rejects: Array<[string, Record<string, unknown>]> = [
    ['securityEmail 非字符串', { securityEmail: 123 }],
    ['canonicalUrl 非字符串', { canonicalUrl: { href: VALID.canonicalUrl } }],
    ['expiresIso 非字符串', { expiresIso: new Date('2099-01-01T00:00:00Z') }],
    ['securityEmail 空白', { securityEmail: '   ' }],
    ['canonicalUrl 空串', { canonicalUrl: '' }],
    ['expiresIso 空白', { expiresIso: ' ' }],
    ['securityEmail 夹带文字', { securityEmail: 'not an email Policy: https://evil.example' }],
    ['securityEmail 无 @', { securityEmail: 'security.trade-platform.example.com' }],
    ['securityEmail 无域名点', { securityEmail: 'security@localhost' }],
    ['securityEmail 含尖括号', { securityEmail: 'a<b>@example.com' }],
    ['securityEmail 含 TAB', { securityEmail: 'security@trade-platform.example.com\u0009x' }],
    ['canonicalUrl javascript:', { canonicalUrl: 'javascript:alert(1)' }],
    ['canonicalUrl http:', { canonicalUrl: 'http://trade-platform.example.com/.well-known/security.txt' }],
    ['canonicalUrl data:', { canonicalUrl: 'data:text/plain,hi' }],
    ['canonicalUrl 非网址', { canonicalUrl: 'trade-platform.example.com/security.txt' }],
    ['canonicalUrl 含空格', { canonicalUrl: 'https://trade-platform.example.com/a b' }],
    ['canonicalUrl 含 DEL', { canonicalUrl: 'https://trade-platform.example.com/\u007f' }],
    ['expiresIso 自然语言', { expiresIso: 'March 7, 2027' }],
    ['expiresIso 仅日期', { expiresIso: '2027-11-28' }],
    ['expiresIso 无时区', { expiresIso: '2027-11-28T00:00:00' }],
    ['expiresIso 过去时间', { expiresIso: '2000-01-01T00:00:00Z' }],
    ['expiresIso 非法日期', { expiresIso: '2027-13-45T00:00:00Z' }],
  ]
  for (const [label, over] of rejects) {
    it(`拒绝：${label} 抛 invalid_input`, () => {
      expectInvalidInput(() => render(over), label)
    })
  }

  it('拒绝：expiresIso 早于服务当前时间（固定时钟到 2028 年）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2028-01-01T00:00:00Z'))
    expectInvalidInput(() => render({}), 'Expires 已过期')
  })

  it('放行：合法输入输出四行，格式保持现状', () => {
    expect(render({})).toBe(
      [
        'Contact: mailto:security@trade-platform.example.com',
        'Expires: 2027-11-28T00:00:00.000Z',
        'Preferred-Languages: en, zh',
        'Canonical: https://trade-platform.example.com/.well-known/security.txt',
        '',
      ].join('\n'),
    )
  })

  it('放行：带时区偏移的未来时间与无毫秒时间可用', () => {
    for (const expiresIso of ['2099-06-30T12:00:00+08:00', '2099-01-01T00:00:00Z']) {
      const txt = render({ expiresIso })
      expect(txt).toContain(`Expires: ${expiresIso}`)
      expect(txt.split('\n').filter((l) => l.length > 0)).toHaveLength(4)
    }
  })

  it('放行：固定时钟早于 Expires 时照常输出', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    expect(render({})).toContain('Expires: 2027-11-28T00:00:00.000Z')
  })
})
