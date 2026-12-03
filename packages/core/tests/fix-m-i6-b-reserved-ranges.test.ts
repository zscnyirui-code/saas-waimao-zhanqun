// FIX-M-I6-B 独立验收测试（J2-03，非实现方编写）：I6-06 SSRF 防护的保留与特殊用途地址段补漏。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”；
// M-I6 修复后安全审查低级余项：下列 IANA 特殊用途段未被视为非公网。
//   ::ffff:0:0/96（SIIT 转换地址）、3fff::/20（文档用）、5f00::/16（SRv6 SID）、2001:2::/48（基准测试）、
//   2001:10::/28（ORCHID）、2001:20::/28（ORCHIDv2）、192.88.99.0/24（6to4 中继任播，已废弃）。
// 约定（接口）：isDisallowedIpAddress(ip) 对上述段内地址返回 true；紧邻段外的公网地址返回 false。
// 纯函数测试，不做 DNS，不连数据库。

import { describe, expect, it } from 'vitest'
import { isDisallowedIpAddress } from '../src/index.ts'

const MUST_BLOCK: Array<[string, string]> = [
  ['::ffff:0:1.2.3.4', '::ffff:0:0/96 点分写法'],
  ['::ffff:0:808:808', '::ffff:0:0/96 十六进制写法'],
  ['3fff::1', '3fff::/20 段首'],
  ['3fff:fff::1', '3fff::/20 段尾'],
  ['5f00::1', '5f00::/16 段首'],
  ['5f00:1234::1', '5f00::/16 段内'],
  ['2001:2::1', '2001:2::/48 段首'],
  ['2001:2:0:ffff::1', '2001:2::/48 段内'],
  ['2001:10::1', '2001:10::/28 段首'],
  ['2001:1f:ffff::1', '2001:10::/28 段尾'],
  ['2001:20::1', '2001:20::/28 段首'],
  ['2001:2f::1', '2001:20::/28 段尾'],
  ['192.88.99.1', '192.88.99.0/24 段首'],
  ['192.88.99.255', '192.88.99.0/24 段尾'],
]

const MUST_ALLOW: Array<[string, string]> = [
  ['3fff:1000::1', '3fff::/20 之外'],
  ['5f01::1', '5f00::/16 之外'],
  ['2001:3::1', '2001:2::/48 之外'],
  ['2001:30::1', '2001:20::/28 之外'],
  ['2001:4860:4860::8888', '公网 IPv6 DNS'],
  ['192.88.98.1', '192.88.99.0/24 之前'],
  ['192.88.100.1', '192.88.99.0/24 之后'],
  ['8.8.8.8', '公网 IPv4'],
  ['2606:4700::1111', '公网 IPv6'],
]

describe('FIX-M-I6-B · isDisallowedIpAddress 补齐特殊用途地址段', () => {
  for (const [ip, label] of MUST_BLOCK) {
    it(`${ip}（${label}）判为非公网`, () => {
      expect(isDisallowedIpAddress(ip), `${ip} 应被拒绝`).toBe(true)
    })
  }

  for (const [ip, label] of MUST_ALLOW) {
    it(`${ip}（${label}）仍判为公网`, () => {
      expect(isDisallowedIpAddress(ip), `${ip} 不应被拒绝`).toBe(false)
    })
  }

  it('大写与首尾空白不影响判定', () => {
    expect(isDisallowedIpAddress(' 3FFF::1 ')).toBe(true)
    expect(isDisallowedIpAddress('5F00::1')).toBe(true)
  })
})
