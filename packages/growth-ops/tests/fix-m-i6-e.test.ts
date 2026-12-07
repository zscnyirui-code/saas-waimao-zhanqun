// 由非实现方编写的锁定验收测试（FIX-M-I6-E）。实现方不得修改本文件。
// 依据：docs/engineering/reviews/FIX-M-I6-cross-review.md 的中-1、低-2、低-4；
//   docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志带租户与请求编号，不含个人数据；错误追踪上报前清洗敏感字段”，
//   I6-10“公布安全联系方式和披露政策”）。
//
// 约定（接口与行为，实现按此对齐）：
// 一、emitStructuredLog 的 context 改为白名单放行（中-1）：
//   - 下列可观测字段（键名区分大小写）在值为“枚举型短标记”（匹配 /^[A-Za-z0-9_.:-]{1,64}$/）或有限数值、布尔值时原样保留：
//       channel、statusCode、durationMs、count、attempt、errorCode、retryable。
//     实现可以有更大的白名单，但不得小于这一组；白名单内的键若值是带空格的自由文本（如人名），同样不得原样输出。
//   - 白名单外的键：字符串值一律遮蔽或丢弃（不论内容是否“像”个人数据）；数字值同样不得原样输出（数字类型的手机号、卡号不能绕过）；
//     bigint、Error、嵌套对象、数组都不能把原值带出来。Error 的 message 属于自由文本，同样不得带出姓名、地址。
//   - 对象键名本身可能是个人数据（如 {byBuyer:{'bob@example.com':3}}），键名不得原样输出（低-4）。
//   - event 字段：'inquiry.received' 这类枚举型事件名原样保留（已锁定），带人名的自由文本事件名不得原样输出。
// 二、requestId、traceId、tenantId（低-4）：
//   - 符合预期格式的原样保留：UUID、32 位十六进制 trace id、以及已锁定测试里使用的 'req-fix-i6-002'、'trace-fix-i6-002' 这类
//     [A-Za-z0-9._:-] 组成的短标记；tenantId 为 UUID 或 null 时原样保留。
//   - 不符合的（含 @、空格、中文等）不得原样进入日志条目：可以遮蔽，也可以拒绝（抛 AppError，code 为 'invalid_input'）。
// 三、redactSensitivePayload 仍是通用脱敏（已锁定测试要求 note:'hello world' 等普通对象原样保留），但需补齐：
//   - 键名为姓名、地址、证件、IBAN、手机、卡号、cvv、otp、passcode 一类的值整体遮蔽，数字类型的值同样遮蔽；
//   - 自由文本里的 18 位中国身份证号（数字或 X 结尾，校验位正确）、IBAN 不得原样输出。
// 四、renderWellKnownSecurityTxt（ops-panorama-impl.ts，低-2）：任一字段含 CR、LF、U+0085、U+2028、U+2029、
//   垂直制表、换页、NUL 等控制字符时，要么抛 AppError（code 'invalid_input'），要么清洗后输出；
//   无论哪种，输出都不能多出注入的 Contact/Policy 等行，且除 '\n' 外不含控制字符或 Unicode 行分隔符。
// 纯函数测试，不连数据库。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createMediaStudioAndOpsPanoramaSuite, createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const TENANT_A = '16000000-0000-4000-8000-0000000000e1'
const TENANT_B = '16000000-0000-4000-8000-0000000000e2'
const REQ_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const TRACE_HEX = '4bf92f3577b34da6a3ce929d0e0e4736'

// 个人数据样例
const NAME_EN = 'Zhang Wei'
const NAME_ZH = '张伟'
const NAME_EN2 = 'John Smith'
const ADDR_EN = '221B Baker Street'
const ADDR_ZH = '北京市朝阳区建国路8号'
const ID_CN_X = '11010519491231002X'
const ID_CN_DIGIT = '320106198504123712'
const PASSPORT = 'E12345678'
const IBAN = 'DE89370400440532013000'
const CARD = '4111111111111111'
const PHONE = '13800138000'

const PII_FRAGMENTS = [NAME_EN, NAME_ZH, NAME_EN2, ADDR_EN, ADDR_ZH, ID_CN_X, ID_CN_DIGIT, PASSPORT, IBAN, CARD, PHONE, 'Baker Street', '建国路']

function log(context: Record<string, unknown>, extra: Partial<{ requestId: string; traceId: string; tenantId: string | null; event: string }> = {}) {
  const sec = svc()
  const entry = sec.emitStructuredLog({
    level: 'INFO',
    tenantId: extra.tenantId === undefined ? TENANT_A : extra.tenantId,
    requestId: extra.requestId ?? REQ_UUID,
    traceId: extra.traceId ?? TRACE_HEX,
    event: extra.event ?? 'inquiry.received',
    context,
  })
  return { sec, entry, json: JSON.stringify(entry), listed: JSON.stringify(sec.listTenantLogs(TENANT_A)) }
}

function expectAbsent(label: string, haystack: string, needles: readonly string[]) {
  for (const n of needles) {
    expect(haystack.includes(n), `${label}：输出里不应出现 ${JSON.stringify(n)}，实际 ${haystack.slice(0, 400)}`).toBe(false)
  }
}

// ---------------------------------------------------------------- 一、白名单（中-1）

describe('FIX-M-I6-E · 中-1 emitStructuredLog 上下文按白名单放行', () => {
  const nameKeys = ['name', 'customerName', 'contactPerson', 'buyerName', 'buyer', 'x1', 'zz_unknown_field']
  for (const key of nameKeys) {
    it(`姓名放在键 ${key} 下（中英文）不得原样进日志`, () => {
      for (const v of [NAME_EN, NAME_ZH]) {
        const r = log({ [key]: v })
        expectAbsent(`${key}=${v}`, r.json, [v])
        expectAbsent(`${key}=${v} listTenantLogs`, r.listed, [v])
      }
    })
  }

  it('地址、身份证号（X 结尾与数字结尾）、护照号、IBAN、卡号、手机号作为字符串值都不得原样进日志', () => {
    const r = log({
      shippingAddress: `No. 8 Jianguo Rd, ${ADDR_ZH}`,
      addr: ADDR_EN,
      idCardNo: ID_CN_X,
      nationalId: ID_CN_DIGIT,
      passportNo: PASSPORT,
      iban: IBAN,
      payoutAccount: IBAN,
      cardNumber: CARD,
      mobile: PHONE,
    })
    expectAbsent('结构化字段', r.json, [ADDR_ZH, ADDR_EN, 'Jianguo Rd', ID_CN_X, ID_CN_DIGIT, PASSPORT, IBAN, CARD, PHONE])
  })

  it('自由文本 message / note / detail 里夹带的姓名、地址、证件号、IBAN 不得原样进日志', () => {
    const r = log({
      message: `Call ${NAME_EN2}, ${ADDR_EN}, London. passport ${PASSPORT}`,
      note: `${NAME_ZH} ${ADDR_ZH} 身份证 ${ID_CN_X}`,
      detail: `refund to ${IBAN} for ${NAME_EN}, id ${ID_CN_DIGIT}`,
    })
    expectAbsent('自由文本', r.json, PII_FRAGMENTS)
  })

  it('白名单外的普通字符串（不像个人数据）同样不得原样输出：默认拒绝而非黑名单', () => {
    const marker = 'Opaque Free Text Marker Qx7'
    const r = log({ remark: marker, comment: 'plainlowercaseword', anything: 'SKU-1001' })
    expectAbsent('白名单外字符串', r.json, [marker, 'plainlowercaseword', 'SKU-1001'])
  })

  it('白名单内的键如果装的是带空格的自由文本（人名、地址），同样不得原样输出', () => {
    const r = log({ channel: NAME_EN, errorCode: `${NAME_EN2} ${ADDR_EN}` })
    expectAbsent('白名单键自由文本', r.json, [NAME_EN, NAME_EN2, ADDR_EN])
  })

  it('嵌套对象与数组里的个人数据同样处理', () => {
    const r = log({
      inquiry: {
        buyer: { name: NAME_EN, address: { line1: ADDR_EN, city: 'London' } },
        participants: [NAME_ZH, { contactPerson: NAME_EN2 }, [[{ deep: ID_CN_X }]]],
      },
      list: [IBAN, PASSPORT, { note: ADDR_ZH }],
    })
    expectAbsent('嵌套', r.json, PII_FRAGMENTS)
  })

  it('数字类型的手机号、卡号（白名单外键）不得原样进日志', () => {
    const r = log({ phoneNum: 13800138000, cardNum: 4111111111111111, buyerRef: 13800138000, nested: { n: 4111111111111111 }, arr: [13800138000] })
    expectAbsent('数字原值', r.json, [PHONE, CARD])
  })

  it('bigint、Error、Date 之外的对象等非字符串原值不能绕过白名单', () => {
    const err = new Error(`lookup failed for ${NAME_EN} at ${ADDR_EN}, id ${ID_CN_X}`)
    const r = log({ big: 4111111111111111n, phoneBig: 13800138000n, err, errors: [err], cause: { inner: new Error(`${NAME_ZH} ${ADDR_ZH}`) } })
    expectAbsent('非字符串原值', r.json, [CARD, PHONE, NAME_EN, ADDR_EN, ID_CN_X, NAME_ZH, ADDR_ZH])
  })

  it('event 是带人名的自由文本时不得原样进日志', () => {
    const r = log({}, { event: `customer ${NAME_EN} placed order` })
    expectAbsent('event', r.json, [NAME_EN])
    const r2 = log({}, { event: `${NAME_ZH}下单` })
    expectAbsent('event 中文', r2.json, [NAME_ZH])
  })

  it('跨租户：A 租户写入含个人数据的日志，B 租户查不到；A 租户查到的也已脱敏', () => {
    const sec = svc()
    sec.emitStructuredLog({
      level: 'WARN',
      tenantId: TENANT_A,
      requestId: REQ_UUID,
      traceId: TRACE_HEX,
      event: 'inquiry.received',
      context: { name: NAME_EN, iban: IBAN },
    })
    expect(sec.listTenantLogs(TENANT_B)).toHaveLength(0)
    const listedA = sec.listTenantLogs(TENANT_A)
    expect(listedA).toHaveLength(1)
    expectAbsent('A 租户列表', JSON.stringify(listedA), [NAME_EN, IBAN])
  })
})

// ---------------------------------------------------------------- 回归：可观测字段保留

describe('FIX-M-I6-E · 回归：白名单内的可观测字段原样保留，日志仍可排障', () => {
  it('channel、statusCode、durationMs、count、attempt、errorCode、retryable 原样保留', () => {
    const { entry } = log({
      channel: 'WEB_FORM',
      statusCode: 503,
      durationMs: 1234,
      count: 3,
      attempt: 2,
      errorCode: 'UPSTREAM_TIMEOUT',
      retryable: true,
    })
    const ctx = entry.sanitizedContext as Record<string, unknown>
    expect(ctx.channel).toBe('WEB_FORM')
    expect(ctx.statusCode).toBe(503)
    expect(ctx.durationMs).toBe(1234)
    expect(ctx.count).toBe(3)
    expect(ctx.attempt).toBe(2)
    expect(ctx.errorCode).toBe('UPSTREAM_TIMEOUT')
    expect(ctx.retryable).toBe(true)
  })

  it('白名单字段与个人数据混排：个人数据被处理，可观测字段不受影响', () => {
    const { entry, json } = log({ channel: 'EMAIL', statusCode: 200, customerName: NAME_EN, iban: IBAN })
    const ctx = entry.sanitizedContext as Record<string, unknown>
    expect(ctx.channel).toBe('EMAIL')
    expect(ctx.statusCode).toBe(200)
    expectAbsent('混排', json, [NAME_EN, IBAN])
  })

  it('level、event、UUID 形式的 tenantId/requestId 与十六进制 traceId 原样保留，tenantId 为 null 也保留', () => {
    const { entry } = log({ channel: 'WEB_FORM' })
    expect(entry.level).toBe('INFO')
    expect(entry.event).toBe('inquiry.received')
    expect(entry.tenantId).toBe(TENANT_A)
    expect(entry.requestId).toBe(REQ_UUID)
    expect(entry.traceId).toBe(TRACE_HEX)
    const platform = log({}, { tenantId: null })
    expect(platform.entry.tenantId).toBeNull()
  })

  it('短标记形式的 requestId / traceId（如 req-e-001、trace-e-001）原样保留', () => {
    const { entry } = log({}, { requestId: 'req-e-001', traceId: 'trace-e-001' })
    expect(entry.requestId).toBe('req-e-001')
    expect(entry.traceId).toBe('trace-e-001')
  })
})

// ---------------------------------------------------------------- 二、键名与 ID 字段（低-4）

describe('FIX-M-I6-E · 低-4 对象键名与 requestId / traceId / tenantId 不得夹带个人数据', () => {
  it('对象键名里的邮箱、姓名、手机号不得原样输出', () => {
    const r = log({ byBuyer: { 'bob@example.com': 3, [NAME_EN]: 1, [NAME_ZH]: 2, [PHONE]: 4 } })
    expectAbsent('键名', r.json, ['bob@example.com', NAME_EN, NAME_ZH, PHONE])
  })

  it('数组里对象的键名同样处理', () => {
    const r = log({ rows: [{ 'alice@buyer.example': 'x' }, { [IBAN]: 1 }] })
    expectAbsent('数组内键名', r.json, ['alice@buyer.example', IBAN])
  })

  for (const field of ['requestId', 'traceId'] as const) {
    it(`${field} 不符合预期格式（邮箱、人名、中文、含空格）时不得原样进日志`, () => {
      for (const bad of ['bob@example.com', NAME_EN, NAME_ZH, `req ${PHONE}`]) {
        let json = ''
        try {
          json = log({}, { [field]: bad }).json
        } catch (err) {
          expect(err, `${field}=${bad} 抛错须为 AppError`).toBeInstanceOf(AppError)
          expect((err as AppError).code).toBe('invalid_input')
          continue
        }
        expectAbsent(`${field}=${bad}`, json, [bad, 'bob@example.com', NAME_EN, NAME_ZH, PHONE])
      }
    })
  }

  it('tenantId 不是 UUID（如邮箱、人名）时不得原样进日志，也不能借此查回原值', () => {
    for (const bad of ['bob@example.com', NAME_EN]) {
      const sec = svc()
      let entryJson = ''
      try {
        entryJson = JSON.stringify(
          sec.emitStructuredLog({ level: 'INFO', tenantId: bad, requestId: REQ_UUID, traceId: TRACE_HEX, event: 'inquiry.received', context: {} }),
        )
      } catch (err) {
        expect(err, `tenantId=${bad} 抛错须为 AppError`).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
        continue
      }
      expectAbsent(`tenantId=${bad}`, entryJson, [bad])
      expectAbsent(`tenantId=${bad} 列表`, JSON.stringify(sec.listTenantLogs(bad)), [bad])
      // 非法 tenantId 的日志不能落进合法租户
      expect(sec.listTenantLogs(TENANT_A)).toHaveLength(0)
    }
  })
})

// ---------------------------------------------------------------- 三、redactSensitivePayload 补齐（中-1 探针 R1）

describe('FIX-M-I6-E · 中-1 redactSensitivePayload 补齐个人数据键名、数字值与证件/IBAN 格式', () => {
  const redact = (v: unknown) => JSON.stringify(svc().redactSensitivePayload(v))

  it('姓名、地址、证件、IBAN、手机、卡号、cvv、otp、passcode 类键名的值整体遮蔽（含数字类型）', () => {
    const out = redact({
      buyerName: NAME_EN,
      customerName: NAME_ZH,
      shippingAddress: `No. 8 Jianguo Rd, ${ADDR_ZH}`,
      idCardNo: ID_CN_X,
      passportNo: PASSPORT,
      iban: IBAN,
      phoneNum: 13800138000,
      cardNum: 4111111111111111,
      cvv: '737',
      otp: '482913',
      passcode: 'Pz9-fake-passcode-737',
    })
    expectAbsent('键名遮蔽', out, [NAME_EN, NAME_ZH, ADDR_ZH, 'Jianguo Rd', ID_CN_X, PASSPORT, IBAN, PHONE, CARD, '737', '482913', 'Pz9-fake-passcode-737'])
  })

  it('自由文本里的 18 位身份证号（X 结尾与数字结尾）与 IBAN 不得原样输出', () => {
    const out = redact({ remark: `id ${ID_CN_X} / ${ID_CN_DIGIT}, pay to ${IBAN}`, list: [`IBAN: ${IBAN}`] })
    expectAbsent('自由文本证件', out, [ID_CN_X, ID_CN_DIGIT, IBAN])
  })

  it('回归：普通对象与订单号不受影响', () => {
    const value = { orderId: 'ORD-1001', count: 3, tags: ['a', 'b'], note: 'hello world', ref: 'Order No: 00987654321' }
    expect(svc().redactSensitivePayload(value)).toEqual(value)
  })
})

// ---------------------------------------------------------------- 四、renderWellKnownSecurityTxt（低-2）

describe('FIX-M-I6-E · 低-2 renderWellKnownSecurityTxt 拒绝或清洗换行与控制字符', () => {
  const VALID = {
    securityEmail: 'security@trade-platform.example.com',
    canonicalUrl: 'https://trade-platform.example.com/.well-known/security.txt',
    expiresIso: '2027-11-28T00:00:00.000Z',
  }
  const SEPARATORS: Array<[string, string]> = [
    ['LF', '\n'],
    ['CR', '\r'],
    ['CRLF', '\r\n'],
    ['NEL U+0085', '\u0085'],
    ['LS U+2028', '\u2028'],
    ['PS U+2029', '\u2029'],
    ['VT', '\u000b'],
    ['FF', '\u000c'],
    ['NUL', '\u0000'],
  ]
  // 除 \n 外不得出现的字符：C0 控制字符、DEL、C1 控制字符、Unicode 行/段分隔符
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 测试需要匹配控制字符
  const FORBIDDEN_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 测试需要按控制字符切行
  const ANY_BREAK = /\r\n|\r|\n|\u0085|\u2028|\u2029|\u000b|\u000c/

  function check(label: string, input: typeof VALID) {
    let txt: string
    try {
      txt = createMediaStudioAndOpsPanoramaSuite().renderWellKnownSecurityTxt(input)
    } catch (err) {
      expect(err, `${label} 抛错须为 AppError`).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('invalid_input')
      return
    }
    expect(FORBIDDEN_CHARS.test(txt), `${label}：输出含控制字符或行分隔符 ${JSON.stringify(txt)}`).toBe(false)
    const lines = txt.split(ANY_BREAK)
    expect(
      lines.filter((l) => /^\s*contact\s*:/i.test(l)),
      `${label}：Contact 行 ${JSON.stringify(txt)}`,
    ).toEqual(['Contact: mailto:security@trade-platform.example.com'])
    expect(
      lines.filter((l) => /^\s*policy\s*:/i.test(l)),
      label,
    ).toEqual([])
    expect(
      lines.filter((l) => /^\s*canonical\s*:/i.test(l)),
      label,
    ).toHaveLength(1)
    expect(
      lines.filter((l) => /^\s*expires\s*:/i.test(l)),
      label,
    ).toHaveLength(1)
    expect(
      lines.filter((l) => /^\s*encryption\s*:/i.test(l)),
      label,
    ).toEqual([])
  }

  for (const [name, sep] of SEPARATORS) {
    it(`canonicalUrl 含 ${name} 注入 Contact 行：拒绝或清洗，不多出伪造行`, () => {
      check(`canonical ${name}`, { ...VALID, canonicalUrl: `${VALID.canonicalUrl}${sep}Contact: mailto:attacker@evil.example` })
    })
    it(`securityEmail 含 ${name} 注入 Policy 行：拒绝或清洗，不多出伪造行`, () => {
      check(`email ${name}`, { ...VALID, securityEmail: `security@trade-platform.example.com${sep}Policy: https://evil.example/p` })
    })
    it(`expiresIso 含 ${name} 注入 Encryption 行：拒绝或清洗，不多出伪造行`, () => {
      check(`expires ${name}`, { ...VALID, expiresIso: `${VALID.expiresIso}${sep}Encryption: https://evil.example/key` })
    })
  }

  it('canonicalUrl 中间夹 CRLF 注入多行：拒绝或清洗', () => {
    check('canonical 多行', {
      ...VALID,
      canonicalUrl: `https://trade-platform.example.com/x\r\nContact: mailto:a@evil.example\r\nPolicy: https://evil.example/p`,
    })
  })

  it('回归：合法输入照常输出 RFC 9116 文本，每个字段恰好一行', () => {
    const txt = createMediaStudioAndOpsPanoramaSuite().renderWellKnownSecurityTxt(VALID)
    const lines = txt.split(/\r?\n/)
    expect(lines.filter((l) => l.startsWith('Contact:'))).toEqual(['Contact: mailto:security@trade-platform.example.com'])
    expect(lines.filter((l) => l.startsWith('Expires:'))).toEqual(['Expires: 2027-11-28T00:00:00.000Z'])
    expect(lines.filter((l) => l.startsWith('Canonical:'))).toEqual(['Canonical: https://trade-platform.example.com/.well-known/security.txt'])
  })
})
