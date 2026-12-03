// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-01 日志脱敏加固。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01“结构化日志不含个人数据；上报前清洗敏感字段”、I6-05“日志里没有明文密钥”），
// 交叉评审 docs/engineering/reviews/M-I6-cross-review.md 发现 P1、P2。
// 纯函数测试，不连数据库。凭据样例一律运行时拼接，避免被密钥扫描误报。

import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const TENANT_A = '16000000-0000-4000-8000-0000000000a1'
const TENANT_B = '16000000-0000-4000-8000-0000000000b2'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

/** 生成形如 MARK-<tag>-<n> 的唯一标记，方便断言“原值不在输出里” */
const mark = (tag: string) => ['MRK', tag, 'Q7Z9'].join('')

/** 运行时拼接的类 JWT 串（三段 base64url，首段 eyJ 开头） */
function fakeJwt(tag: string): string {
  const head = ['ey', 'J', 'hbGciOiJIUzI1NiJ9'].join('')
  const body = ['ey', 'J', 'zdWIiOiJ', tag, 'MTIzNDU2Nzg5MCJ9'].join('')
  const sig = ['SflKxwRJSMeKKF2QT4', tag, 'fwpMeJf36POk6yJV_adQssw5c'].join('')
  return [head, body, sig].join('.')
}

function serialized(value: unknown): string {
  return JSON.stringify(value)
}

describe('FIX-M-I6 · I6-01 日志脱敏：敏感键名变体', () => {
  const keyVariants = [
    'apiKey',
    'APIKEY',
    'api_key',
    'API-KEY',
    'x_api_key',
    'X-Api-Key',
    'x-api-key',
    'Authorization',
    'AUTHORIZATION',
    'proxy-authorization',
    'set-cookie',
    'Set-Cookie',
    'Cookie',
    'secretKey',
    'secret_key',
    'accessKey',
    'access_key_id',
    'sessionToken',
    'session_token',
    'bearerToken',
    'refresh-token',
    'client_secret',
    'db_password_hash',
    'DB_PASSWORD',
    'stripe_api_key',
    'privateKey',
    'private-key',
    'passphrase',
  ]

  it('每个键名变体（大小写、下划线、连字符、驼峰、带前后缀）的值都被遮蔽，顶层与嵌套一致', () => {
    const sec = svc()
    keyVariants.forEach((key, idx) => {
      const secret = mark(`K${idx}`)
      const out = serialized(
        sec.redactSensitivePayload({
          [key]: secret,
          nested: { deeper: { [key]: secret } },
          list: [{ [key]: secret }],
        }),
      )
      expect(out, `键名 ${key} 的值泄漏到了日志`).not.toContain(secret)
    })
  })

  it('敏感键名下的非字符串值（数字、对象、数组）同样整体遮蔽', () => {
    const sec = svc()
    const inner = mark('OBJ')
    const out = serialized(
      sec.redactSensitivePayload({
        apiKey: { value: inner },
        'Set-Cookie': [inner, `${inner}-2`],
        client_secret: 987_654_321_123,
      }),
    )
    expect(out).not.toContain(inner)
    expect(out).not.toContain('987654321123')
  })
})

describe('FIX-M-I6 · I6-01 日志脱敏：值内凭据（白名单语义：任意键名下出现都要遮蔽）', () => {
  it('Bearer 令牌（大小写不敏感）在普通字段里被遮蔽', () => {
    const sec = svc()
    const tok1 = mark('BR1')
    const tok2 = mark('BR2')
    const out = serialized(
      sec.redactSensitivePayload({
        note: `upstream replied 401, header was Authorization: Bearer ${tok1}`,
        misc: { text: `bearer ${tok2}` },
      }),
    )
    expect(out).not.toContain(tok1)
    expect(out).not.toContain(tok2)
  })

  it('URL 查询参数里的 token=、access_token=、api_key=、signature= 值被遮蔽', () => {
    const sec = svc()
    const t1 = mark('QT1')
    const t2 = mark('QT2')
    const t3 = mark('QT3')
    const t4 = mark('QT4')
    const out = serialized(
      sec.redactSensitivePayload({
        callbackUrl: `https://hooks.partner.example/cb?token=${t1}&page=2`,
        target: `https://api.partner.example/v1?Access_Token=${t2}`,
        message: `retrying https://x.example/a?api_key=${t3}&signature=${t4}`,
      }),
    )
    for (const t of [t1, t2, t3, t4]) {
      expect(out).not.toContain(t)
    }
  })

  it('类 JWT 串与 sk_live_ 前缀密钥在任意字段里被遮蔽', () => {
    const sec = svc()
    const jwt = fakeJwt('AB12')
    const stripeLike = ['sk', 'live', mark('SKL')].join('_')
    const out = serialized(
      sec.redactSensitivePayload({
        details: `session ${jwt} expired`,
        arr: [stripeLike],
        deep: { a: { b: { c: `key=${stripeLike}` } } },
      }),
    )
    expect(out).not.toContain(jwt)
    expect(out).not.toContain(jwt.split('.')[2] ?? 'never')
    expect(out).not.toContain(stripeLike)
  })

  it('以键值对数组形式出现的请求头（[name, value]）里的凭据值被遮蔽', () => {
    const sec = svc()
    const tok = mark('HDR')
    const out = serialized(
      sec.redactSensitivePayload({
        rawHeaders: [
          ['authorization', `Bearer ${tok}`],
          ['content-type', 'application/json'],
        ],
      }),
    )
    expect(out).not.toContain(tok)
  })
})

describe('FIX-M-I6 · I6-01 日志脱敏：个人数据（手机号、编码邮箱）', () => {
  it('中国大陆 11 位手机号与多种国际格式手机号被遮蔽', () => {
    const sec = svc()
    const out = serialized(
      sec.redactSensitivePayload({
        buyerPhone: '13800138000',
        buyerPhone2: '+86 138 0013 8000',
        intl1: '+1 (415) 555-0134',
        intl2: '+44 20 7946 0958',
        intl3: '+49-170-000-1122',
        intl4: '0086 13912345678',
        freeText: '请拨打 15912345678 联系采购',
      }),
    )
    for (const leaked of ['13800138000', '138 0013 8000', '555-0134', '7946 0958', '000-1122', '13912345678', '15912345678']) {
      expect(out, `手机号片段 ${leaked} 未被遮蔽`).not.toContain(leaked)
    }
  })

  it('URL 编码（%40，含大小写混合）与全角＠、大小写混合的邮箱被遮蔽', () => {
    const sec = svc()
    const out = serialized(
      sec.redactSensitivePayload({
        e1: 'encbuyerone%40buyer.example',
        e2: 'EncBuyerTwo%40Buyer-Corp.EXAMPLE',
        e3: 'mixedbuyer3@Buyer.EXAMPLE',
        e4: 'fullwidthbuyer4＠buyer.example',
        e5: 'redirect=https%3A%2F%2Fx.example%2F%3Fu%3Dqueryemail5%2540buyer.example',
      }),
    )
    for (const local of ['encbuyerone', 'EncBuyerTwo', 'mixedbuyer3', 'fullwidthbuyer4', 'queryemail5']) {
      expect(out, `邮箱本地部分 ${local} 未被遮蔽`).not.toContain(local)
    }
  })
})

describe('FIX-M-I6 · I6-01 结构化日志：event 字段与租户隔离', () => {
  it('emitStructuredLog 的 event 字段同样清洗邮箱、手机号与凭据，listTenantLogs 返回的也是清洗后结果', () => {
    const sec = svc()
    const tok = mark('EVT')
    const entry = sec.emitStructuredLog({
      level: 'WARN',
      tenantId: TENANT_A,
      requestId: 'req-fix-i6-001',
      traceId: 'trace-fix-i6-001',
      event: `inquiry from evtbuyer@x.example phone +8613800138000 token=${tok}`,
    })
    expect(entry.event).not.toContain('evtbuyer@x.example')
    expect(entry.event).not.toContain('13800138000')
    expect(entry.event).not.toContain(tok)

    const listed = sec.listTenantLogs(TENANT_A)
    expect(listed).toHaveLength(1)
    expect(serialized(listed)).not.toContain('evtbuyer')
    expect(serialized(listed)).not.toContain(tok)
  })

  it('普通事件名、requestId、traceId 与非敏感上下文原样保留（脱敏不能把结构字段抹掉）', () => {
    const sec = svc()
    const entry = sec.emitStructuredLog({
      level: 'INFO',
      tenantId: TENANT_A,
      requestId: 'req-fix-i6-002',
      traceId: 'trace-fix-i6-002',
      event: 'inquiry.received',
      context: { channel: 'WEB_FORM' },
    })
    expect(entry.event).toBe('inquiry.received')
    expect(entry.requestId).toBe('req-fix-i6-002')
    expect(entry.traceId).toBe('trace-fix-i6-002')
    expect(entry.tenantId).toBe(TENANT_A)
    expect(entry.sanitizedContext.channel).toBe('WEB_FORM')
  })

  it('跨租户：B 租户查不到 A 租户日志，空白或大小写变体的租户编号也查不到', () => {
    const sec = svc()
    sec.emitStructuredLog({
      level: 'ERROR',
      tenantId: TENANT_A,
      requestId: 'req-fix-i6-003',
      traceId: 'trace-fix-i6-003',
      event: 'publish.failed',
    })
    expect(sec.listTenantLogs(TENANT_B)).toHaveLength(0)
    expect(sec.listTenantLogs(` ${TENANT_A}`)).toHaveLength(0)
    expect(sec.listTenantLogs('')).toHaveLength(0)
    expect(sec.listTenantLogs(TENANT_A)).toHaveLength(1)
  })

  it('同一上下文对象被多处引用（非循环）时，每处都被脱敏，不能因去重而原样漏出', () => {
    const sec = svc()
    const tok = mark('SHR')
    const shared = { apiKey: tok, note: 'sharedmail@buyer.example' }
    const out = serialized(sec.redactSensitivePayload({ a: shared, b: shared, c: [shared] }))
    expect(out).not.toContain(tok)
    expect(out).not.toContain('sharedmail@buyer.example')
  })
})
