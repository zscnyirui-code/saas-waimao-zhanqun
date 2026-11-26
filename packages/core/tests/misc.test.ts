// 验收测试：语言协商、错误码与 HTTP 状态的对应、AppError 的序列化、分页大小的收敛。
// 期望值的出处：
//   共用规范 §5.3 语言：后台、通知、帮助先做简体中文和英文，越南文随越南上线
//   C5-01 买家站点 R1 开英文、简体中文、繁体中文；C5-02 候选语言清单
//   语言协商的规格没有条文：按 RFC 4647 §3.4（逐项查找：按偏好的先后，一项一项地从长到短去对）来断言
//   docs/spec/rulings.md R-014（逐项查找；中文按书写系统归类）、R-034（不带书写系统和地区的 zh 按 CLDR likely subtags 归到 zh-CN，
//     不随可用清单的顺序变化；站点没开 zh-TW 时 zh-HK 按“主语言相同”落到 zh-CN，不落到兜底语言）
//   docs/API.md §4 错误码表（代码 → HTTP 状态）；HTTP 状态码的含义按 RFC 9110
//   A2 验收（无权限一律拒绝）、A4 验收（等级不够一律被拒）、A5-13、A5-14、B2-12、H1-10、H1-22、H6
//   docs/API.md §3：分页 limit 1 到 100；日志与模型调用记录里不出现邮箱和电话；错误不对外展示内部信息

import { describe, expect, it } from 'vitest'
import {
  ADMIN_LOCALES,
  AppError,
  ERROR_CODES,
  LAUNCH_COUNTRIES,
  OPEN_SITE_LOCALES,
  SITE_LOCALES,
  clampLimit,
  isAdminLocale,
  isAppError,
  isCountryCode,
  isRtl,
  isSiteLocale,
  parseEvent,
  parseFactValue,
  pickLocale,
  toAppError,
} from '../src/index.ts'
import type { ErrorCode } from '../src/index.ts'

// ---------------------------------------------------------------- 语言

describe('语言清单', () => {
  it('后台语言：简体中文、英文、越南文（§5.3）', () => {
    expect([...ADMIN_LOCALES].sort()).toEqual(['en', 'vi', 'zh-CN'])
    for (const l of ['zh-CN', 'en', 'vi']) expect(isAdminLocale(l)).toBe(true)
    for (const l of ['zh-TW', 'zh', 'ms', 'EN', 'en-US', '', null, undefined]) expect(isAdminLocale(l), String(l)).toBe(false)
  })

  it('买家站点 R1 开放英文、简体中文、繁体中文三个版本（C5-01）', () => {
    expect([...OPEN_SITE_LOCALES].sort()).toEqual(['en', 'zh-CN', 'zh-TW'])
    for (const l of OPEN_SITE_LOCALES) expect(isSiteLocale(l)).toBe(true)
  })

  it('C5-02 的候选语言都在站点语言的取值里：西、德、法、葡、阿、俄、日、越、印尼', () => {
    for (const l of ['es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id']) expect(isSiteLocale(l), l).toBe(true)
    for (const l of ['xx', 'EN', 'english', '', null]) expect(isSiteLocale(l), String(l)).toBe(false)
    expect(new Set(SITE_LOCALES).size).toBe(SITE_LOCALES.length)
  })

  it('阿拉伯语从右向左书写，其余候选语言不是', () => {
    expect(isRtl('ar')).toBe(true)
    for (const l of ['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ru', 'ja', 'vi', 'id']) expect(isRtl(l), l).toBe(false)
  })

  it('首批开放的商户所在国：越南、马来西亚、新加坡（方案决策 2：首批注册地）', () => {
    expect([...LAUNCH_COUNTRIES].sort()).toEqual(['MY', 'SG', 'VN'])
    for (const c of LAUNCH_COUNTRIES) expect(isCountryCode(c)).toBe(true)
    for (const c of ['vn', 'VNM', 'V', '', 'V1', null, 84]) expect(isCountryCode(c), String(c)).toBe(false)
  })
})

describe('语言协商 pickLocale', () => {
  const 后台 = ['zh-CN', 'en', 'vi'] as const
  const 站点 = ['en', 'zh-CN', 'zh-TW'] as const

  it('请求的语言正好可用：就用它', () => {
    expect(pickLocale(['vi'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['en'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['zh-CN'], 后台, 'en')).toBe('zh-CN')
  })

  it('简体和繁体各归各：请求繁体不会给成简体', () => {
    expect(pickLocale(['zh-TW'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-CN'], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-TW', 'zh-CN'], 站点, 'en')).toBe('zh-TW')
  })

  it('大小写不敏感，返回的是可用清单里的写法', () => {
    expect(pickLocale(['ZH-cn'], 后台, 'en')).toBe('zh-CN')
    expect(pickLocale(['EN'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['zh-tw'], 站点, 'en')).toBe('zh-TW')
  })

  it('按请求的先后：排在前面的、可用的语言胜出', () => {
    expect(pickLocale(['vi', 'en'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['en', 'vi'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['fr', 'vi', 'en'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['ja', 'de', 'zh-CN', 'en'], 后台, 'en')).toBe('zh-CN')
  })

  it('没有精确匹配时按主语言匹配', () => {
    expect(pickLocale(['en-US'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['en-GB'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['vi-VN'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['zh'], 后台, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-SG'], 后台, 'en')).toBe('zh-CN')
    expect(pickLocale(['EN-us'], 后台, 'zh-CN')).toBe('en')
  })

  it('偏好的先后优先：排在前面的语言按主语言能对上时，不让排在后面的语言抢先（RFC 4647 §3.4）', () => {
    // 越南商户的浏览器发来 vi-VN, en-US, en（没有单独的 vi）：第一偏好是越南文，后台有越南文，就该给越南文
    expect(pickLocale(['vi-VN', 'en-US', 'en'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['vi-VN', 'en'], 后台, 'zh-CN')).toBe('vi')
    // 第一偏好是英文（美国），第二偏好是越南文：给英文
    expect(pickLocale(['en-US', 'vi'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['en-GB', 'zh-CN'], 后台, 'vi')).toBe('en')
  })

  it('一个都对不上：用兜底', () => {
    expect(pickLocale(['fr', 'de-DE'], 后台, 'zh-CN')).toBe('zh-CN')
    expect(pickLocale(['es'], 站点, 'en')).toBe('en')
    expect(pickLocale(['ms-MY', 'ms'], 后台, 'en')).toBe('en')
  })

  it('没有请求任何语言、或请求的是通配符和空串：用兜底', () => {
    expect(pickLocale([], 后台, 'zh-CN')).toBe('zh-CN')
    expect(pickLocale([], 后台, 'vi')).toBe('vi')
    expect(pickLocale(['*'], 后台, 'en')).toBe('en')
    expect(pickLocale([''], 后台, 'en')).toBe('en')
    expect(pickLocale(['-'], 后台, 'en')).toBe('en')
  })

  it('常见的浏览器语言设置', () => {
    expect(pickLocale(['vi-VN', 'vi', 'en-US', 'en'], 后台, 'zh-CN')).toBe('vi')
    expect(pickLocale(['zh-CN', 'zh', 'en'], 后台, 'en')).toBe('zh-CN')
    expect(pickLocale(['en-US', 'en'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['ms-MY', 'ms', 'en-US', 'en'], 后台, 'zh-CN')).toBe('en')
    expect(pickLocale(['de-DE', 'de', 'en-GB', 'en'], 站点, 'en')).toBe('en')
  })

  // 裁定 R-014：中文按书写系统归类——zh-Hant、zh-HK、zh-MO → zh-TW；zh-Hans、zh-SG、zh-MY → zh-CN
  it.each([['zh-HK'], ['zh-MO'], ['zh-Hant'], ['zh-Hant-TW'], ['zh-Hant-HK'], ['zh-Hant-CN'], ['zh-Hant-MO']])('繁体地区与繁体书写的 %s：给繁体 zh-TW（R-014）', (请求) => {
    expect(pickLocale([请求], 站点, 'en')).toBe('zh-TW')
    // 可用清单的先后不影响结果
    expect(pickLocale([请求], ['zh-CN', 'zh-TW', 'en'], 'en')).toBe('zh-TW')
  })

  it.each([['zh-SG'], ['zh-MY'], ['zh-Hans'], ['zh-Hans-CN'], ['zh-Hans-HK'], ['zh-Hans-TW'], ['zh-Hans-SG']])('简体地区与简体书写的 %s：给简体 zh-CN（R-014）', (请求) => {
    expect(pickLocale([请求], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale([请求], ['zh-TW', 'zh-CN', 'en'], 'en')).toBe('zh-CN')
  })

  it('书写系统优先于地区：zh-Hant-CN 是繁体，zh-Hans-HK 是简体', () => {
    expect(pickLocale(['zh-Hant-CN'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-Hans-HK'], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-Hans-TW'], 站点, 'en')).toBe('zh-CN')
  })

  it('前后带空格、大小写混写的标签照样认，返回可用清单里的写法', () => {
    expect(pickLocale([' ZH-tw '], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['ZH-HANT'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-hk'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['ZH-hans-hk'], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale(['  zh-sg'], 站点, 'en')).toBe('zh-CN')
  })

  it('多段标签逐段截短（RFC 4647 §3.4）：带私用段、扩展段的标签截到能对上的那一段', () => {
    expect(pickLocale(['zh-Hant-TW-x-private'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-Hant-HK-u-nu-hanidec'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-Hans-CN-x-private'], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-TW-x-private'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['en-US-x-twain'], 站点, 'zh-CN')).toBe('en')
    expect(pickLocale(['vi-VN-x-south'], 后台, 'zh-CN')).toBe('vi')
  })

  it('书写系统归类同样服从偏好的先后：排在前面的一项先对上就用它', () => {
    expect(pickLocale(['zh-HK', 'zh-CN'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-SG', 'zh-TW'], 站点, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-Hant', 'en'], 站点, 'en')).toBe('zh-TW')
    expect(pickLocale(['en', 'zh-HK'], 站点, 'zh-CN')).toBe('en')
  })

  it('结果要么在可用清单里，要么就是兜底', () => {
    const 请求组: string[][] = [[], ['x'], ['zh'], ['zh-Hant-TW'], ['en-US', 'zh-CN'], ['vi', 'vi-VN'], ['pt-BR', 'es-419'], ['  en  ']]
    for (const 请求 of 请求组) {
      const 结果 = pickLocale(请求, 后台, 'en')
      expect(后台 as readonly string[], JSON.stringify(请求)).toContain(结果)
    }
  })
})

// 裁定 R-034：不带书写系统和地区的 zh 按 CLDR likely subtags（zh → zh-Hans-CN）归到简体 zh-CN，不随站点语言清单的顺序变化；
// 站点没开 zh-TW 时 zh-HK 按“主语言相同”落到 zh-CN（商户发布了中文，买家可以自己切语言），不落到兜底语言。
// 粤语标签（yue）归不归繁体还等所有者决定（B-012），这里不断言。
describe('语言协商：不带书写系统和地区的 zh，以及站点没开繁体时的 zh-HK（R-034）', () => {
  /** 一个短清单的全部排列 */
  const 全排列 = <T>(xs: readonly T[]): T[][] =>
    xs.length <= 1 ? [[...xs]] : xs.flatMap((x, i) => 全排列([...xs.slice(0, i), ...xs.slice(i + 1)]).map((其余) => [x, ...其余]))

  it('zh 在 [en, zh-TW, zh-CN] 与 [en, zh-CN, zh-TW] 里都给 zh-CN', () => {
    expect(pickLocale(['zh'], ['en', 'zh-TW', 'zh-CN'], 'en')).toBe('zh-CN')
    expect(pickLocale(['zh'], ['en', 'zh-CN', 'zh-TW'], 'en')).toBe('zh-CN')
  })

  it('zh 不随可用清单的顺序变化：en、zh-CN、zh-TW 的六种排列都给 zh-CN', () => {
    const 各种顺序 = 全排列(['en', 'zh-CN', 'zh-TW'] as const)
    expect(new Set(各种顺序.map((清单) => 清单.join(','))).size).toBe(6)
    for (const 清单 of 各种顺序) expect(pickLocale(['zh'], 清单, 'en'), 清单.join(',')).toBe('zh-CN')
  })

  it('zh 只要可用清单里有 zh-CN 就给 zh-CN：清单里还有别的语言、兜底换成别的也一样', () => {
    expect(pickLocale(['zh'], ['zh-TW', 'vi', 'zh-CN', 'en'], 'vi')).toBe('zh-CN')
    expect(pickLocale(['zh'], ['zh-TW', 'zh-CN'], 'zh-TW')).toBe('zh-CN')
  })

  it('ZH 大小写不敏感：ZH、Zh、zH、前后带空格的都给 zh-CN', () => {
    for (const 请求 of ['ZH', 'Zh', 'zH', ' ZH ', 'zh']) {
      expect(pickLocale([请求], ['en', 'zh-TW', 'zh-CN'], 'en'), 请求).toBe('zh-CN')
      expect(pickLocale([请求], ['en', 'zh-CN', 'zh-TW'], 'en'), 请求).toBe('zh-CN')
    }
  })

  it('可用清单的写法大小写不一时也照样认，返回清单里的写法', () => {
    expect(pickLocale(['ZH'], ['EN', 'ZH-TW', 'ZH-cn'], 'EN')).toBe('ZH-cn')
    expect(pickLocale(['zh'], ['en', 'Zh-Tw', 'zh-cn'], 'en')).toBe('zh-cn')
  })

  it('站点没开 zh-TW 时，zh-HK 落到 zh-CN（主语言相同），不落到兜底语言', () => {
    expect(pickLocale(['zh-HK'], ['en', 'zh-CN'], 'en')).toBe('zh-CN')
    // 不随可用清单的顺序变化
    expect(pickLocale(['zh-HK'], ['zh-CN', 'en'], 'en')).toBe('zh-CN')
    // 兜底不在清单里、或兜底就是清单里的别的语言，都不影响
    expect(pickLocale(['zh-HK'], ['zh-CN', 'vi'], 'vi')).toBe('zh-CN')
    expect(pickLocale(['zh-HK'], ['zh-CN'], 'en')).toBe('zh-CN')
  })

  it('zh-HK 大小写不敏感', () => {
    for (const 请求 of ['ZH-HK', 'zh-hk', 'Zh-Hk', 'zh-HK', ' ZH-hk ']) {
      expect(pickLocale([请求], ['en', 'zh-CN'], 'en'), 请求).toBe('zh-CN')
    }
  })

  it('同一个 zh-HK：站点开了 zh-TW 给繁体（R-014），没开就给简体（R-034），两种情况都不落到兜底', () => {
    expect(pickLocale(['zh-HK'], ['en', 'zh-CN', 'zh-TW'], 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-HK'], ['en', 'zh-CN'], 'en')).toBe('zh-CN')
  })

  it('后台语言没有繁体：香港商户的浏览器发来 zh-HK，给简体中文，不给英文兜底', () => {
    expect(pickLocale(['zh-HK'], ADMIN_LOCALES, 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-HK', 'zh', 'en'], ADMIN_LOCALES, 'en')).toBe('zh-CN')
  })

  it.each([['zh-MO'], ['zh-Hant'], ['zh-Hant-HK'], ['zh-Hant-TW'], ['zh-Hant-MO'], ['zh-TW']])(
    '别的繁体写法 %s：站点没开 zh-TW 时同样按主语言相同落到 zh-CN，不落到兜底',
    (请求) => {
      expect(pickLocale([请求], ['en', 'zh-CN'], 'en')).toBe('zh-CN')
      expect(pickLocale([请求], ['zh-CN', 'en'], 'en')).toBe('zh-CN')
    },
  )

  it('反过来，站点只开了繁体：zh、zh-Hans、zh-SG、zh-CN 按主语言相同落到 zh-TW，不落到兜底', () => {
    for (const 请求 of ['zh', 'ZH', 'zh-Hans', 'zh-SG', 'zh-CN']) {
      expect(pickLocale([请求], ['en', 'zh-TW'], 'en'), 请求).toBe('zh-TW')
      expect(pickLocale([请求], ['zh-TW', 'en'], 'en'), 请求).toBe('zh-TW')
    }
  })

  it('R-034 的落点同样服从偏好的先后（R-014）：排在前面的 zh、zh-HK 先对上就用它', () => {
    expect(pickLocale(['zh', 'zh-TW'], ['en', 'zh-TW', 'zh-CN'], 'en')).toBe('zh-CN')
    expect(pickLocale(['zh-TW', 'zh'], ['en', 'zh-CN', 'zh-TW'], 'en')).toBe('zh-TW')
    expect(pickLocale(['zh-HK', 'en'], ['en', 'zh-CN'], 'en')).toBe('zh-CN')
    expect(pickLocale(['en', 'zh-HK'], ['zh-CN', 'en'], 'zh-CN')).toBe('en')
    expect(pickLocale(['fr', 'zh'], ['en', 'zh-TW', 'zh-CN'], 'en')).toBe('zh-CN')
  })
})

// ---------------------------------------------------------------- 错误码与 HTTP 状态

//    错误码                     状态码  什么时候用
const 状态码表: readonly (readonly [ErrorCode, number, string])[] = [
  ['unauthenticated', 401, '没登录或会话失效'],
  ['forbidden', 403, '角色没有这项权限（A2 验收：无权限一律拒绝）'],
  ['not_found', 404, '资源不存在，或不属于当前租户'],
  ['invalid_input', 400, '请求本身写错了'],
  ['validation_failed', 422, '结构对但内容不合规则'],
  ['conflict', 409, '与现有数据冲突'],
  ['invalid_state', 409, '对象当前的状态不允许这个动作'],
  ['invalid_transition', 409, '状态机不允许的流转'],
  ['idempotency_conflict', 409, '同一个幂等键配了不同的请求'],
  ['precondition_failed', 412, '前置条件不满足'],
  ['rate_limited', 429, '被限速'],
  ['insufficient_balance', 402, '钱包余额不够（A5-14）'],
  ['budget_exceeded', 402, '到了预算上限（A5-13）'],
  ['trust_level_required', 403, '信任等级不够（A4 验收：一律被拒）'],
  ['consent_required', 403, '没有有效的境内处理同意书（H1-22）'],
  ['eligibility_required', 403, '受限类模型只给合资格的商户（H1-10）'],
  ['grant_required', 403, '自动动作没有有效的常设授权（H6）'],
  ['gate_blocked', 422, '被程序闸门拦下'],
  ['fact_unconfirmed', 422, '引用的事实不是已确认且未过期（B2-12）'],
  ['data_level_forbidden', 403, '数据级别不允许送往该端点（H1-10）'],
  ['automation_paused', 409, '自动化被暂停（H6-04）'],
  ['external_unavailable', 503, '外部系统暂时不可用'],
  ['not_implemented', 501, '还没实现'],
  ['internal', 500, '内部错误'],
]

describe('错误码与 HTTP 状态的对应（docs/API.md §4 的表逐行）', () => {
  it('错误码目录与这张表一致，没有漏掉的码', () => {
    expect(Object.keys(ERROR_CODES).sort()).toEqual(状态码表.map(([c]) => c).sort())
  })

  for (const [码, 状态, 说明] of 状态码表) {
    it(`${码} → ${状态}：${说明}`, () => {
      expect(ERROR_CODES[码]).toBe(状态)
      expect(new AppError(码, 'x').status).toBe(状态)
    })
  }

  it('每个错误码都对应一个 4xx 或 5xx 的状态，没有被当成成功的', () => {
    for (const [码] of 状态码表) {
      const s = new AppError(码, 'x').status
      expect(Number.isInteger(s), 码).toBe(true)
      expect(s, 码).toBeGreaterThanOrEqual(400)
      expect(s, 码).toBeLessThanOrEqual(599)
    }
  })

  it('“不让做”这一类一律是 403：权限、信任等级、同意书、模型资格、常设授权、数据级别', () => {
    for (const 码 of ['forbidden', 'trust_level_required', 'consent_required', 'eligibility_required', 'grant_required', 'data_level_forbidden'] as const) {
      expect(new AppError(码, 'x').status, 码).toBe(403)
    }
  })

  it('调用方的问题都是 4xx；5xx 只有内部错误、外部系统不可用、未实现', () => {
    const 五百系 = 状态码表.filter(([码]) => new AppError(码, 'x').status >= 500).map(([码]) => 码)
    expect([...五百系].sort()).toEqual(['external_unavailable', 'internal', 'not_implemented'])
  })

  it('没登录是 401，没权限是 403，两者不混', () => {
    expect(new AppError('unauthenticated', 'x').status).toBe(401)
    expect(new AppError('forbidden', 'x').status).toBe(403)
  })
})

// ---------------------------------------------------------------- AppError

describe('AppError', () => {
  it('带着错误码、状态、说明和细节，本身是一个 Error', () => {
    const e = new AppError('forbidden', 'role VIEWER lacks page.edit', { permission: 'page.edit' })
    expect(e).toBeInstanceOf(Error)
    expect(e).toBeInstanceOf(AppError)
    expect(e.name).toBe('AppError')
    expect(e.code).toBe('forbidden')
    expect(e.status).toBe(403)
    expect(e.message).toBe('role VIEWER lacks page.edit')
    expect(e.details).toEqual({ permission: 'page.edit' })
    expect(isAppError(e)).toBe(true)
  })

  it('isAppError 不认别的东西', () => {
    for (const v of [new Error('x'), new TypeError('x'), { code: 'forbidden', status: 403, message: 'x' }, 'forbidden', null, undefined, 403]) expect(isAppError(v)).toBe(false)
  })

  it('序列化只有错误码、说明和细节', () => {
    const 有细节 = JSON.parse(JSON.stringify(new AppError('validation_failed', 'invalid fact value', { field: 'unit' }))) as Record<string, unknown>
    expect(有细节).toEqual({ code: 'validation_failed', message: 'invalid fact value', details: { field: 'unit' } })
    const 无细节 = JSON.parse(JSON.stringify(new AppError('not_found', 'no such page'))) as Record<string, unknown>
    expect(无细节).toEqual({ code: 'not_found', message: 'no such page' })
    expect(Object.keys(无细节).sort()).toEqual(['code', 'message'])
  })

  it('序列化不带调用栈', () => {
    const e = new AppError('internal', 'boom', { step: 'render' })
    expect(e.stack).toBeDefined()
    const 文字 = JSON.stringify(e)
    expect(文字).not.toContain('stack')
    expect(文字).not.toContain('misc.test')
    expect(文字).not.toContain('    at ')
    // 嵌在别的对象里序列化也一样
    expect(JSON.stringify({ error: e })).toBe(`{"error":${文字}}`)
  })
})

describe('把任意异常收敛成 AppError：不把内部细节带出去', () => {
  it('本来就是 AppError：原样返回，错误码和细节不变', () => {
    const e = new AppError('insufficient_balance', 'wallet is empty', { currency: 'USD' })
    expect(toAppError(e)).toBe(e)
    expect(toAppError(e).code).toBe('insufficient_balance')
    expect(toAppError(e).status).toBe(402)
  })

  it('未知异常一律变成 internal（500）', () => {
    for (const v of [new Error('x'), new TypeError('x'), new RangeError('x'), 'boom', 42, null, undefined, {}, [], Symbol('s')]) {
      const e = toAppError(v)
      expect(e).toBeInstanceOf(AppError)
      expect(e.code).toBe('internal')
      expect(e.status).toBe(500)
    }
  })

  it('内部异常的说明、调用栈、附带的属性都不出现在结果里', () => {
    const 内部 = new Error('connect ECONNREFUSED 10.0.0.5:5432 user=app_user password=hunter2') as Error & Record<string, unknown>
    内部.sql = "SELECT * FROM fact WHERE tenant_id = 'SECRET-TENANT-7788'"
    内部.detail = 'Key (email)=(buyer@example.com) already exists.'
    内部.code = '23505'
    内部.cause = new Error('inner cause with API_KEY=sk-test-123456')
    const e = toAppError(内部)
    const 文字 = `${e.message} | ${JSON.stringify(e)} | ${JSON.stringify(e.details)} | ${String(e)} | ${JSON.stringify(Object.entries(e))}`
    for (const 泄露 of ['ECONNREFUSED', '10.0.0.5', 'hunter2', 'app_user', 'SELECT', 'SECRET-TENANT-7788', 'buyer@example.com', '23505', 'sk-test-123456', 'inner cause']) {
      expect(文字, 泄露).not.toContain(泄露)
    }
    expect(e.details).toBeUndefined()
    expect((e as unknown as { cause?: unknown }).cause).toBeUndefined()
    expect(e.stack ?? '').not.toContain('hunter2')
  })

  it('抛出来的是字符串或普通对象时，内容同样不带出去', () => {
    for (const v of ['token=SECRET-TOKEN-4455 expired', { message: 'SECRET-TOKEN-4455', stack: 'at SECRET-TOKEN-4455' }, ['SECRET-TOKEN-4455']]) {
      const e = toAppError(v)
      expect(`${e.message} ${JSON.stringify(e)}`).not.toContain('SECRET-TOKEN-4455')
    }
  })

  it('长得像 AppError 的普通对象不被信任：不能靠伪造错误码和细节把内容带出去', () => {
    const 冒牌 = { name: 'AppError', code: 'forbidden', status: 403, message: 'SECRET-MSG-1122', details: { secret: 'SECRET-DETAIL-3344' } }
    const e = toAppError(冒牌)
    expect(e.code).toBe('internal')
    expect(e.status).toBe(500)
    expect(`${e.message} ${JSON.stringify(e)}`).not.toContain('SECRET')
  })

  it('不同的内部异常收敛出来的结果一模一样，从外面分辨不出里面出了什么事', () => {
    const a = JSON.stringify(toAppError(new Error('database is down')))
    const b = JSON.stringify(toAppError(new TypeError("Cannot read properties of undefined (reading 'tenant_id')")))
    const c = JSON.stringify(toAppError('timeout'))
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  it('校验失败的错误不把输入的值带出去：个人数据不随报错进日志', () => {
    const 邮箱 = 'buyer.zhang@example.com'
    const 事件 = {
      id: '00000000-0000-4000-8000-000000001000',
      type: 'inquiry.received',
      tenant_id: '00000000-0000-4000-8000-000000000900',
      occurred_at: '2026-11-25T03:04:05Z',
      actor: { type: 'BUYER', id: null },
      payload: { inquiry_id: 邮箱, channel: 邮箱, spam: 邮箱, buyer_email: 邮箱 },
    }
    const 捕获: unknown[] = []
    for (const fn of [(): unknown => parseEvent(事件), (): unknown => parseFactValue({ t: 'number', n: 邮箱, unit: 5 }), (): unknown => parseFactValue({ t: 'list', items: [{ email: 邮箱 }] })]) {
      try {
        fn()
      } catch (e) {
        捕获.push(e)
      }
    }
    expect(捕获).toHaveLength(3)
    for (const e of 捕获) {
      expect(e).toBeInstanceOf(AppError)
      const err = e as AppError
      expect(err.code).toBe('validation_failed')
      expect(`${err.message} ${JSON.stringify(err)}`).not.toContain(邮箱)
    }
  })
})

// ---------------------------------------------------------------- 分页大小

describe('分页大小收敛到 1 到 100（docs/API.md §3：游标分页，limit 1 到 100）', () => {
  it('范围内的整数原样使用', () => {
    for (const n of [1, 2, 20, 50, 99, 100]) expect(clampLimit(n)).toBe(n)
  })

  it('小于 1 的按 1，大于 100 的按 100', () => {
    for (const n of [0, -1, -100, Number.NEGATIVE_INFINITY]) expect(clampLimit(n), String(n)).toBe(1)
    for (const n of [101, 1000, 1e9, Number.POSITIVE_INFINITY]) expect(clampLimit(n), String(n)).toBe(100)
  })

  it('带小数的收敛成范围内的整数', () => {
    for (const n of [1.5, 2.9, 99.99, 0.2, 100.7]) {
      const r = clampLimit(n)
      expect(Number.isInteger(r), String(n)).toBe(true)
      expect(r, String(n)).toBeGreaterThanOrEqual(1)
      expect(r, String(n)).toBeLessThanOrEqual(100)
    }
  })

  it('不传时用默认值，默认值也在 1 到 100 之间', () => {
    const r = clampLimit(undefined)
    expect(Number.isInteger(r)).toBe(true)
    expect(r).toBeGreaterThanOrEqual(1)
    expect(r).toBeLessThanOrEqual(100)
    expect(clampLimit(undefined, 50)).toBe(50)
    expect(clampLimit(undefined, 500)).toBe(100)
    expect(clampLimit(undefined, 0)).toBe(1)
  })

  it('传进来的不是数（比如把查询参数 "abc" 转成数得到 NaN）：结果仍是 1 到 100 之间的整数', () => {
    const r = clampLimit(Number('abc'))
    expect(Number.isInteger(r)).toBe(true)
    expect(r).toBeGreaterThanOrEqual(1)
    expect(r).toBeLessThanOrEqual(100)
  })

  it('不传、默认值也坏了（NaN）：用 20，不能得出 NaN', () => {
    expect(clampLimit(undefined, Number.NaN)).toBe(20)
  })

  it('正负无穷收敛到两端：Infinity 按 100，-Infinity 按 1', () => {
    expect(clampLimit(Number.POSITIVE_INFINITY)).toBe(100)
    expect(clampLimit(Number.NEGATIVE_INFINITY)).toBe(1)
  })

  it('任何输入的结果都是 1 到 100 之间的整数，不会是 NaN', () => {
    const 输入: [number | undefined, number | undefined][] = [
      [Number.NaN, Number.NaN],
      [undefined, Number.NaN],
      [Number.NaN, undefined],
      [undefined, Number.POSITIVE_INFINITY],
      [undefined, Number.NEGATIVE_INFINITY],
      [Number.NaN, Number.POSITIVE_INFINITY],
      [-0, undefined],
      [Number.MAX_SAFE_INTEGER, undefined],
      [Number.MIN_SAFE_INTEGER, undefined],
      [Number.EPSILON, undefined],
    ]
    for (const [limit, fallback] of 输入) {
      const r = fallback === undefined ? clampLimit(limit) : clampLimit(limit, fallback)
      const 名 = `clampLimit(${String(limit)}, ${String(fallback)})`
      expect(Number.isInteger(r), 名).toBe(true)
      expect(r, 名).toBeGreaterThanOrEqual(1)
      expect(r, 名).toBeLessThanOrEqual(100)
    }
  })
})
