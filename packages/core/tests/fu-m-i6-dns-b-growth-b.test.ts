// FU-M-I6-DNS-B-GROWTH-B 独立验收测试（J2-03，非实现方编写）：嵌入写法的拒绝网段规约成 IPv4 段；运营配置读取。
// 依据：docs/engineering/FU-M-I6-DNS-B-GROWTH-B-SPEC.md §1、§2；模块规格 I6-06（出站 SSRF 防护）。
//
// 规格要点（实现者照此写）：
//   normalizeDeniedCidrs(cidrs): string[]
//     - 去首尾空白；格式 `地址/前缀`，IPv6 可带方括号；不合法抛 AppError('invalid_input', '拒绝网段配置不合法，请联系平台运营方')，不回显原文。
//     - ::ffff:0:0/96 内且前缀 ≥ 96 → a.b.c.d/(n-96)；64:ff9b::/96 内且前缀 ≥ 96 → 同上；2002::/16 内且前缀 16–48 → 取第 3–6 字节 /(n-16)。
//     - 规约后 IPv4 前缀 < 8 → invalid_input。
//     - 输出 IPv4 点分十进制、主机位清零；其余 IPv6 去方括号、小写的原文；顺序不变、不去重。
//   assertStaticallyPublicUrl / assertResolvedIpsPublic 内部走同一规约。
//   deniedCidrsFromEnv(env, name = 'PLATFORM_OUTBOUND_DENIED_CIDRS')：未设或全空白 → []；按逗号与空白切分，丢空片段，经 normalizeDeniedCidrs。
//
// 测试用的“被拒”地址用公网段（93.184.0.0/16），以免被内置私网判定先拦住而掩盖拒绝网段是否生效。纯函数测试，不做 DNS。

import { describe, expect, it } from 'vitest'
import * as core from '../src/index.ts'
import { AppError, assertResolvedIpsPublic, assertStaticallyPublicUrl } from '../src/index.ts'

type NormalizeFn = (cidrs: readonly string[]) => string[]
type FromEnvFn = (env: Readonly<Record<string, string | undefined>>, name?: string) => string[]

const normalizeDeniedCidrs: NormalizeFn = (cidrs) => {
  const fn = (core as unknown as { normalizeDeniedCidrs?: NormalizeFn }).normalizeDeniedCidrs
  if (typeof fn !== 'function') throw new Error('normalizeDeniedCidrs 未从 @platform/core 导出')
  return fn(cidrs)
}
const deniedCidrsFromEnv: FromEnvFn = (env, name) => {
  const fn = (core as unknown as { deniedCidrsFromEnv?: FromEnvFn }).deniedCidrsFromEnv
  if (typeof fn !== 'function') throw new Error('deniedCidrsFromEnv 未从 @platform/core 导出')
  return name === undefined ? fn(env) : fn(env, name)
}

const INVALID_MSG = '拒绝网段配置不合法，请联系平台运营方'
const HTTPS = ['https:'] as const

/** 断言抛 AppError('invalid_input')，消息为规格固定文案且不含原文片段 */
function expectInvalid(fn: () => unknown, rawFragments: readonly string[] = []): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '应抛错').toBeInstanceOf(AppError)
  const e = caught as AppError
  expect(e.code).toBe('invalid_input')
  expect(e.message).toBe(INVALID_MSG)
  for (const frag of rawFragments) expect(e.message.includes(frag), `消息不应回显 ${frag}`).toBe(false)
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return (err as AppError).code
  }
}

// ------------------------------------------------------------------ 1. normalizeDeniedCidrs 规约规则

describe('FU-M-I6-DNS-B-GROWTH-B · normalizeDeniedCidrs 三种嵌入写法', () => {
  it('IPv4 映射 ::ffff:10.0.0.0/104 → 10.0.0.0/8（点分与十六进制写法等价）', () => {
    expect(normalizeDeniedCidrs(['::ffff:10.0.0.0/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['::ffff:a00:0/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['0:0:0:0:0:FFFF:0A00:0000/104'])).toEqual(['10.0.0.0/8'])
  })

  it('NAT64 64:ff9b::10.0.0.0/104 → 10.0.0.0/8', () => {
    expect(normalizeDeniedCidrs(['64:ff9b::10.0.0.0/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['64:FF9B::A00:0/104'])).toEqual(['10.0.0.0/8'])
  })

  it('6to4 2002:0a00::/24 → 10.0.0.0/8；取第 3–6 字节', () => {
    expect(normalizeDeniedCidrs(['2002:0a00::/24'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['2002:a00::/24'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['2002:5db8:d800::/37'])).toEqual(['93.184.216.0/21'])
  })
})

describe('FU-M-I6-DNS-B-GROWTH-B · normalizeDeniedCidrs 边界前缀', () => {
  it('映射段前缀 128 → /32；前缀 96 规约成 /0 → invalid_input', () => {
    expect(normalizeDeniedCidrs(['::ffff:93.184.216.34/128'])).toEqual(['93.184.216.34/32'])
    expectInvalid(() => normalizeDeniedCidrs(['::ffff:0:0/96']))
    expectInvalid(() => normalizeDeniedCidrs(['::ffff:10.0.0.0/96']))
  })

  it('NAT64 前缀 128 → /32；前缀 96 → invalid_input', () => {
    expect(normalizeDeniedCidrs(['64:ff9b::93.184.216.34/128'])).toEqual(['93.184.216.34/32'])
    expectInvalid(() => normalizeDeniedCidrs(['64:ff9b::/96']))
  })

  it('6to4 前缀 48 → /32；前缀 16 规约成 /0 → invalid_input', () => {
    expect(normalizeDeniedCidrs(['2002:5db8:d822::/48'])).toEqual(['93.184.216.34/32'])
    expectInvalid(() => normalizeDeniedCidrs(['2002::/16']))
  })

  it('规约后前缀 7 → invalid_input；规约后前缀 8 合法', () => {
    expectInvalid(() => normalizeDeniedCidrs(['::ffff:10.0.0.0/103']))
    expectInvalid(() => normalizeDeniedCidrs(['64:ff9b::10.0.0.0/103']))
    expectInvalid(() => normalizeDeniedCidrs(['2002:0a00::/23']))
    expect(normalizeDeniedCidrs(['::ffff:10.0.0.0/104', '64:ff9b::10.0.0.0/104', '2002:0a00::/24'])).toEqual(['10.0.0.0/8', '10.0.0.0/8', '10.0.0.0/8'])
  })

  it('6to4 前缀 > 48、映射段与 NAT64 前缀 < 96 不规约：输出去方括号、小写的原文', () => {
    expect(normalizeDeniedCidrs(['2002:0a00::/49'])).toEqual(['2002:0a00::/49'])
    expect(normalizeDeniedCidrs(['2002:5DB8:D822::/56'])).toEqual(['2002:5db8:d822::/56'])
    expect(normalizeDeniedCidrs(['::ffff:10.0.0.0/95'])).toEqual(['::ffff:10.0.0.0/95'])
    expect(normalizeDeniedCidrs(['64:ff9b::/95'])).toEqual(['64:ff9b::/95'])
  })

  it('不在三个嵌入段内的 IPv6 不规约（64:ff9b:1::/48 本地段、普通公网段）', () => {
    expect(normalizeDeniedCidrs(['64:ff9b:1::a00:0/104'])).toEqual(['64:ff9b:1::a00:0/104'])
    expect(normalizeDeniedCidrs(['2A00:1450:64::/96'])).toEqual(['2a00:1450:64::/96'])
  })
})

describe('FU-M-I6-DNS-B-GROWTH-B · normalizeDeniedCidrs 输出格式', () => {
  it('主机位清零：IPv4 原生与规约结果都清零', () => {
    expect(normalizeDeniedCidrs(['10.1.2.3/8'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['93.184.216.34/20'])).toEqual(['93.184.208.0/20'])
    expect(normalizeDeniedCidrs(['::ffff:10.1.2.3/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['64:ff9b::10.1.2.3/120'])).toEqual(['10.1.2.0/24'])
    expect(normalizeDeniedCidrs(['2002:0a01:0203::/40'])).toEqual(['10.1.2.0/24'])
  })

  it('方括号：IPv6 带方括号可接受，输出不带方括号', () => {
    expect(normalizeDeniedCidrs(['[::ffff:10.0.0.0]/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['[64:ff9b::10.0.0.0]/104'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['[2002:0a00::]/24'])).toEqual(['10.0.0.0/8'])
    expect(normalizeDeniedCidrs(['[2A00:1450:64::]/96'])).toEqual(['2a00:1450:64::/96'])
  })

  it('去首尾空白；顺序与输入一致，不去重；空数组返回空数组', () => {
    expect(normalizeDeniedCidrs(['  ::ffff:10.0.0.0/104\t', ' 10.0.0.0/8 ', '2a00:1450:64::/96', '2002:0a00::/24'])).toEqual([
      '10.0.0.0/8',
      '10.0.0.0/8',
      '2a00:1450:64::/96',
      '10.0.0.0/8',
    ])
    expect(normalizeDeniedCidrs([])).toEqual([])
  })

  it('不修改入参数组', () => {
    const input = ['::ffff:10.0.0.0/104']
    normalizeDeniedCidrs(input)
    expect(input).toEqual(['::ffff:10.0.0.0/104'])
  })
})

describe('FU-M-I6-DNS-B-GROWTH-B · normalizeDeniedCidrs 非法输入', () => {
  it('缺斜杠、前缀越界、地址不合法、空串：invalid_input，消息为固定文案、不回显原文', () => {
    const cases = [
      'secret-host-zq81.example/8',
      '93.184.216.34',
      '93.184.216.34/33',
      '::ffff:93.184.216.34/129',
      '2002:5db8::zz/24',
      '300.1.2.3/8',
      '93.184.216.34/-1',
      '',
      '   ',
    ]
    for (const raw of cases) {
      expectInvalid(() => normalizeDeniedCidrs([raw]), raw.trim() ? [raw.trim(), 'zq81'] : [])
    }
  })

  it('一条合法一条不合法：整体 invalid_input（fail-closed）', () => {
    expectInvalid(() => normalizeDeniedCidrs(['10.0.0.0/8', 'bad-zq82/8']), ['bad-zq82'])
  })

  it('规约后前缀过小时消息也不回显原文', () => {
    expectInvalid(() => normalizeDeniedCidrs(['::ffff:93.184.0.0/100']), ['93.184', '::ffff'])
  })
})

// ------------------------------------------------------------------ 2. 检查函数走同一规约

const BLOCKED_V4 = '93.184.216.34'
const BLOCKED_FORMS = [BLOCKED_V4, '::ffff:93.184.216.34', '::ffff:5db8:d822', '64:ff9b::93.184.216.34', '64:ff9b::5db8:d822', '2002:5db8:d822::1'] as const
const OUTSIDE_FORMS = ['151.101.1.69', '::ffff:151.101.1.69', '64:ff9b::151.101.1.69', '2002:9765:0145::1'] as const
const EMBEDDED_CIDRS = ['::ffff:93.184.0.0/112', '64:ff9b::93.184.0.0/112', '2002:5db8::/32', '[::ffff:93.184.0.0]/112'] as const

const staticUrlFor = (ip: string) => (ip.includes(':') ? `https://[${ip}]/hook` : `https://${ip}/hook`)
const staticCheck = (url: string, deniedCidrs: readonly string[]) => assertStaticallyPublicUrl(url, { protocols: HTTPS, deniedCidrs })
const resolvedCheck = (ips: readonly string[], deniedCidrs: readonly string[]) => assertResolvedIpsPublic('hook.partner.example', ips, { deniedCidrs })

describe('FU-M-I6-DNS-B-GROWTH-B · 基线：不配置拒绝网段时这些公网地址放行', () => {
  it('嵌入公网 IPv4 的各写法在两个函数里都放行', () => {
    for (const ip of [...BLOCKED_FORMS, ...OUTSIDE_FORMS]) {
      expect(codeOf(() => staticCheck(staticUrlFor(ip), [])), ip).toBeNull()
      expect(codeOf(() => resolvedCheck([ip], [])), ip).toBeNull()
    }
  })
})

describe('FU-M-I6-DNS-B-GROWTH-B · 用嵌入写法登记的拒绝网段', () => {
  for (const cidr of EMBEDDED_CIDRS) {
    it(`${cidr}：assertStaticallyPublicUrl 拦纯 IPv4 与三种嵌入写法`, () => {
      for (const ip of BLOCKED_FORMS) {
        expect(codeOf(() => staticCheck(staticUrlFor(ip), [cidr])), ip).toBe('forbidden')
      }
    })

    it(`${cidr}：assertResolvedIpsPublic 拦纯 IPv4 与三种嵌入写法`, () => {
      for (const ip of BLOCKED_FORMS) {
        expect(codeOf(() => resolvedCheck([ip], [cidr])), ip).toBe('forbidden')
      }
      expect(codeOf(() => resolvedCheck(['151.101.1.69', BLOCKED_V4], [cidr])), '多个结果中一个在段内').toBe('forbidden')
    })

    it(`${cidr}：段外公网地址（含嵌入写法）放行`, () => {
      for (const ip of OUTSIDE_FORMS) {
        expect(codeOf(() => staticCheck(staticUrlFor(ip), [cidr])), ip).toBeNull()
        expect(codeOf(() => resolvedCheck([ip], [cidr])), ip).toBeNull()
      }
    })
  }

  it('相邻段边界：::ffff:93.184.216.0/120 拦 93.184.216.255，放行 93.184.217.0', () => {
    const cidr = ['::ffff:93.184.216.0/120']
    expect(codeOf(() => resolvedCheck(['93.184.216.255'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck(['93.184.217.0'], cidr))).toBeNull()
    expect(codeOf(() => staticCheck('https://93.184.216.255/x', cidr))).toBe('forbidden')
    expect(codeOf(() => staticCheck('https://93.184.217.0/x', cidr))).toBeNull()
  })

  it('不规约的条目（6to4 /56）只按 IPv6 匹配：段内 6to4 地址拦，纯 IPv4 与其他嵌入写法放行', () => {
    const cidr = ['2002:5db8:d822::/56']
    expect(codeOf(() => resolvedCheck(['2002:5db8:d822::1'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck([BLOCKED_V4], cidr))).toBeNull()
    expect(codeOf(() => resolvedCheck(['::ffff:93.184.216.34'], cidr))).toBeNull()
    expect(codeOf(() => staticCheck(`https://${BLOCKED_V4}/x`, cidr))).toBeNull()
  })

  it('主机名静态检查不做 DNS，不因拒绝网段被拒', () => {
    expect(codeOf(() => staticCheck('https://hook.partner.example/x', ['::ffff:93.184.0.0/112']))).toBeNull()
  })

  it('配置规约后前缀过小：两个函数都 invalid_input（主机名与 IP 字面量都报），消息不回显原文', () => {
    for (const cidr of ['::ffff:0:0/96', '64:ff9b::/96', '2002::/16', '2002:0a00::/23']) {
      const err1 = (() => {
        try {
          staticCheck('https://hook.partner.example/x', [cidr])
        } catch (e) {
          return e
        }
        return null
      })()
      expect(err1, cidr).toBeInstanceOf(AppError)
      expect((err1 as AppError).code, cidr).toBe('invalid_input')
      expect((err1 as AppError).message.includes(cidr), cidr).toBe(false)
      expect(codeOf(() => staticCheck('https://151.101.1.69/x', [cidr])), cidr).toBe('invalid_input')
      expect(codeOf(() => resolvedCheck(['151.101.1.69'], [cidr])), cidr).toBe('invalid_input')
    }
  })
})

// ------------------------------------------------------------------ 3. deniedCidrsFromEnv

describe('FU-M-I6-DNS-B-GROWTH-B · deniedCidrsFromEnv', () => {
  it('变量未设置 → []', () => {
    expect(deniedCidrsFromEnv({})).toEqual([])
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: undefined })).toEqual([])
  })

  it('空串或全空白 → []', () => {
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '' })).toEqual([])
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '  \t\n  ' })).toEqual([])
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: ' , ,\n,' })).toEqual([])
  })

  it('默认变量名 PLATFORM_OUTBOUND_DENIED_CIDRS；逗号与空白混合切分，丢空片段，结果经规约', () => {
    const raw = ' ::ffff:10.0.0.0/104 ,2002:0a00::/24\n64:ff9b::93.184.216.34/120,,  2A00:1450:64::/96\t93.184.216.34/16 , '
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: raw, OTHER: 'bad/99' })).toEqual([
      '10.0.0.0/8',
      '10.0.0.0/8',
      '93.184.216.0/24',
      '2a00:1450:64::/96',
      '93.184.0.0/16',
    ])
  })

  it('自定义变量名：只读该变量，不读默认变量', () => {
    const env = { MY_DENY: '[::ffff:93.184.0.0]/112', PLATFORM_OUTBOUND_DENIED_CIDRS: 'bad-zq83/8' }
    expect(deniedCidrsFromEnv(env, 'MY_DENY')).toEqual(['93.184.0.0/16'])
    expect(deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '10.0.0.0/8' }, 'MY_DENY')).toEqual([])
  })

  it('不合法 → invalid_input，消息为固定文案，不回显原文', () => {
    expectInvalid(() => deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '10.0.0.0/8, secret-zq84.example/8' }), ['secret-zq84', '10.0.0.0'])
    expectInvalid(() => deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '::ffff:0:0/96' }), ['::ffff'])
    expectInvalid(() => deniedCidrsFromEnv({ MY_DENY: '93.184.216.34/40' }, 'MY_DENY'), ['93.184'])
  })

  it('读取结果直接用作 deniedCidrs：拦纯 IPv4 与嵌入写法', () => {
    const cidrs = deniedCidrsFromEnv({ PLATFORM_OUTBOUND_DENIED_CIDRS: '64:ff9b::93.184.0.0/112' })
    for (const ip of BLOCKED_FORMS) expect(codeOf(() => resolvedCheck([ip], cidrs)), ip).toBe('forbidden')
    expect(codeOf(() => resolvedCheck(['151.101.1.69'], cidrs))).toBeNull()
  })
})
