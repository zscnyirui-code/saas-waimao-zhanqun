// FIX-M-I6-DNS-B 补充独立验收测试（J2-03，非实现方编写）：运营方拒绝网段的跨地址族判定与配置错误信息。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06（SSRF 防护：只允许公网地址，解析后复核）；
// FIX-M-I6-DNS-B 安全审查补充规格：
//   1. 配置的 IPv4 网段也必须拦住 IPv6 写法里嵌入的同一 IPv4：IPv4 映射 ::ffff:a.b.c.d（含十六进制写法）、
//      NAT64 通用前缀 64:ff9b::/96、6to4 2002::/16。两个函数（静态检查用方括号 URL、解析复核）都要覆盖。
//      段外的嵌入地址（不在内置拒绝表、也不在配置段）放行；IPv6 网段不得因此误拦无关的纯 IPv4。
//   2. 非法 CIDR 报的 invalid_input 错误消息里不得包含配置原文。
// 纯函数测试，不做 DNS，不连数据库。

import { describe, expect, it } from 'vitest'
import { AppError, assertResolvedIpsPublic, assertStaticallyPublicUrl } from '../src/index.ts'

const HTTPS = ['https:'] as const

const staticCheck = (url: string, deniedCidrs?: readonly string[]) =>
  assertStaticallyPublicUrl(url, deniedCidrs === undefined ? { protocols: HTTPS } : { protocols: HTTPS, deniedCidrs })
const resolvedCheck = (host: string, ips: readonly string[], deniedCidrs?: readonly string[]) =>
  deniedCidrs === undefined ? assertResolvedIpsPublic(host, ips) : assertResolvedIpsPublic(host, ips, { deniedCidrs })

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return (err as AppError).code
  }
}

function errorOf(fn: () => unknown): AppError {
  try {
    fn()
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return err as AppError
  }
  throw new Error('预期抛错但没有抛')
}

const V4_CIDR = ['93.184.216.0/24']

// 93.184.216.34 = 0x5db8d822
const EMBEDDED_IN_SEGMENT: ReadonlyArray<readonly [string, string]> = [
  ['IPv4 映射（点分）', '::ffff:93.184.216.34'],
  ['IPv4 映射（十六进制）', '::ffff:5db8:d822'],
  ['IPv4 映射（展开）', '0:0:0:0:0:ffff:5db8:d822'],
  ['IPv4 映射（大写）', '::FFFF:5DB8:D822'],
  ['NAT64 通用前缀（十六进制）', '64:ff9b::5db8:d822'],
  ['NAT64 通用前缀（点分）', '64:ff9b::93.184.216.34'],
  ['6to4', '2002:5db8:d822::1'],
  ['6to4（带子网与接口号）', '2002:5db8:d822:abcd:1:2:3:4'],
]

// 8.8.8.8 = 0x08080808，不在内置拒绝表，也不在 93.184.216.0/24
const EMBEDDED_OUT_OF_SEGMENT: ReadonlyArray<readonly [string, string]> = [
  ['IPv4 映射（点分）', '::ffff:8.8.8.8'],
  ['IPv4 映射（十六进制）', '::ffff:808:808'],
  ['NAT64 通用前缀', '64:ff9b::808:808'],
  ['6to4', '2002:808:808::1'],
  ['IPv4 映射，相邻段 93.184.217.1', '::ffff:93.184.217.1'],
  ['6to4，相邻段 93.184.217.1（0x5db8d901）', '2002:5db8:d901::1'],
]

describe('FIX-M-I6-DNS-B 补充 · 基线：不配置拒绝网段时嵌入公网 IPv4 的写法放行', () => {
  it('不传 deniedCidrs：段内那组嵌入地址本身是公网，两个函数都放行（证明后续拒绝来自配置而非内置表）', () => {
    for (const [label, ip] of EMBEDDED_IN_SEGMENT) {
      expect(
        codeOf(() => resolvedCheck('hook.partner.example', [ip])),
        `${label} ${ip}`,
      ).toBeNull()
      expect(
        codeOf(() => staticCheck(`https://[${ip}]/hook`)),
        `${label} ${ip}`,
      ).toBeNull()
    }
  })
})

describe('FIX-M-I6-DNS-B 补充 · IPv4 网段拦截 IPv6 写法里嵌入的同一 IPv4', () => {
  for (const [label, ip] of EMBEDDED_IN_SEGMENT) {
    it(`assertResolvedIpsPublic：${label} ${ip} → forbidden`, () => {
      expect(codeOf(() => resolvedCheck('hook.partner.example', [ip], V4_CIDR))).toBe('forbidden')
    })
    it(`assertStaticallyPublicUrl：https://[${ip}]/hook → forbidden`, () => {
      expect(codeOf(() => staticCheck(`https://[${ip}]/hook`, V4_CIDR))).toBe('forbidden')
    })
  }

  it('混合解析结果：公网段外 IPv4 + 段内嵌入的 IPv6 → 整体 forbidden', () => {
    expect(codeOf(() => resolvedCheck('hook.partner.example', ['8.8.8.8', '64:ff9b::5db8:d822'], V4_CIDR))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('hook.partner.example', ['2002:5db8:d822::1', '8.8.4.4'], V4_CIDR))).toBe('forbidden')
  })

  it('非字节对齐的 IPv4 前缀（/28）同样作用于嵌入地址：.34 拒绝、.48 放行', () => {
    const cidr = ['93.184.216.32/28']
    // 93.184.216.48 = 0x5db8d830
    expect(codeOf(() => resolvedCheck('h.example', ['::ffff:5db8:d822'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['::ffff:5db8:d830'], cidr))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['64:ff9b::5db8:d822'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['64:ff9b::5db8:d830'], cidr))).toBeNull()
    expect(codeOf(() => staticCheck('https://[2002:5db8:d822::1]/', cidr))).toBe('forbidden')
    expect(codeOf(() => staticCheck('https://[2002:5db8:d830::1]/', cidr))).toBeNull()
  })

  it('/32 单地址网段也拦嵌入写法', () => {
    const cidr = ['93.184.216.34/32']
    expect(codeOf(() => resolvedCheck('h.example', ['::ffff:93.184.216.34'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['::ffff:93.184.216.35'], cidr))).toBeNull()
  })
})

describe('FIX-M-I6-DNS-B 补充 · 段外的嵌入地址放行', () => {
  for (const [label, ip] of EMBEDDED_OUT_OF_SEGMENT) {
    it(`${label} ${ip}：配置 93.184.216.0/24 时两个函数都放行`, () => {
      expect(codeOf(() => resolvedCheck('hook.partner.example', [ip], V4_CIDR))).toBeNull()
      expect(codeOf(() => staticCheck(`https://[${ip}]/hook`, V4_CIDR))).toBeNull()
    })
  }

  it('配置 IPv4 网段不削弱内置判定：嵌入私网 IPv4 的写法仍 forbidden', () => {
    for (const ip of ['::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::1']) {
      expect(
        codeOf(() => resolvedCheck('h.example', [ip], V4_CIDR)),
        ip,
      ).toBe('forbidden')
      expect(
        codeOf(() => staticCheck(`https://[${ip}]/`, V4_CIDR)),
        ip,
      ).toBe('forbidden')
    }
  })
})

describe('FIX-M-I6-DNS-B 补充 · IPv6 网段不误拦无关的纯 IPv4', () => {
  const V6_CIDRS = ['2a00:1450:64::/96', '64:ff9b::/96', '2002::/16']

  it('纯 IPv4 公网地址不因 IPv6 网段被拒（两个函数）', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '151.101.1.69']) {
      expect(
        codeOf(() => resolvedCheck('h.example', [ip], V6_CIDRS)),
        ip,
      ).toBeNull()
      expect(
        codeOf(() => staticCheck(`https://${ip}/hook`, V6_CIDRS)),
        ip,
      ).toBeNull()
    }
  })

  it('IPv6 网段照常命中自己范围内的 IPv6 地址', () => {
    expect(codeOf(() => resolvedCheck('h.example', ['64:ff9b::808:808'], V6_CIDRS))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['2002:808:808::1'], V6_CIDRS))).toBe('forbidden')
    expect(codeOf(() => staticCheck('https://[2a00:1450:64::808:808]/', V6_CIDRS))).toBe('forbidden')
  })

  it('IPv6 网段不因前 4 字节偶然相同而命中 IPv4（2a00:1450::/32 不拦 42.0.20.80）', () => {
    // 2a00:1450 的前 4 字节 = 0x2a 0x00 0x14 0x50 = 42.0.20.80
    expect(codeOf(() => resolvedCheck('h.example', ['42.0.20.80'], ['2a00:1450::/32']))).toBeNull()
    expect(codeOf(() => staticCheck('https://42.0.20.80/hook', ['2a00:1450::/32']))).toBeNull()
  })
})

describe('FIX-M-I6-DNS-B 补充 · 非法 CIDR 的错误消息不回显配置原文', () => {
  const BAD = ['10.20.0.0/33', 'tenant-zz-SECRETISH-9f8e/8', '2001:db8:abcd::/129', '300.1.2.3/8', '10.20.0.0/']

  for (const bad of BAD) {
    it(`配置 ${JSON.stringify(bad)}：两个函数都报 invalid_input，message 不含原文`, () => {
      const e1 = errorOf(() => resolvedCheck('h.example', ['93.184.216.34'], [bad]))
      expect(e1.code).toBe('invalid_input')
      expect(e1.message).not.toContain(bad)
      const e2 = errorOf(() => staticCheck('https://hook.partner.example/x', [bad]))
      expect(e2.code).toBe('invalid_input')
      expect(e2.message).not.toContain(bad)
      const e3 = errorOf(() => staticCheck('https://93.184.216.34/x', ['93.184.216.0/24', bad]))
      expect(e3.code).toBe('invalid_input')
      expect(e3.message).not.toContain(bad)
    })
  }

  it('message 也不含非法 CIDR 的地址部分（10.20.0.0）', () => {
    const e = errorOf(() => resolvedCheck('h.example', ['93.184.216.34'], ['10.20.0.0/33']))
    expect(e.code).toBe('invalid_input')
    expect(e.message).not.toContain('10.20.0.0')
  })
})
