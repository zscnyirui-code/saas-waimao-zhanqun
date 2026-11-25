// 验收测试：领域事件目录、事件信封与载荷的校验。
// 期望值的出处：
//   A6-03 事件目录：新询盘、询盘超时未处理、收款到账、收款失败、帖子发布失败、本周待发预告、企业验证结果、
//         余额不足、预算用尽、自动充值失败、域名或证书异常、网站已发布、证书将到期、安全提醒
//   A6-05 询盘升级（5 分钟未读、30 分钟未处理）    A5-06 人工入账后商户收到通知    A5-14 余额为零
//   E4-04 争议收到回调即告警    A2-08 支持人员代入须商户同意    B2-10 证书到期前 30 天和 7 天提醒
//   §5.1 企业验证的三种结果；§4 金额一律用整数的最小货币单位加币种
//   docs/API.md §3：时间用 ISO 8601、带时区；金额是整数加币种。docs/DATABASE.md §3 第 7 条：币种是三位大写字母
//   A5-06 最低充值额 10 美元或等值：充值入账的金额一定是正数
// 载荷里有哪些字段是实现定的（冻结的共享结构），这里借用字段名来构造例子；该不该通过由规格决定。

import { describe, expect, it } from 'vitest'
import { ACTOR_TYPES, AppError, EVENTS, EVENT_TYPES, NOTIFIABLE_EVENTS, SYSTEM_ACTOR, isEventType, makeEvent, parseEvent } from '../src/index.ts'
import type { EventType } from '../src/index.ts'

function 抛出的错误(fn: () => unknown): AppError {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e
    throw new Error(`抛出的不是 AppError：${String(e)}`)
  }
  throw new Error('应当抛出错误，但没有抛')
}

const 编号 = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const 租户 = 编号(900)
const 时刻 = '2026-11-25T03:04:05Z'

type 载荷 = Record<string, unknown>
const 信封 = (type: string, payload: unknown, 改: 载荷 = {}): 载荷 => ({
  id: 编号(1000),
  type,
  tenant_id: 租户,
  occurred_at: 时刻,
  actor: { type: 'SYSTEM', id: null },
  payload,
  ...改,
})

const 被拒 = (输入: unknown, 说明?: string): void => {
  let e: AppError
  try {
    e = 抛出的错误(() => parseEvent(输入))
  } catch (原因) {
    // 没抛错、或抛的不是应用错误：把是哪一个输入带进报错里
    throw new Error(`${说明 === undefined ? '' : `${说明}：`}${原因 instanceof Error ? 原因.message : String(原因)}`)
  }
  expect(e.code, 说明).toBe('validation_failed')
  expect(e.status, 说明).toBe(422)
}

// ---------------------------------------------------------------- A6-03 事件目录

//    A6-03 列出的通知      对应的事件                 一份合法的载荷
const 通知目录: readonly (readonly [string, EventType, 载荷])[] = [
  ['新询盘', 'inquiry.received', { inquiry_id: 编号(1), channel: 'web_form', spam: false }],
  ['询盘超时未处理', 'inquiry.unattended', { inquiry_id: 编号(1), minutes: 30 }],
  ['收款到账', 'payment.succeeded', { payment_request_id: 编号(2) }],
  ['收款失败', 'payment.failed', { payment_request_id: 编号(2), reason: 'card_declined' }],
  ['帖子发布失败', 'post.failed', { post_id: 编号(3), platform: 'facebook', reason: 'token_expired' }],
  ['本周待发预告', 'content_plan.upcoming', { plan_id: 编号(4), posts: 5 }],
  ['企业验证结果', 'kyb.decided', { case_id: 编号(5), result: 'APPROVED' }],
  ['余额不足', 'wallet.low_balance', { available_micros: 1_500_000, currency: 'USD' }],
  ['预算用尽', 'budget.reached', { scope: 'social', period: '2026-11' }],
  ['自动充值失败', 'wallet.auto_topup_failed', { reason: 'card_declined' }],
  ['域名或证书异常', 'domain.status_changed', { domain_id: 编号(6), from: 'ACTIVE', to: 'FAILED' }],
  ['网站已发布', 'site.published', { release_id: 编号(7), previous_release_id: 编号(8) }],
  ['证书将到期', 'certificate.expiring', { certificate_id: 编号(9), days_left: 30 }],
  ['安全提醒', 'security.alert', { kind: 'new_device_login', user_id: 编号(10) }],
]

describe('A6-03 事件目录：列出的每一类通知，都有对应的、标了进通知中心的事件', () => {
  it('规格列了十四类，各自对应不同的事件', () => {
    expect(通知目录).toHaveLength(14)
    expect(new Set(通知目录.map(([, t]) => t)).size).toBe(14)
  })

  for (const [通知, 事件, 样例] of 通知目录) {
    it(`${通知} → ${事件}`, () => {
      expect(isEventType(事件)).toBe(true)
      expect(EVENT_TYPES).toContain(事件)
      expect(EVENTS[事件].notify).toBe(true)
      expect(NOTIFIABLE_EVENTS).toContain(事件)
      // 目录里的定义可用：一份合法的载荷能通过校验，原样带出
      const e = parseEvent(信封(事件, 样例))
      expect(e.type).toBe(事件)
      expect(e.payload).toEqual(样例)
    })
  }

  it('这十四类事件的载荷都不许夹带目录之外的字段：通知事件里不带买家邮箱、电话和正文', () => {
    for (const [通知, 事件, 样例] of 通知目录) {
      被拒(信封(事件, { ...样例, buyer_email: 'buyer@example.com' }), `${通知}：夹带邮箱`)
      被拒(信封(事件, { ...样例, buyer_phone: '+84 90 000 0000' }), `${通知}：夹带电话`)
      被拒(信封(事件, { ...样例, message: 'We need 500 pcs LED panel lights.' }), `${通知}：夹带正文`)
    }
  })

  it('进通知中心的事件清单与各事件的标记一致，都是目录里的事件', () => {
    for (const t of NOTIFIABLE_EVENTS) expect(isEventType(t), t).toBe(true)
    expect([...NOTIFIABLE_EVENTS].sort()).toEqual(EVENT_TYPES.filter((t) => EVENTS[t].notify).sort())
    expect(new Set(NOTIFIABLE_EVENTS).size).toBe(NOTIFIABLE_EVENTS.length)
  })

  it('功能点里另外要求通知商户的事也进通知中心：余额为零、充值入账、买家发起争议、支持人员申请查看后台', () => {
    const 另外要求: [EventType, string][] = [
      ['wallet.empty', 'A5-14、F3-12：余额用尽即暂停并通知'],
      ['wallet.topped_up', 'A5-06：入账后商户收到通知'],
      ['payment.disputed', 'E4-04：收到回调即告警'],
      ['support_access.requested', 'A2-08：须有商户在后台点同意'],
    ]
    for (const [事件, 出处] of 另外要求) expect(EVENTS[事件].notify, `${事件}（${出处}）`).toBe(true)
  })
})

// ---------------------------------------------------------------- 事件类型

describe('事件类型', () => {
  it('目录里的类型都认', () => {
    for (const [, 事件] of 通知目录) expect(isEventType(事件)).toBe(true)
    for (const t of EVENT_TYPES) expect(isEventType(t)).toBe(true)
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length)
  })

  it('不在目录里的一律不认，包括对象原型上的名字', () => {
    for (const v of ['inquiry.deleted', 'INQUIRY.RECEIVED', 'inquiry.received ', 'inquiry', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty', null, undefined, 1, {}, ['inquiry.received']]) {
      expect(isEventType(v), JSON.stringify(v)).toBe(false)
    }
  })

  it('未知事件类型被拒：validation_failed', () => {
    for (const type of ['inquiry.deleted', 'INQUIRY.RECEIVED', 'inquiry', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      被拒(信封(type, {}), JSON.stringify(type))
      被拒(信封(type, { inquiry_id: 编号(1), channel: 'web_form', spam: false }), JSON.stringify(type))
    }
  })
})

// ---------------------------------------------------------------- 信封

describe('事件信封的校验', () => {
  const 新询盘 = { inquiry_id: 编号(1), channel: 'web_form', spam: false }

  it('合法的事件通过，字段原样带出', () => {
    const 输入 = 信封('inquiry.received', 新询盘, { actor: { type: 'BUYER', id: null } })
    expect(parseEvent(输入)).toEqual(输入)
  })

  it('makeEvent 构造出来的事件与输入一致', () => {
    const e = makeEvent({
      id: 编号(1000),
      type: 'payment.succeeded',
      tenant_id: 租户,
      occurred_at: 时刻,
      actor: { type: 'PROVIDER', id: 'airwallex' },
      payload: { payment_request_id: 编号(2) },
    })
    expect(e).toEqual({
      id: 编号(1000),
      type: 'payment.succeeded',
      tenant_id: 租户,
      occurred_at: 时刻,
      actor: { type: 'PROVIDER', id: 'airwallex' },
      payload: { payment_request_id: 编号(2) },
    })
  })

  it('makeEvent 同样校验载荷：不合目录就抛 validation_failed', () => {
    const e = 抛出的错误(() =>
      makeEvent({
        id: 编号(1000),
        type: 'payment.succeeded',
        tenant_id: 租户,
        occurred_at: 时刻,
        actor: SYSTEM_ACTOR,
        payload: { payment_request_id: 'pr-2' },
      }),
    )
    expect(e.code).toBe('validation_failed')
  })

  it('平台级事件没有租户：tenant_id 可以为空', () => {
    expect(parseEvent(信封('inquiry.received', 新询盘, { tenant_id: null })).tenant_id).toBeNull()
  })

  it('时间带时区：UTC、带偏移、带毫秒都可以', () => {
    for (const t of ['2026-11-25T03:04:05Z', '2026-11-25T10:04:05+07:00', '2026-11-25T03:04:05.123Z', '2026-11-24T19:04:05-08:00']) {
      expect(parseEvent(信封('inquiry.received', 新询盘, { occurred_at: t })).occurred_at, t).toBe(t)
    }
  })

  it('六类发起者都认：成员、平台员工、AI、系统、买家、外部系统', () => {
    expect([...ACTOR_TYPES].sort()).toEqual(['AI', 'BUYER', 'PROVIDER', 'STAFF', 'SYSTEM', 'USER'])
    const 发起者: 载荷[] = [
      { type: 'USER', id: 编号(11) },
      { type: 'STAFF', id: 编号(12) },
      { type: 'AI', id: 'inquiry.summarize' },
      { type: 'SYSTEM', id: null },
      { type: 'BUYER', id: null },
      { type: 'PROVIDER', id: 'paypal' },
    ]
    for (const actor of 发起者) expect(parseEvent(信封('inquiry.received', 新询盘, { actor })).actor).toEqual(actor)
    expect(SYSTEM_ACTOR).toEqual({ type: 'SYSTEM', id: null })
  })

  for (const 字段 of ['id', 'type', 'tenant_id', 'occurred_at', 'actor', 'payload']) {
    it(`缺字段被拒：${字段}`, () => {
      const 输入 = 信封('inquiry.received', 新询盘)
      delete 输入[字段]
      被拒(输入)
    })
  }

  it('多字段被拒：信封里多出目录之外的字段', () => {
    被拒(信封('inquiry.received', 新询盘, { trace_id: 'abc' }))
    被拒(信封('inquiry.received', 新询盘, { buyer_email: 'buyer@example.com' }))
    被拒(信封('inquiry.received', 新询盘, { tenantId: 租户 }))
  })

  const 类型错: [string, 载荷][] = [
    ['事件编号不是 UUID', { id: 'evt-1' }],
    ['事件编号是数字', { id: 1000 }],
    ['事件编号为空', { id: null }],
    ['类型不是字符串', { type: 42 }],
    ['类型为空', { type: null }],
    ['租户编号不是 UUID', { tenant_id: 'tenant-1' }],
    ['租户编号是空字符串', { tenant_id: '' }],
    ['时间只有日期', { occurred_at: '2026-11-25' }],
    ['时间不带时区', { occurred_at: '2026-11-25T03:04:05' }],
    ['时间是自然语言', { occurred_at: 'yesterday' }],
    ['时间是时间戳数字', { occurred_at: 1_795_000_000 }],
    ['时间是不存在的日期', { occurred_at: '2026-02-30T03:04:05Z' }],
    ['发起者是字符串', { actor: 'SYSTEM' }],
    ['发起者为空', { actor: null }],
    ['发起者的类型不认识', { actor: { type: 'ROBOT', id: null } }],
    ['发起者的类型小写', { actor: { type: 'system', id: null } }],
    ['发起者的编号是空字符串', { actor: { type: 'USER', id: '' } }],
    ['发起者的编号是数字', { actor: { type: 'USER', id: 7 } }],
    ['发起者缺编号', { actor: { type: 'SYSTEM' } }],
    ['发起者多了字段', { actor: { type: 'USER', id: 编号(11), email: 'owner@example.com' } }],
  ]
  for (const [名称, 改] of 类型错) {
    it(`类型错被拒：${名称}`, () => {
      被拒(信封('inquiry.received', 新询盘, 改))
    })
  }

  it('根本不是对象的输入被拒', () => {
    for (const v of [null, undefined, 'inquiry.received', 42, true, [], [信封('inquiry.received', 新询盘)]]) 被拒(v, JSON.stringify(v))
  })
})

// ---------------------------------------------------------------- 载荷

describe('事件载荷的校验', () => {
  const 新询盘 = { inquiry_id: 编号(1), channel: 'web_form', spam: false }

  it('合法的载荷通过', () => {
    expect(parseEvent(信封('inquiry.received', 新询盘)).payload).toEqual(新询盘)
  })

  it('缺字段被拒', () => {
    被拒(信封('inquiry.received', { channel: 'web_form', spam: false }))
    被拒(信封('inquiry.received', { inquiry_id: 编号(1), spam: false }))
    被拒(信封('inquiry.received', { inquiry_id: 编号(1), channel: 'web_form' }))
    被拒(信封('inquiry.received', {}))
  })

  it('多字段被拒：事件只带编号和少量枚举，不带个人数据和正文', () => {
    被拒(信封('inquiry.received', { ...新询盘, buyer_email: 'buyer@example.com' }))
    被拒(信封('inquiry.received', { ...新询盘, buyer_phone: '+84 90 000 0000' }))
    被拒(信封('inquiry.received', { ...新询盘, message: 'We need 500 pcs LED panel lights.' }))
    被拒(信封('payment.succeeded', { payment_request_id: 编号(2), card_last4: '4242' }))
  })

  it('类型错被拒', () => {
    被拒(信封('inquiry.received', { ...新询盘, inquiry_id: 'inq-1' }))
    被拒(信封('inquiry.received', { ...新询盘, inquiry_id: 1 }))
    被拒(信封('inquiry.received', { ...新询盘, spam: 'no' }))
    被拒(信封('inquiry.received', { ...新询盘, spam: 0 }))
    被拒(信封('inquiry.received', { ...新询盘, channel: null }))
  })

  it('载荷不是对象被拒', () => {
    for (const p of [null, undefined, 'x', 1, [], [新询盘]]) 被拒(信封('inquiry.received', p), JSON.stringify(p))
  })

  it('拿别的事件的载荷来冒充被拒', () => {
    被拒(信封('payment.succeeded', 新询盘))
    被拒(信封('inquiry.received', { payment_request_id: 编号(2) }))
  })

  it('可选字段可以不带，带了就要类型对', () => {
    expect(parseEvent(信封('payment.failed', { payment_request_id: 编号(2) })).payload).toEqual({ payment_request_id: 编号(2) })
    expect(parseEvent(信封('security.alert', { kind: 'two_factor_changed' })).payload).toEqual({ kind: 'two_factor_changed' })
    被拒(信封('payment.failed', { payment_request_id: 编号(2), reason: 404 }))
    被拒(信封('security.alert', { kind: 'new_device_login', user_id: 'u-1' }))
  })

  it('首次发布没有上一版：previous_release_id 可以为空，但不能不带', () => {
    expect(parseEvent(信封('site.published', { release_id: 编号(7), previous_release_id: null })).payload).toEqual({ release_id: 编号(7), previous_release_id: null })
    被拒(信封('site.published', { release_id: 编号(7) }))
  })

  it('企业验证结果只有三种：通过、需补件、未通过（§5.1）', () => {
    for (const result of ['APPROVED', 'NEEDS_INFO', 'REJECTED']) {
      expect(parseEvent(信封('kyb.decided', { case_id: 编号(5), result })).payload).toEqual({ case_id: 编号(5), result })
    }
    for (const result of ['IN_REVIEW', 'NOT_SUBMITTED', 'approved', 'PASSED', '', null]) 被拒(信封('kyb.decided', { case_id: 编号(5), result }), JSON.stringify(result))
  })

  it('询盘超时的分钟数是正整数（A6-05：5 分钟未读、30 分钟未处理）', () => {
    for (const minutes of [5, 30]) expect(parseEvent(信封('inquiry.unattended', { inquiry_id: 编号(1), minutes })).payload).toEqual({ inquiry_id: 编号(1), minutes })
    for (const minutes of [0, -5, 2.5, '30', null]) 被拒(信封('inquiry.unattended', { inquiry_id: 编号(1), minutes }), JSON.stringify(minutes))
  })

  it('证书将到期的剩余天数是整数（B2-10：提前 30 天和 7 天）', () => {
    for (const days_left of [30, 7]) {
      expect(parseEvent(信封('certificate.expiring', { certificate_id: 编号(9), days_left })).payload).toEqual({ certificate_id: 编号(9), days_left })
    }
    for (const days_left of [7.5, '7', null]) 被拒(信封('certificate.expiring', { certificate_id: 编号(9), days_left }), JSON.stringify(days_left))
  })

  it('金额是整数加币种：余额不足的事件里，余额不能带小数，币种是三位代码', () => {
    expect(parseEvent(信封('wallet.low_balance', { available_micros: 1_500_000, currency: 'VND' })).payload).toEqual({ available_micros: 1_500_000, currency: 'VND' })
    被拒(信封('wallet.low_balance', { available_micros: 1.5, currency: 'USD' }))
    被拒(信封('wallet.low_balance', { available_micros: '1500000', currency: 'USD' }))
    被拒(信封('wallet.low_balance', { available_micros: 1_500_000, currency: 'US' }))
    被拒(信封('wallet.low_balance', { available_micros: 1_500_000, currency: 'USDT' }))
    被拒(信封('wallet.low_balance', { available_micros: 1_500_000 }))
  })

  it('充值入账：金额是最小货币单位的整数，入账方式只有在线和人工两种（决策 103）', () => {
    for (const method of ['ONLINE', 'MANUAL']) {
      const p = { topup_id: 编号(20), currency: 'USD', amount_minor: 1000, method }
      expect(parseEvent(信封('wallet.topped_up', p)).payload).toEqual(p)
    }
    被拒(信封('wallet.topped_up', { topup_id: 编号(20), currency: 'USD', amount_minor: 10.5, method: 'ONLINE' }))
    被拒(信封('wallet.topped_up', { topup_id: 编号(20), currency: 'USD', amount_minor: '1000', method: 'ONLINE' }))
    被拒(信封('wallet.topped_up', { topup_id: 编号(20), currency: 'USD', amount_minor: 1000, method: 'CASH' }))
  })

  it('充值入账的金额一定是正数（A5-06：最低充值额 10 美元或等值）：零和负数被拒', () => {
    for (const amount_minor of [0, -1, -1000]) {
      被拒(信封('wallet.topped_up', { topup_id: 编号(20), currency: 'USD', amount_minor, method: 'ONLINE' }), `amount_minor = ${amount_minor}`)
    }
  })

  it('币种是三位大写字母（与金额模块、数据库约束同一种写法）：小写、数字、符号都被拒', () => {
    const 合法 = { topup_id: 编号(20), currency: 'MYR', amount_minor: 4500, method: 'MANUAL' }
    expect(parseEvent(信封('wallet.topped_up', 合法)).payload).toEqual(合法)
    for (const currency of ['usd', 'Usd', '123', '$$$', 'U D', 'US1']) {
      被拒(信封('wallet.topped_up', { ...合法, currency }), `wallet.topped_up 币种 ${JSON.stringify(currency)}`)
      被拒(信封('payment_request.created', { payment_request_id: 编号(2), currency, amount_minor: 125_000 }), `payment_request.created 币种 ${JSON.stringify(currency)}`)
      被拒(信封('wallet.low_balance', { available_micros: 1_500_000, currency }), `wallet.low_balance 币种 ${JSON.stringify(currency)}`)
    }
  })

  it('发起收款请求：金额是正的整数', () => {
    const p = { payment_request_id: 编号(2), currency: 'USD', amount_minor: 125_000 }
    expect(parseEvent(信封('payment_request.created', p)).payload).toEqual(p)
    for (const amount_minor of [0, -1, 1250.5, '125000']) 被拒(信封('payment_request.created', { ...p, amount_minor }), JSON.stringify(amount_minor))
  })

  it('信任等级变化：只认 T0、T1、T2（A4-01）', () => {
    expect(parseEvent(信封('tenant.trust_level_changed', { from: 'T0', to: 'T1' })).payload).toEqual({ from: 'T0', to: 'T1' })
    被拒(信封('tenant.trust_level_changed', { from: 'T2', to: 'T3' }))
    被拒(信封('tenant.trust_level_changed', { from: 't0', to: 'T1' }))
  })

  it('校验不通过时，错误里带着问题清单，方便排查', () => {
    const e = 抛出的错误(() => parseEvent(信封('inquiry.received', { channel: 'web_form', spam: false })))
    expect(e.code).toBe('validation_failed')
    expect(e.details).toBeDefined()
  })
})
