// 验收测试：金额。
// 期望值的出处：
//   docs/ADR/0006-金额的两种单位与应用层的整数表示.md（最小货币单位与 micros、取整方向、安全整数、万分比、8 位小数的汇率）
//   A5-03 加价（初始 30%，两到五成之间）    A5-05 五种钱包币种    A5-21 汇率    A5-24 聚合费的例子（0.004 → 0.0052 美元）
//   A5 验收：同一笔消耗记在五种币种的钱包里，按当日汇率折回美元后相差不超过一个最小货币单位
// 所有期望的数字都是手算或用 BigInt 另算的，不取自实现里的常量。

import { describe, expect, it } from 'vitest'
import {
  AppError,
  WALLET_CURRENCIES,
  add,
  applyMarkup,
  compare,
  convertMicros,
  currencyExponent,
  formatMoney,
  fromMajor,
  isCurrencyCode,
  isNegative,
  isWalletCurrency,
  isZero,
  microsFromMajor,
  microsToMajorString,
  microsToMoney,
  money,
  mulDiv,
  parseDecimal,
  safeInt,
  subtract,
  sum,
  toMajorString,
  toMicros,
  tokenCostMicros,
  zero,
} from '../src/index.ts'
import type { FxRate, Rounding } from '../src/index.ts'

function 抛出的错误(fn: () => unknown): AppError {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e
    throw new Error(`抛出的不是 AppError：${String(e)}`)
  }
  throw new Error('应当抛出错误，但没有抛')
}

const 最大安全整数 = 9_007_199_254_740_991 // 2^53 − 1
const 一美分的微量 = 10_000 // 1 美分 = 10,000 micros（美元的百万分之一）

// ---------------------------------------------------------------- 币种

describe('钱包币种（A5-05）', () => {
  it('首批开放五种：美元、马来西亚令吉、新加坡元、越南盾、人民币', () => {
    expect([...WALLET_CURRENCIES].sort()).toEqual(['CNY', 'MYR', 'SGD', 'USD', 'VND'])
    for (const c of ['USD', 'MYR', 'SGD', 'VND', 'CNY']) expect(isWalletCurrency(c)).toBe(true)
  })

  it('别的币种不是钱包币种', () => {
    for (const c of ['EUR', 'JPY', 'usd', 'RMB', '', null, undefined, 840]) expect(isWalletCurrency(c)).toBe(false)
  })

  it('币种代码是三位大写字母', () => {
    for (const c of ['USD', 'VND', 'KWD']) expect(isCurrencyCode(c)).toBe(true)
    for (const c of ['usd', 'US', 'USDT', 'U$D', '', ' USD', null, undefined, 123]) expect(isCurrencyCode(c)).toBe(false)
  })

  it('最小货币单位的小数位：美元、令吉、新加坡元、人民币 2 位；越南盾、日元 0 位；科威特第纳尔 3 位', () => {
    const 表: [string, number][] = [
      ['USD', 2],
      ['MYR', 2],
      ['SGD', 2],
      ['CNY', 2],
      ['EUR', 2],
      ['VND', 0],
      ['JPY', 0],
      ['KRW', 0],
      ['KWD', 3],
      ['BHD', 3],
    ]
    for (const [币种, 位数] of 表) expect(currencyExponent(币种), 币种).toBe(位数)
  })

  it('不合法的币种代码被拒', () => {
    for (const 坏 of ['usd', 'US', 'DOLLAR', '']) {
      expect(抛出的错误(() => currencyExponent(坏)).code, 坏).toBe('invalid_input')
      expect(抛出的错误(() => money(1, 坏)).code, 坏).toBe('invalid_input')
      expect(抛出的错误(() => fromMajor('1', 坏)).code, 坏).toBe('invalid_input')
    }
  })
})

// ---------------------------------------------------------------- 十进制字符串与整数互转

describe('十进制字符串 → 最小货币单位的整数', () => {
  const 合法: [string, string, number][] = [
    ['12.34', 'USD', 1234],
    ['12.3', 'USD', 1230],
    ['12', 'USD', 1200],
    ['0.01', 'USD', 1],
    ['0.10', 'USD', 10],
    ['10.00', 'USD', 1000], // 最低充值额 10 美元（A5-06）
    ['88.80', 'MYR', 8880],
    ['13.47', 'SGD', 1347],
    ['72.46', 'CNY', 7246],
    ['1500', 'VND', 1500], // 越南盾没有小数位
    ['250000', 'VND', 250000],
    ['0', 'VND', 0],
    ['1000', 'JPY', 1000],
    ['1.234', 'KWD', 1234],
    ['90071992547409.91', 'USD', 最大安全整数],
  ]
  for (const [文本, 币种, 期望] of 合法) {
    it(`"${文本}" ${币种} → ${期望}`, () => {
      const m = fromMajor(文本, 币种)
      expect(m.amount).toBe(期望)
      expect(m.currency).toBe(币种)
    })
  }

  const 多余小数位: [string, string][] = [
    ['12.345', 'USD'],
    ['0.001', 'USD'],
    ['12.340', 'USD'],
    ['1500.5', 'VND'],
    ['0.5', 'VND'],
    ['1.2345', 'KWD'],
    ['7.001', 'CNY'],
  ]
  for (const [文本, 币种] of 多余小数位) {
    it(`多余的小数位被拒，不悄悄截断也不四舍五入："${文本}" ${币种}`, () => {
      expect(抛出的错误(() => fromMajor(文本, 币种)).code).toBe('invalid_input')
    })
  }

  it('不是十进制数的写法一律被拒', () => {
    for (const 坏 of ['', ' ', 'abc', '12.', '.5', '1,234.56', '1e3', '+5', '--5', '12.3.4', '0x10', 'NaN', 'Infinity', '１２', '12 34', '12,34', '$12.34']) {
      expect(抛出的错误(() => fromMajor(坏, 'USD')).code, JSON.stringify(坏)).toBe('invalid_input')
    }
  })

  it('超出安全整数的金额被拒，不悄悄丢精度', () => {
    expect(抛出的错误(() => fromMajor('90071992547409.92', 'USD')).code).toBe('invalid_input')
    expect(抛出的错误(() => fromMajor('9007199254740992', 'VND')).code).toBe('invalid_input')
    expect(抛出的错误(() => fromMajor('99999999999999999999', 'USD')).code).toBe('invalid_input')
  })
})

describe('最小货币单位的整数 → 十进制字符串', () => {
  const 表: [number, string, string][] = [
    [1234, 'USD', '12.34'],
    [5, 'USD', '0.05'],
    [50, 'USD', '0.50'],
    [100, 'USD', '1.00'],
    [0, 'USD', '0.00'],
    [1500, 'VND', '1500'],
    [0, 'VND', '0'],
    [1234, 'KWD', '1.234'],
    [7, 'KWD', '0.007'],
    [-1234, 'USD', '-12.34'],
    [-5, 'USD', '-0.05'],
    [-1500, 'VND', '-1500'],
    [最大安全整数, 'USD', '90071992547409.91'],
  ]
  for (const [整数, 币种, 期望] of 表) {
    it(`${整数} ${币种} → "${期望}"`, () => {
      expect(toMajorString(money(整数, 币种))).toBe(期望)
    })
  }

  it('来回转换不走样', () => {
    for (const 币种 of ['USD', 'MYR', 'SGD', 'VND', 'CNY', 'KWD', 'JPY']) {
      for (const n of [0, 1, 9, 10, 99, 100, 101, 123456789, -1, -100, -987654321, 最大安全整数, -最大安全整数]) {
        const m = money(n, 币种)
        expect(fromMajor(toMajorString(m), 币种).amount, `${n} ${币种}`).toBe(n)
      }
    }
  })
})

describe('负数与 -0', () => {
  it('负的金额可以解析', () => {
    expect(fromMajor('-12.34', 'USD').amount).toBe(-1234)
    expect(fromMajor('-0.01', 'USD').amount).toBe(-1)
    expect(fromMajor('-1500', 'VND').amount).toBe(-1500)
    expect(isNegative(fromMajor('-0.01', 'USD'))).toBe(true)
  })

  it('“-0”“-0.00”解析成 0，不是 -0', () => {
    for (const 文本 of ['-0', '-0.0', '-0.00']) {
      const m = fromMajor(文本, 'USD')
      expect(Object.is(m.amount, 0), 文本).toBe(true)
      expect(isZero(m)).toBe(true)
      expect(isNegative(m)).toBe(false)
      expect(toMajorString(m)).toBe('0.00')
    }
    expect(Object.is(fromMajor('-0', 'VND').amount, 0)).toBe(true)
  })

  it('直接传入 -0 也归一成 0', () => {
    expect(Object.is(money(-0, 'USD').amount, 0)).toBe(true)
    expect(Object.is(safeInt(-0), 0)).toBe(true)
    expect(Object.is(safeInt('-0'), 0)).toBe(true)
    expect(toMajorString(money(-0, 'USD'))).toBe('0.00')
  })

  it('运算的结果是零时也不出现 -0', () => {
    expect(Object.is(subtract(money(5, 'USD'), money(5, 'USD')).amount, 0)).toBe(true)
    expect(Object.is(add(money(-5, 'USD'), money(5, 'USD')).amount, 0)).toBe(true)
    expect(Object.is(mulDiv(-4, 1, 10), 0)).toBe(true)
    expect(Object.is(mulDiv(0, -3, 7), 0)).toBe(true)
    expect(Object.is(microsToMoney(-1, 'USD', 'down').amount, 0)).toBe(true)
  })
})

// ---------------------------------------------------------------- 整数加币种

describe('金额是“整数 + 币种”', () => {
  it('0.10 + 0.20 正好等于 0.30（不经过浮点）', () => {
    const 和 = add(fromMajor('0.10', 'USD'), fromMajor('0.20', 'USD'))
    expect(和.amount).toBe(30)
    expect(toMajorString(和)).toBe('0.30')
    expect(compare(和, fromMajor('0.30', 'USD'))).toBe(0)
  })

  it('加、减、比较、求和', () => {
    const a = money(1234, 'USD')
    const b = money(766, 'USD')
    expect(add(a, b)).toEqual({ amount: 2000, currency: 'USD' })
    expect(subtract(a, b)).toEqual({ amount: 468, currency: 'USD' })
    expect(subtract(b, a)).toEqual({ amount: -468, currency: 'USD' })
    expect(compare(a, b)).toBe(1)
    expect(compare(b, a)).toBe(-1)
    expect(compare(a, money(1234, 'USD'))).toBe(0)
    expect(sum([a, b, money(-2000, 'USD')], 'USD')).toEqual({ amount: 0, currency: 'USD' })
    expect(sum([], 'VND')).toEqual({ amount: 0, currency: 'VND' })
    expect(zero('MYR')).toEqual({ amount: 0, currency: 'MYR' })
  })

  it('是不是零、是不是负数', () => {
    expect(isZero(zero('USD'))).toBe(true)
    expect(isZero(money(1, 'USD'))).toBe(false)
    expect(isZero(money(-1, 'USD'))).toBe(false)
    expect(isNegative(money(-1, 'VND'))).toBe(true)
    expect(isNegative(zero('VND'))).toBe(false)
    expect(isNegative(money(1, 'VND'))).toBe(false)
  })

  it('不同币种不能相加、相减、比较、求和：不提供币种之间的兑换（A5-05）', () => {
    const 美元 = money(100, 'USD')
    const 越南盾 = money(100, 'VND')
    expect(抛出的错误(() => add(美元, 越南盾)).code).toBe('invalid_input')
    expect(抛出的错误(() => subtract(美元, 越南盾)).code).toBe('invalid_input')
    expect(抛出的错误(() => compare(美元, 越南盾)).code).toBe('invalid_input')
    expect(抛出的错误(() => sum([美元, 越南盾], 'USD')).code).toBe('invalid_input')
    expect(抛出的错误(() => sum([美元], 'VND')).code).toBe('invalid_input')
  })

  it('金额必须是整数：小数、NaN、无穷大都被拒', () => {
    for (const 坏 of [12.34, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(抛出的错误(() => money(坏, 'USD')).code, String(坏)).toBe('invalid_input')
    }
  })
})

// ---------------------------------------------------------------- 安全整数的守卫（ADR-0006 第 4 条）

describe('安全整数的守卫', () => {
  it('绝对值不超过 2^53 − 1 的整数原样通过', () => {
    expect(safeInt(0)).toBe(0)
    expect(safeInt(最大安全整数)).toBe(最大安全整数)
    expect(safeInt(-最大安全整数)).toBe(-最大安全整数)
  })

  it('超出安全整数直接报错', () => {
    for (const 坏 of [最大安全整数 + 1, -(最大安全整数 + 1), 2 ** 60, 1e300]) expect(抛出的错误(() => safeInt(坏)).code, String(坏)).toBe('invalid_input')
  })

  it('不是整数直接报错', () => {
    for (const 坏 of [0.5, -1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(抛出的错误(() => safeInt(坏)).code, String(坏)).toBe('invalid_input')
  })

  it('从数据库取回的 bigint（字符串或 BigInt）：在范围内就转成 number，超出就报错，不悄悄丢精度', () => {
    expect(safeInt('1234567890123')).toBe(1_234_567_890_123)
    expect(safeInt('-42')).toBe(-42)
    expect(safeInt(1_234_567_890_123n)).toBe(1_234_567_890_123)
    expect(safeInt('9007199254740991')).toBe(最大安全整数)
    expect(safeInt(9_007_199_254_740_991n)).toBe(最大安全整数)
    // 9007199254740993 转成 number 会变成 …992：必须报错，而不是返回一个差了 1 的数
    for (const 坏 of ['9007199254740992', '9007199254740993', '-9007199254740993', '123456789012345678901234567890']) {
      expect(抛出的错误(() => safeInt(坏)).code, 坏).toBe('invalid_input')
    }
    expect(抛出的错误(() => safeInt(9_007_199_254_740_993n)).code).toBe('invalid_input')
  })

  it('不是整数的字符串被拒', () => {
    for (const 坏 of ['', 'abc', '12.5', '1e3', '0x10', '12abc', '1 2', '--1']) expect(抛出的错误(() => safeInt(坏)).code, JSON.stringify(坏)).toBe('invalid_input')
  })

  it('加法溢出时报错，不返回一个不精确的数', () => {
    expect(抛出的错误(() => add(money(最大安全整数, 'VND'), money(1, 'VND'))).code).toBe('invalid_input')
    expect(抛出的错误(() => subtract(money(-最大安全整数, 'VND'), money(1, 'VND'))).code).toBe('invalid_input')
    expect(抛出的错误(() => sum([money(最大安全整数, 'USD'), money(最大安全整数, 'USD')], 'USD')).code).toBe('invalid_input')
  })

  it('乘除的结果溢出时报错', () => {
    expect(抛出的错误(() => mulDiv(最大安全整数, 2, 1)).code).toBe('invalid_input')
    expect(抛出的错误(() => toMicros(money(最大安全整数, 'VND'))).code).toBe('invalid_input')
  })

  it('除以零报错', () => {
    expect(抛出的错误(() => mulDiv(100, 1, 0)).code).toBe('invalid_input')
  })

  it('ADR-0006：9×10^15 micros（90 亿个货币单位）在范围内，再往上就报错', () => {
    expect(toMicros(fromMajor('9000000000.00', 'USD'))).toBe(9_000_000_000_000_000)
    expect(toMicros(fromMajor('9007199254.74', 'USD'))).toBe(9_007_199_254_740_000)
    expect(抛出的错误(() => toMicros(fromMajor('9007199254.75', 'USD'))).code).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- 乘除与取整方向

describe('整数乘以分数再取整（全程整数运算）', () => {
  //            n  分子 分母  精确值   half_up half_even up  down
  const 表: [number, number, number, string, number, number, number, number][] = [
    [7, 1, 2, '3.5', 4, 4, 4, 3],
    [5, 1, 2, '2.5', 3, 2, 3, 2],
    [3, 1, 2, '1.5', 2, 2, 2, 1],
    [1, 1, 2, '0.5', 1, 0, 1, 0],
    [1, 1, 3, '0.333…', 0, 0, 1, 0],
    [2, 1, 3, '0.666…', 1, 1, 1, 0],
    [10, 13, 10, '13', 13, 13, 13, 13],
    [1, 13, 10, '1.3', 1, 1, 2, 1],
    [0, 13, 10, '0', 0, 0, 0, 0],
    [999, 1, 1000, '0.999', 1, 1, 1, 0],
    [1001, 1, 1000, '1.001', 1, 1, 2, 1],
  ]
  for (const [n, 分子, 分母, 精确值, 四舍五入, 银行家, 向上, 向下] of 表) {
    it(`${n} × ${分子} ÷ ${分母} = ${精确值} → 四舍五入 ${四舍五入}、银行家 ${银行家}、向上 ${向上}、向下 ${向下}`, () => {
      expect(mulDiv(n, 分子, 分母, 'half_up')).toBe(四舍五入)
      expect(mulDiv(n, 分子, 分母, 'half_even')).toBe(银行家)
      expect(mulDiv(n, 分子, 分母, 'up')).toBe(向上)
      expect(mulDiv(n, 分子, 分母, 'down')).toBe(向下)
    })
  }

  it('不说明取整方式时按四舍五入', () => {
    expect(mulDiv(5, 1, 2)).toBe(3)
    expect(mulDiv(1, 1, 3)).toBe(0)
  })

  it('中间结果超过 2^53 也不丢精度', () => {
    expect(mulDiv(最大安全整数, 7, 7)).toBe(最大安全整数)
    expect(mulDiv(9_000_000_000_000_000, 3, 3)).toBe(9_000_000_000_000_000)
    // 123456789012345 × 1.00000001 = 123456790246912.89012345
    expect(mulDiv(123_456_789_012_345, 100_000_001, 100_000_000, 'down')).toBe(123_456_790_246_912)
    expect(mulDiv(123_456_789_012_345, 100_000_001, 100_000_000, 'up')).toBe(123_456_790_246_913)
    expect(mulDiv(123_456_789_012_345, 100_000_001, 100_000_000, 'half_up')).toBe(123_456_790_246_913)
  })

  it('被乘数不是整数就拒绝', () => {
    expect(() => mulDiv(1.5, 1, 1)).toThrow()
    expect(() => mulDiv(Number.NaN, 1, 1)).toThrow()
    expect(() => mulDiv(10, 1.5, 1)).toThrow()
  })

  it('ADR-0006 第 5 条“全程用整数运算”：下面这些数先乘后除用浮点会差 1，期望值是按分数精确算出来的', () => {
    // 1000000000000003 × 1.3 = 1300000000000003.9
    expect(mulDiv(1_000_000_000_000_003, 13_000, 10_000, 'down')).toBe(1_300_000_000_000_003)
    expect(mulDiv(1_000_000_000_000_003, 13_000, 10_000, 'up')).toBe(1_300_000_000_000_004)
    expect(mulDiv(1_000_000_000_000_003, 13_000, 10_000, 'half_up')).toBe(1_300_000_000_000_004)
    // 999999999999997 × 1.3 = 1299999999999996.1
    expect(mulDiv(999_999_999_999_997, 13_000, 10_000, 'up')).toBe(1_299_999_999_999_997)
    expect(mulDiv(999_999_999_999_997, 13_000, 10_000, 'down')).toBe(1_299_999_999_999_996)
    // 3000000000000001 × 1.3 = 3900000000000001.3
    expect(mulDiv(3_000_000_000_000_001, 13_000, 10_000, 'half_up')).toBe(3_900_000_000_000_001)
    // 999999 × 25385 正好是整数 25384974615：怎么取整都不该多出 1
    for (const 取整 of ['half_up', 'half_even', 'up', 'down'] as const) {
      expect(mulDiv(999_999, 2_538_500_000_000, 100_000_000, 取整), 取整).toBe(25_384_974_615)
      expect(mulDiv(1_000_001, 2_538_500_000_000, 100_000_000, 取整), 取整).toBe(25_385_025_385)
    }
  })
})

// ---------------------------------------------------------------- micros 与最小货币单位

describe('micros（币种的百万分之一）与最小货币单位互转', () => {
  it('ADR-0006：充值 10.00 美元入账 10,000,000 micros，精确、不丢位', () => {
    expect(toMicros(fromMajor('10.00', 'USD'))).toBe(10_000_000)
  })

  it('最小货币单位 → micros：1 美分 = 10,000；1 越南盾 = 1,000,000；1 费尔（科威特）= 1,000', () => {
    expect(toMicros(money(1, 'USD'))).toBe(10_000)
    expect(toMicros(money(1, 'MYR'))).toBe(10_000)
    expect(toMicros(money(1, 'SGD'))).toBe(10_000)
    expect(toMicros(money(1, 'CNY'))).toBe(10_000)
    expect(toMicros(money(1, 'VND'))).toBe(1_000_000)
    expect(toMicros(money(1, 'KWD'))).toBe(1_000)
    expect(toMicros(money(0, 'USD'))).toBe(0)
    expect(toMicros(money(-250, 'USD'))).toBe(-2_500_000)
    expect(toMicros(fromMajor('250000', 'VND'))).toBe(250_000_000_000)
  })

  it('整除时怎么取整都一样', () => {
    for (const 取整 of ['half_up', 'half_even', 'up', 'down'] as const) {
      expect(microsToMoney(20_000, 'USD', 取整)).toEqual({ amount: 2, currency: 'USD' })
      expect(microsToMoney(3_000_000, 'VND', 取整)).toEqual({ amount: 3, currency: 'VND' })
      expect(microsToMoney(0, 'USD', 取整)).toEqual({ amount: 0, currency: 'USD' })
    }
  })

  it('ADR-0006：余额退回给商户时向下取整（不多退）', () => {
    expect(microsToMoney(19_999, 'USD', 'down').amount).toBe(1)
    expect(microsToMoney(9_999, 'USD', 'down').amount).toBe(0)
    expect(microsToMoney(1_234_567, 'USD', 'down').amount).toBe(123) // 1.234567 美元 → 1.23
    expect(microsToMoney(1_999_999, 'VND', 'down').amount).toBe(1)
    expect(microsToMoney(999_999, 'VND', 'down').amount).toBe(0)
    expect(microsToMoney(88_805_000, 'MYR', 'down').amount).toBe(8880)
  })

  it('ADR-0006：向商户收的折算向上取整', () => {
    expect(microsToMoney(1, 'USD', 'up').amount).toBe(1)
    expect(microsToMoney(10_001, 'USD', 'up').amount).toBe(2)
    expect(microsToMoney(1_234_567, 'USD', 'up').amount).toBe(124)
    expect(microsToMoney(1, 'VND', 'up').amount).toBe(1)
    expect(microsToMoney(1_000_001, 'VND', 'up').amount).toBe(2)
  })

  it('四舍五入只用于显示：1.234567 美元显示成 1.23，1.235 显示成 1.24', () => {
    expect(microsToMoney(1_234_567, 'USD', 'half_up').amount).toBe(123)
    expect(microsToMoney(1_235_000, 'USD', 'half_up').amount).toBe(124)
    expect(microsToMoney(1_500_000, 'VND', 'half_up').amount).toBe(2)
    expect(microsToMoney(1_499_999, 'VND', 'half_up').amount).toBe(1)
  })

  it('最小货币单位 → micros → 最小货币单位，五种钱包币种都不走样', () => {
    for (const 币种 of ['USD', 'MYR', 'SGD', 'VND', 'CNY']) {
      for (const n of [0, 1, 99, 1000, 123_456_789]) {
        for (const 取整 of ['half_up', 'half_even', 'up', 'down'] as const) {
          expect(microsToMoney(toMicros(money(n, 币种)), 币种, 取整).amount, `${n} ${币种} ${取整}`).toBe(n)
        }
      }
    }
  })

  it('micros 与十进制字符串互转：保留到小数点后 6 位', () => {
    expect(microsFromMajor('0.66')).toBe(660_000)
    expect(microsFromMajor('1')).toBe(1_000_000)
    expect(microsFromMajor('0.000001')).toBe(1)
    expect(microsFromMajor('0.004')).toBe(4_000)
    expect(microsFromMajor('0.0052')).toBe(5_200)
    expect(microsToMajorString(660_000)).toBe('0.660000')
    expect(microsToMajorString(1)).toBe('0.000001')
    expect(microsToMajorString(315)).toBe('0.000315')
    expect(microsToMajorString(10_000_000)).toBe('10.000000')
    expect(microsToMajorString(-5_200)).toBe('-0.005200')
    expect(microsToMajorString(0)).toBe('0.000000')
  })

  it('不到 1 micro 的小数位被拒', () => {
    expect(抛出的错误(() => microsFromMajor('0.0000001')).code).toBe('invalid_input')
    expect(抛出的错误(() => microsFromMajor('1.2345678')).code).toBe('invalid_input')
    expect(抛出的错误(() => microsToMajorString(0.5)).code).toBe('invalid_input')
  })

  it('parseDecimal 按给定的小数位数解析，超出就拒绝', () => {
    expect(parseDecimal('4.4285', 8)).toBe(442_850_000)
    expect(parseDecimal('25385', 8)).toBe(2_538_500_000_000)
    expect(parseDecimal('0.00000001', 8)).toBe(1)
    expect(抛出的错误(() => parseDecimal('0.000000001', 8)).code).toBe('invalid_input')
    expect(parseDecimal('7', 0)).toBe(7)
    expect(抛出的错误(() => parseDecimal('7.0', 0)).code).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- 加价（A5-03、A5-24）

describe('加价：商户价 = 原价 ×（1 + 加价率）', () => {
  it('初始加价率 30%：不传加价率时就是 30%', () => {
    expect(applyMarkup(1_000_000)).toBe(1_300_000)
    expect(applyMarkup(1_000_000, 3000)).toBe(1_300_000)
  })

  it('A5-24 的例子：聚合费原价每条 0.004 美元，加 30% 后每条 0.0052 美元', () => {
    expect(applyMarkup(microsFromMajor('0.004'))).toBe(microsFromMajor('0.0052'))
    expect(applyMarkup(4_000)).toBe(5_200)
    expect(microsToMajorString(applyMarkup(microsFromMajor('0.004')))).toBe('0.005200')
  })

  it('价目按模型列原价与商户价：每百万 token 0.66 美元 → 0.858 美元，1.98 → 2.574', () => {
    expect(applyMarkup(microsFromMajor('0.66'))).toBe(858_000)
    expect(applyMarkup(microsFromMajor('1.98'))).toBe(2_574_000)
    expect(applyMarkup(microsFromMajor('0.15'))).toBe(195_000)
  })

  it('向商户收的钱向上取整到 1 micro', () => {
    expect(applyMarkup(1)).toBe(2) // 1.3 → 2
    expect(applyMarkup(3)).toBe(4) // 3.9 → 4
    expect(applyMarkup(7)).toBe(10) // 9.1 → 10
    expect(applyMarkup(10)).toBe(13) // 正好 13
    expect(applyMarkup(315)).toBe(410) // 409.5 → 410
    expect(applyMarkup(0)).toBe(0)
  })

  it('加价之后不会比原价少，也不会少于原价的 1.3 倍', () => {
    for (const 原价 of [1, 2, 3, 9, 11, 315, 4_000, 660_000, 123_456_789]) {
      const 商户价 = applyMarkup(原价)
      expect(商户价 * 10).toBeGreaterThanOrEqual(原价 * 13)
      expect((商户价 - 1) * 10).toBeLessThan(原价 * 13)
    }
  })

  it('加价率可在两成到五成之间调（决策 26）', () => {
    expect(applyMarkup(1_000_000, 2000)).toBe(1_200_000)
    expect(applyMarkup(1_000_000, 2500)).toBe(1_250_000)
    expect(applyMarkup(1_000_000, 4999)).toBe(1_499_900)
    expect(applyMarkup(1_000_000, 5000)).toBe(1_500_000)
    expect(applyMarkup(4_000, 5000)).toBe(6_000)
  })

  it('低于两成或高于五成的加价率被拒', () => {
    for (const 坏 of [0, 1, 30, 1999, 5001, 10_000, 30_000, -3000]) expect(抛出的错误(() => applyMarkup(1_000_000, 坏)).code, String(坏)).toBe('invalid_input')
  })

  it('加价率必须是整数的万分比：0.3、3000.5、NaN 都被拒', () => {
    for (const 坏 of [0.3, 3000.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(抛出的错误(() => applyMarkup(1_000_000, 坏)).code, String(坏)).toBe('invalid_input')
  })

  it('原价不能是负数，也必须是整数', () => {
    expect(抛出的错误(() => applyMarkup(-1)).code).toBe('invalid_input')
    expect(抛出的错误(() => applyMarkup(1.5)).code).toBe('invalid_input')
    expect(抛出的错误(() => applyMarkup(Number.NaN)).code).toBe('invalid_input')
  })

  it('大数不丢精度；溢出时报错', () => {
    // 6928614811339223 × 1.3 = 9007199254740989.9 → 向上 9007199254740990
    expect(applyMarkup(6_928_614_811_339_223)).toBe(9_007_199_254_740_990)
    // 999999999999997 × 1.3 = 1299999999999996.1 → 向上 …997（用浮点算会得 …996，少收）
    expect(applyMarkup(999_999_999_999_997)).toBe(1_299_999_999_999_997)
    // 1000000000000007 × 1.3 = 1300000000000009.1 → 向上 …010
    expect(applyMarkup(1_000_000_000_000_007)).toBe(1_300_000_000_000_010)
    expect(抛出的错误(() => applyMarkup(7_000_000_000_000_000)).code).toBe('invalid_input')
  })
})

// ---------------------------------------------------------------- token 成本（A5-02）

describe('文本模型的成本：token 数 × 每百万 token 的价格', () => {
  it('一百万个 token 正好是一个单价', () => {
    expect(tokenCostMicros(1_000_000, 660_000)).toBe(660_000)
    expect(tokenCostMicros(2_000_000, 1_980_000)).toBe(3_960_000)
  })

  it('按实际 token 数折算', () => {
    expect(tokenCostMicros(1_000, 660_000)).toBe(660)
    expect(tokenCostMicros(1_500, 150_000)).toBe(225)
    expect(tokenCostMicros(150, 600_000)).toBe(90)
    expect(tokenCostMicros(123_456, 1_980_000)).toBe(244_443) // 244442.88 → 向上
  })

  it('不足 1 micro 的向上取整到 1 micro，不记成 0', () => {
    expect(tokenCostMicros(1, 660_000)).toBe(1) // 0.66
    expect(tokenCostMicros(1, 150_000)).toBe(1) // 0.15
    expect(tokenCostMicros(3, 500_000)).toBe(2) // 1.5
    expect(tokenCostMicros(7, 150_000)).toBe(2) // 1.05
  })

  it('零个 token 或单价为零，成本是零', () => {
    expect(tokenCostMicros(0, 660_000)).toBe(0)
    expect(tokenCostMicros(1_000, 0)).toBe(0)
  })

  it('全程整数运算：999999999999999 × 1.98 = 1979999999999998.02 → 向上 …999（用浮点算会得 …998）', () => {
    expect(tokenCostMicros(999_999_999_999_999, 1_980_000)).toBe(1_979_999_999_999_999)
    // 100000000000999 × 1.98 = 198000000001978.02 → 向上 …979
    expect(tokenCostMicros(100_000_000_000_999, 1_980_000)).toBe(198_000_000_001_979)
  })

  it('token 数和单价不能是负数，也必须是整数', () => {
    expect(抛出的错误(() => tokenCostMicros(-1, 660_000)).code).toBe('invalid_input')
    expect(抛出的错误(() => tokenCostMicros(1_000, -1)).code).toBe('invalid_input')
    expect(抛出的错误(() => tokenCostMicros(1.5, 660_000)).code).toBe('invalid_input')
    expect(抛出的错误(() => tokenCostMicros(1_000, 0.66)).code).toBe('invalid_input')
    expect(抛出的错误(() => tokenCostMicros(Number.NaN, 660_000)).code).toBe('invalid_input')
  })

  it('ADR-0006 的背景：一条询盘摘要约 0.0003 美元，一千条约 0.3 美元，而不是按分取整后的 10 美元', () => {
    // 输入 1500 token × 0.15 美元/百万 + 输出 150 token × 0.60 美元/百万
    const 一条 = tokenCostMicros(1_500, 150_000) + tokenCostMicros(150, 600_000)
    expect(一条).toBe(315)
    expect(microsToMajorString(一条)).toBe('0.000315')
    const 一千条 = 一条 * 1000
    expect(microsToMoney(一千条, 'USD', 'up').amount).toBe(32) // 0.315 美元，向上到分是 0.32
    expect(microsToMoney(一千条, 'USD', 'up').amount).toBeLessThan(100)
  })
})

// ---------------------------------------------------------------- 汇率（A5-21）

const 当日 = '2026-11-25'
/** 自拟的一组合理汇率：1 美元等于多少钱包币种。最多 8 位小数。 */
const 汇率: Record<string, FxRate> = {
  MYR: { base: 'USD', quote: 'MYR', rate: '4.4285', version: 当日 },
  SGD: { base: 'USD', quote: 'SGD', rate: '1.34725', version: 当日 },
  VND: { base: 'USD', quote: 'VND', rate: '25385', version: 当日 },
  CNY: { base: 'USD', quote: 'CNY', rate: '7.24681234', version: 当日 },
}
const 取汇率 = (币种: string): FxRate => {
  const fx = 汇率[币种]
  if (!fx) throw new Error(`没有 ${币种} 的汇率`)
  return fx
}
/** 把汇率写成整数：值 × 10^8 */
const 汇率的整数 = (rate: string): bigint => {
  const [整, 小 = ''] = rate.split('.')
  return BigInt(`${整}${小.padEnd(8, '0')}`)
}

describe('汇率折算：价目以美元定价，扣费时折成钱包币种', () => {
  it('美元 → 钱包币种：乘以汇率', () => {
    expect(convertMicros(1_000_000, 'USD', 'MYR', 取汇率('MYR'))).toBe(4_428_500)
    expect(convertMicros(1_000_000, 'USD', 'SGD', 取汇率('SGD'))).toBe(1_347_250)
    expect(convertMicros(1_000_000, 'USD', 'VND', 取汇率('VND'))).toBe(25_385_000_000)
    expect(convertMicros(100_000_000, 'USD', 'CNY', 取汇率('CNY'))).toBe(724_681_234)
  })

  it('钱包币种 → 美元：用同一条汇率反过来除', () => {
    expect(convertMicros(4_428_500, 'MYR', 'USD', 取汇率('MYR'))).toBe(1_000_000)
    expect(convertMicros(1_347_250, 'SGD', 'USD', 取汇率('SGD'))).toBe(1_000_000)
    expect(convertMicros(25_385_000_000, 'VND', 'USD', 取汇率('VND'))).toBe(1_000_000)
    expect(convertMicros(724_681_234, 'CNY', 'USD', 取汇率('CNY'))).toBe(100_000_000)
  })

  it('同币种原样返回，不需要汇率', () => {
    expect(convertMicros(123_456, 'USD', 'USD', null)).toBe(123_456)
    expect(convertMicros(123_456, 'VND', 'VND', null)).toBe(123_456)
    expect(convertMicros(123_456, 'USD', 'USD', 取汇率('MYR'))).toBe(123_456)
  })

  it('取整方向：1 micro 美元 = 25385.5 micro 越南盾', () => {
    const fx: FxRate = { base: 'USD', quote: 'VND', rate: '25385.5', version: 当日 }
    expect(convertMicros(1, 'USD', 'VND', fx, 'up')).toBe(25_386)
    expect(convertMicros(1, 'USD', 'VND', fx, 'down')).toBe(25_385)
    expect(convertMicros(1, 'USD', 'VND', fx, 'half_up')).toBe(25_386)
    expect(convertMicros(1, 'USD', 'VND', fx, 'half_even')).toBe(25_386) // 25385 是奇数，取偶
    expect(convertMicros(1, 'USD', 'VND', fx)).toBe(25_386) // 不说明时四舍五入
    const 偶: FxRate = { base: 'USD', quote: 'VND', rate: '25384.5', version: 当日 }
    expect(convertMicros(1, 'USD', 'VND', 偶, 'half_even')).toBe(25_384)
    expect(convertMicros(1, 'USD', 'VND', 偶, 'half_up')).toBe(25_385)
  })

  it('取整方向：很小的越南盾金额折回美元', () => {
    const fx = 取汇率('VND')
    expect(convertMicros(1, 'VND', 'USD', fx, 'up')).toBe(1)
    expect(convertMicros(1, 'VND', 'USD', fx, 'down')).toBe(0)
    expect(convertMicros(1, 'VND', 'USD', fx, 'half_up')).toBe(0)
    expect(convertMicros(12_693, 'VND', 'USD', fx, 'half_up')).toBe(1) // 0.50002…
    expect(convertMicros(12_692, 'VND', 'USD', fx, 'half_up')).toBe(0) // 0.49998…
  })

  it('汇率用到 8 位小数，不丢位', () => {
    const fx: FxRate = { base: 'USD', quote: 'SGD', rate: '1.23456789', version: 当日 }
    expect(convertMicros(100_000_000, 'USD', 'SGD', fx)).toBe(123_456_789)
    expect(convertMicros(1_000_000_000_000, 'USD', 'SGD', fx)).toBe(1_234_567_890_000)
    const 最小: FxRate = { base: 'USD', quote: 'SGD', rate: '0.00000001', version: 当日 }
    expect(convertMicros(100_000_000, 'USD', 'SGD', 最小)).toBe(1)
  })

  it('大数全程整数运算：6000000000000001 × 1.34725 = 8083500000000001.34725', () => {
    const fx = 取汇率('SGD')
    expect(convertMicros(6_000_000_000_000_001, 'USD', 'SGD', fx, 'down')).toBe(8_083_500_000_000_001)
    expect(convertMicros(6_000_000_000_000_001, 'USD', 'SGD', fx, 'half_up')).toBe(8_083_500_000_000_001)
    expect(convertMicros(6_000_000_000_000_001, 'USD', 'SGD', fx, 'up')).toBe(8_083_500_000_000_002)
  })

  it('汇率折算不经过浮点：用浮点会多收或少收 1 micro 的例子', () => {
    // 不到 1 美元的消耗折成越南盾：999999 × 25385 = 25384974615，正好是整数
    expect(convertMicros(999_999, 'USD', 'VND', 取汇率('VND'), 'up')).toBe(25_384_974_615)
    expect(convertMicros(1_000_001, 'USD', 'VND', 取汇率('VND'), 'down')).toBe(25_385_025_385)
    // 10 亿美元折成令吉：1000000000000000 × 4.4285 = 4428500000000000，正好是整数
    expect(convertMicros(1_000_000_000_000_000, 'USD', 'MYR', 取汇率('MYR'), 'up')).toBe(4_428_500_000_000_000)
    expect(convertMicros(1_000_000_000_000_000, 'USD', 'MYR', 取汇率('MYR'), 'half_up')).toBe(4_428_500_000_000_000)
    // 100 万美元折成人民币：1000000000000 × 7.24681234 = 7246812340000，正好是整数
    expect(convertMicros(1_000_000_000_000, 'USD', 'CNY', 取汇率('CNY'), 'up')).toBe(7_246_812_340_000)
    // 人民币折回美元：100000000000003 ÷ 7.24681234 = 13799170629551.9996…（离 …552 只差万分之三，浮点会直接给出 …552）
    expect(convertMicros(100_000_000_000_003, 'CNY', 'USD', 取汇率('CNY'), 'down')).toBe(13_799_170_629_551)
    expect(convertMicros(100_000_000_000_003, 'CNY', 'USD', 取汇率('CNY'), 'up')).toBe(13_799_170_629_552)
  })

  it('折算结果超出安全整数时报错：越南盾钱包的上限约合 36 万美元（ADR-0006）', () => {
    const fx: FxRate = { base: 'USD', quote: 'VND', rate: '25000', version: 当日 }
    expect(convertMicros(360_000_000_000, 'USD', 'VND', fx)).toBe(9_000_000_000_000_000)
    expect(抛出的错误(() => convertMicros(361_000_000_000, 'USD', 'VND', fx)).code).toBe('invalid_input')
  })

  it('不同币种却没有汇率：报错，不按 1:1 折', () => {
    expect(() => convertMicros(1_000_000, 'USD', 'MYR', null)).toThrow(AppError)
  })

  it('汇率的币种对不上：报错', () => {
    expect(() => convertMicros(1_000_000, 'USD', 'MYR', 取汇率('SGD'))).toThrow(AppError)
    expect(() => convertMicros(1_000_000, 'MYR', 'SGD', 取汇率('MYR'))).toThrow(AppError)
    expect(() => convertMicros(1_000_000, 'VND', 'CNY', 取汇率('VND'))).toThrow(AppError)
  })

  it('汇率必须是正的十进制数，最多 8 位小数', () => {
    const 坏汇率 = ['0', '0.0', '-4.4285', '4.428500001', 'abc', '', '4,4285', '1e2', 'NaN']
    for (const rate of 坏汇率) {
      const fx: FxRate = { base: 'USD', quote: 'MYR', rate, version: 当日 }
      expect(() => convertMicros(1_000_000, 'USD', 'MYR', fx), JSON.stringify(rate)).toThrow(AppError)
      expect(() => convertMicros(1_000_000, 'MYR', 'USD', fx), JSON.stringify(rate)).toThrow(AppError)
    }
  })

  it('币种代码不合法：报错', () => {
    expect(() => convertMicros(1, 'usd', 'MYR', 取汇率('MYR'))).toThrow(AppError)
    expect(() => convertMicros(1, 'USD', 'RINGGIT', 取汇率('MYR'))).toThrow(AppError)
    // 两边写成同一个不合法的代码，也不能当成“同币种”原样放过
    expect(抛出的错误(() => convertMicros(1, 'usd', 'usd', null)).code).toBe('invalid_input')
    expect(抛出的错误(() => convertMicros(1, '', '', null)).code).toBe('invalid_input')
  })

  it('金额不是整数：报错', () => {
    expect(() => convertMicros(1.5, 'USD', 'MYR', 取汇率('MYR'))).toThrow(AppError)
    expect(() => convertMicros(1.5, 'USD', 'USD', null)).toThrow(AppError)
  })
})

// ---------------------------------------------------------------- A5 验收：五种币种折回美元

describe('A5 验收：同一笔美元消耗记在五种币种的钱包里，折回美元后相差不超过一个最小货币单位', () => {
  const 五种 = ['USD', 'MYR', 'SGD', 'VND', 'CNY'] as const
  // 从 1 micro 到 12 万美元：单次调用、聚合费、整笔建站、大额
  const 消耗 = [1, 2, 3, 7, 99, 315, 410, 5_200, 9_999, 10_000, 10_001, 858_000, 1_000_000, 12_345_678, 999_999_999, 123_456_789_012]

  const 记账 = (美元微量: number, 币种: string, 取整: Rounding): number => (币种 === 'USD' ? 美元微量 : convertMicros(美元微量, 'USD', 币种, 取汇率(币种), 取整))
  const 折回 = (钱包微量: number, 币种: string): number => (币种 === 'USD' ? 钱包微量 : convertMicros(钱包微量, 币种, 'USD', 取汇率(币种), 'half_up'))

  it('这五种正是钱包开放的币种', () => {
    expect([...五种].sort()).toEqual([...WALLET_CURRENCIES].sort())
  })

  for (const 取整 of ['up', 'half_up'] as const) {
    it(`每一笔：各币种折回美元后，与原消耗、彼此之间都相差不超过 1 美分（扣费时${取整 === 'up' ? '向上取整' : '四舍五入'}）`, () => {
      for (const 原 of 消耗) {
        const 折回值 = 五种.map((币种) => 折回(记账(原, 币种, 取整), 币种))
        for (const [i, 值] of 折回值.entries()) expect(Math.abs(值 - 原), `${原} 记在 ${五种[i]} 钱包`).toBeLessThanOrEqual(一美分的微量)
        expect(Math.max(...折回值) - Math.min(...折回值), `${原}`).toBeLessThanOrEqual(一美分的微量)
        // 折成美分再比，也不超过 1 分
        const 美分 = 折回值.map((v) => microsToMoney(v, 'USD', 'half_up').amount)
        expect(Math.max(...美分) - Math.min(...美分), `${原}`).toBeLessThanOrEqual(1)
      }
    })
  }

  it('ADR-0006：向商户收的折算向上取整到 1 micro——记到钱包里的数正好是“美元消耗 × 汇率”的上取整', () => {
    for (const 原 of 消耗) {
      for (const 币种 of ['MYR', 'SGD', 'VND', 'CNY']) {
        const 积 = BigInt(原) * 汇率的整数(取汇率(币种).rate)
        const 期望 = 积 / 100_000_000n + (积 % 100_000_000n === 0n ? 0n : 1n)
        expect(BigInt(记账(原, 币种, 'up')), `${原} → ${币种}`).toBe(期望)
      }
    }
  })

  it('向上取整的扣费不会少收，折回美元最多多出 1 micro', () => {
    for (const 原 of 消耗) {
      for (const 币种 of 五种) {
        const 差 = 折回(记账(原, 币种, 'up'), 币种) - 原
        expect(差, `${原} 记在 ${币种} 钱包`).toBeGreaterThanOrEqual(0)
        expect(差, `${原} 记在 ${币种} 钱包`).toBeLessThanOrEqual(1)
      }
    }
  })

  it('一千笔小额消耗累计：五种钱包折回美元后，与 0.315 美元相差仍不超过 1 美分', () => {
    const 一条 = 315
    for (const 币种 of 五种) {
      let 钱包累计 = 0
      for (let i = 0; i < 1000; i++) 钱包累计 += 记账(一条, 币种, 'up')
      const 折回值 = 折回(钱包累计, 币种)
      expect(Math.abs(折回值 - 315_000), 币种).toBeLessThanOrEqual(一美分的微量)
      expect(折回值, 币种).toBeGreaterThanOrEqual(315_000)
    }
  })

  it('加价之后再折算，性质不变：A5-24 的聚合费 0.0052 美元记到五种钱包', () => {
    const 商户价 = applyMarkup(microsFromMajor('0.004'))
    expect(商户价).toBe(5_200)
    expect(记账(商户价, 'MYR', 'up')).toBe(23_029) // 5200 × 4.4285 = 23028.2
    expect(记账(商户价, 'SGD', 'up')).toBe(7_006) // 5200 × 1.34725 = 7005.7
    expect(记账(商户价, 'VND', 'up')).toBe(132_002_000) // 5200 × 25385
    expect(记账(商户价, 'CNY', 'up')).toBe(37_684) // 5200 × 7.24681234 = 37683.42…
    for (const 币种 of 五种) expect(Math.abs(折回(记账(商户价, 币种, 'up'), 币种) - 商户价), 币种).toBeLessThanOrEqual(1)
  })
})

// ---------------------------------------------------------------- 展示

describe('展示给人看的金额：按币种的小数位（ADR-0006 的“影响”一节）', () => {
  /**
   * 只留数字、小数点、千分位和负号。币种符号放前还是放后、中间空不空格，随运行环境的地区数据而变，
   * 不是这里要守的东西；要守的是数字本身和小数位数。
   */
  const 数字部分 = (s: string): string => s.replace(/−/g, '-').replace(/[^\d.,-]/g, '')

  it('美元两位小数，带币种符号', () => {
    const 文字 = formatMoney(money(1234, 'USD'), 'en-US')
    expect(数字部分(文字)).toBe('12.34')
    expect(文字).toContain('$')
    expect(数字部分(formatMoney(money(1000, 'USD'), 'en-US'))).toBe('10.00')
    expect(数字部分(formatMoney(money(5, 'USD'), 'en-US'))).toBe('0.05')
    expect(数字部分(formatMoney(money(0, 'USD'), 'en-US'))).toBe('0.00')
    expect(数字部分(formatMoney(money(-1234, 'USD'), 'en-US'))).toBe('-12.34')
  })

  it('越南盾没有小数', () => {
    expect(数字部分(formatMoney(money(1500, 'VND'), 'en-US'))).toBe('1,500')
    expect(数字部分(formatMoney(money(1500, 'VND'), 'vi-VN'))).toBe('1.500')
    expect(formatMoney(money(1500, 'VND'), 'vi-VN')).toContain('₫')
    expect(数字部分(formatMoney(money(7, 'VND'), 'en-US'))).toBe('7')
  })

  it('科威特第纳尔三位小数', () => {
    expect(数字部分(formatMoney(money(1234, 'KWD'), 'en-US'))).toBe('1.234')
    expect(数字部分(formatMoney(money(7, 'KWD'), 'en-US'))).toBe('0.007')
  })

  it('按语言习惯用千分位和小数点', () => {
    expect(数字部分(formatMoney(money(123_456, 'USD'), 'en-US'))).toBe('1,234.56')
    expect(数字部分(formatMoney(money(123_456, 'USD'), 'de-DE'))).toBe('1.234,56')
    expect(数字部分(formatMoney(money(1234, 'CNY'), 'zh-CN'))).toBe('12.34')
    expect(数字部分(formatMoney(money(8880, 'MYR'), 'ms-MY'))).toBe('88.80')
  })

  it('显示出来的数与账上的整数一致：万亿级的金额也不差一分', () => {
    expect(数字部分(formatMoney(money(123_456_789_012_345, 'USD'), 'en-US'))).toBe('1,234,567,890,123.45')
    expect(数字部分(formatMoney(money(最大安全整数, 'VND'), 'en-US'))).toBe('9,007,199,254,740,991')
  })

  it('币种代码不合法时报错，不显示成别的币种', () => {
    expect(抛出的错误(() => formatMoney({ amount: 100, currency: 'usd' }, 'en-US')).code).toBe('invalid_input')
  })
})
