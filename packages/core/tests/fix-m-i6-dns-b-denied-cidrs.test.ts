// FIX-M-I6-DNS-B 独立验收测试（J2-03，非实现方编写）：NAT64 自定义前缀等运营方网段可配置拒绝。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”；
// FIX-M-I6-DNS 安全审查低级余项：部署环境的自定义 NAT64 前缀（非 64:ff9b::/96）无法被识别为内网，需由运营方配置拒绝。
//
// 规格（实现者照此写）：
//   assertStaticallyPublicUrl(rawUrl, { protocols, deniedCidrs?: readonly string[] })
//   assertResolvedIpsPublic(host, ips, opts?: { deniedCidrs?: readonly string[] })
//   - IP（URL 里的 IP 字面量或解析结果；IPv4 或 IPv6，含展开、压缩、内嵌点分写法）落在任一 CIDR 内 → AppError('forbidden')。
//   - CIDR 字符串不合法（前缀长度越界、地址不合法、缺斜杠等）→ AppError('invalid_input')，fail-closed，不得静默忽略；
//     无论被检查的是 IP 字面量还是主机名，配置非法都要报出来。
//   - 不传或传空数组时行为与现状完全一致（例如 2a00:1450:64::808:808 这种公网地址继续放行）。
// 纯函数测试，不做 DNS，不连数据库。

import { describe, expect, it } from 'vitest'
import { AppError, assertResolvedIpsPublic, assertStaticallyPublicUrl } from '../src/index.ts'

const HTTPS = ['https:'] as const

type StaticOpts = Parameters<typeof assertStaticallyPublicUrl>[1]
type ResolvedFn = (host: string, ips: readonly string[], opts?: { readonly deniedCidrs?: readonly string[] }) => void

const staticCheck = (url: string, deniedCidrs?: readonly string[]) =>
  assertStaticallyPublicUrl(url, (deniedCidrs === undefined ? { protocols: HTTPS } : { protocols: HTTPS, deniedCidrs }) as StaticOpts)
const resolvedCheck = (host: string, ips: readonly string[], deniedCidrs?: readonly string[]) =>
  deniedCidrs === undefined ? (assertResolvedIpsPublic as ResolvedFn)(host, ips) : (assertResolvedIpsPublic as ResolvedFn)(host, ips, { deniedCidrs })

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return (err as AppError).code
  }
}

const NAT64 = '2a00:1450:64::/96'
const NAT64_IP = '2a00:1450:64::808:808'

describe('FIX-M-I6-DNS-B · 基线：不传 deniedCidrs 时行为不变', () => {
  it('2a00:1450:64::808:808（公网段）在两个函数里都被放行', () => {
    expect(codeOf(() => staticCheck(`https://[${NAT64_IP}]/hook`))).toBeNull()
    expect(codeOf(() => resolvedCheck('hook.partner.example', [NAT64_IP]))).toBeNull()
  })

  it('空数组 deniedCidrs 等同不传：公网放行，私网仍拒', () => {
    expect(codeOf(() => staticCheck(`https://[${NAT64_IP}]/hook`, []))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.34'], []))).toBeNull()
    expect(codeOf(() => staticCheck('https://10.0.0.1/hook', []))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['127.0.0.1'], []))).toBe('forbidden')
  })

  it('传了 deniedCidrs 也不削弱内置判定：私网、回环、空结果照样 forbidden', () => {
    expect(codeOf(() => staticCheck('https://169.254.169.254/latest', [NAT64]))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['10.1.2.3'], [NAT64]))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', [], [NAT64]))).toBe('forbidden')
    expect(codeOf(() => staticCheck('https://localhost/x', [NAT64]))).toBe('forbidden')
  })
})

describe('FIX-M-I6-DNS-B · IPv6 自定义 NAT64 前缀', () => {
  it('assertStaticallyPublicUrl：IP 字面量落在 /96 内 → forbidden', () => {
    expect(codeOf(() => staticCheck(`https://[${NAT64_IP}]/hook`, [NAT64]))).toBe('forbidden')
  })

  it('assertStaticallyPublicUrl：主机名不做 DNS，不因 deniedCidrs 被拒', () => {
    expect(codeOf(() => staticCheck('https://hook.partner.example/x', [NAT64]))).toBeNull()
  })

  it('assertResolvedIpsPublic：压缩、展开、内嵌点分、大写写法都识别为段内 → forbidden', () => {
    for (const ip of [NAT64_IP, '2a00:1450:0064:0000:0000:0000:0808:0808', '2a00:1450:64::8.8.8.8', '2A00:1450:64::808:808', '2a00:1450:64:0:0:0:808:808']) {
      expect(codeOf(() => resolvedCheck('hook.partner.example', [ip], [NAT64])), ip).toBe('forbidden')
    }
  })

  it('多个解析结果中只要一个落在段内就拒绝', () => {
    expect(codeOf(() => resolvedCheck('hook.partner.example', ['93.184.216.34', NAT64_IP], [NAT64]))).toBe('forbidden')
  })

  it('段外的相邻地址放行：2a00:1450:65::808:808、2a00:1450:64:0:0:1::1', () => {
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:65::808:808'], [NAT64]))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:64:0:0:1::1'], [NAT64]))).toBeNull()
    expect(codeOf(() => staticCheck('https://[2a00:1450:65::808:808]/hook', [NAT64]))).toBeNull()
  })

  it('非 16 位对齐的前缀（/52、/36）按位比较', () => {
    // /52 = 前三组全部 + 第四组高 4 位：第三组必须恰为 0x4000，第四组高半字节必须为 0
    const cidr52 = ['2a00:1450:4000::/52']
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:4000:0fff::1'], cidr52))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:4000:1000::1'], cidr52))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:4fff::1'], cidr52))).toBeNull()
    // /36 = 前两组全部 + 第三组高 4 位：第三组高半字节必须为 0x4
    const cidr36 = ['2a00:1450:4000::/36']
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:4fff::1'], cidr36))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:5000::1'], cidr36))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:3fff::1'], cidr36))).toBeNull()
  })

  it('/128 精确匹配单个地址', () => {
    const cidr = [`${NAT64_IP}/128`]
    expect(codeOf(() => resolvedCheck('h.example', [NAT64_IP], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['2a00:1450:64::808:809'], cidr))).toBeNull()
  })

  it('多个 CIDR：命中任一即拒绝', () => {
    const cidrs = ['2a00:1450:99::/96', NAT64, '198.51.200.0/24']
    expect(codeOf(() => resolvedCheck('h.example', [NAT64_IP], cidrs))).toBe('forbidden')
    expect(codeOf(() => staticCheck(`https://[${NAT64_IP}]/`, cidrs))).toBe('forbidden')
  })
})

describe('FIX-M-I6-DNS-B · IPv4 CIDR', () => {
  it('/24 内的 IP 字面量与解析结果都被拒，段外放行', () => {
    const cidr = ['93.184.216.0/24']
    expect(codeOf(() => staticCheck('https://93.184.216.34/hook', cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.255'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.217.1'], cidr))).toBeNull()
    expect(codeOf(() => staticCheck('https://93.184.217.1/hook', cidr))).toBeNull()
  })

  it('非字节对齐前缀（/28）：.32-.47 拒绝，.48 放行', () => {
    const cidr = ['93.184.216.32/28']
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.34'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.47'], cidr))).toBe('forbidden')
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.48'], cidr))).toBeNull()
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.31'], cidr))).toBeNull()
  })

  it('URL 里的非常规 IPv4 写法（十进制整数）规范化后同样命中', () => {
    // 93.184.216.34 = 1572395042
    expect(codeOf(() => staticCheck('https://1572395042/hook', ['93.184.216.0/24']))).toBe('forbidden')
  })
})

describe('FIX-M-I6-DNS-B · 非法 CIDR 配置 fail-closed（invalid_input）', () => {
  const BAD = ['2001:db8::/129', 'abc', '10.0.0.0/33', '10.0.0.0/-1', '300.1.1.1/8', '2a00:1450:64::/abc', '10.0.0.0/']

  for (const bad of BAD) {
    it(`assertResolvedIpsPublic 遇到 ${JSON.stringify(bad)} → invalid_input（即使 IP 本身是公网）`, () => {
      expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.34'], [bad]))).toBe('invalid_input')
    })
    it(`assertStaticallyPublicUrl 遇到 ${JSON.stringify(bad)} → invalid_input（IP 字面量与主机名都报）`, () => {
      expect(codeOf(() => staticCheck('https://93.184.216.34/hook', [bad]))).toBe('invalid_input')
      expect(codeOf(() => staticCheck('https://hook.partner.example/hook', [bad]))).toBe('invalid_input')
    })
  }

  it('合法与非法混在一起时也报 invalid_input，不静默跳过坏项', () => {
    expect(codeOf(() => resolvedCheck('h.example', ['93.184.216.34'], [NAT64, '10.0.0.0/33']))).toBe('invalid_input')
    expect(codeOf(() => staticCheck(`https://[2a00:1450:65::1]/`, [NAT64, 'abc']))).toBe('invalid_input')
  })
})
