// FIX-M-I6-DNS-B 独立验收测试（J2-03）：
// 1. 自定义 NAT64 前缀可配置拒绝（在默认 64:ff9b::/96 与 64:ff9b:1::/48 之外）
// 2. normalizeTlsServername 剥离 FQDN 结尾点、小写化、去除 IPv6 方括号
// 3. assertValidOutboundWebhookTarget 强制 pinnedIps 非空且全部公网、拒绝自定义 NAT64 前缀、
//    返回剥离结尾点的 servername 并固定 redirect: 'error'（禁止自动跟随 3xx）

import { describe, expect, it } from 'vitest'
import {
  assertResolvedIpsPublic,
  assertStaticallyPublicUrl,
  assertValidOutboundWebhookTarget,
  isDisallowedIpAddress,
  normalizeTlsServername,
  type OutboundWebhookSender,
} from '../src/index.ts'

describe('FIX-M-I6-DNS-B · NAT64 自定义前缀可配置拒绝', () => {
  it('默认仍放行公网 IPv6 与嵌入公网 IPv4 的 64:ff9b::/96，拦截私网与本地 64:ff9b:1::/48', () => {
    expect(isDisallowedIpAddress('2001:4860:4860::8888')).toBe(false)
    expect(isDisallowedIpAddress('64:ff9b::8.8.8.8')).toBe(false)
    expect(isDisallowedIpAddress('64:ff9b::127.0.0.1')).toBe(true)
    expect(isDisallowedIpAddress('64:ff9b::169.254.169.254')).toBe(true)
    expect(isDisallowedIpAddress('64:ff9b:1::8.8.8.8')).toBe(true)
  })

  it('配置自定义 NAT64 前缀后，命中前缀的 IPv6 地址一律拒绝，前缀外地址仍放行', () => {
    const opts = { nat64Prefixes: ['2001:67c:2b0::/96', '2606:4700:64::/48'] }
    expect(isDisallowedIpAddress('2001:67c:2b0::8.8.8.8', opts)).toBe(true)
    expect(isDisallowedIpAddress('2001:67c:2b0::1', opts)).toBe(true)
    expect(isDisallowedIpAddress('2606:4700:64:1::1234', opts)).toBe(true)
    // 前缀外邻近地址仍为公网
    expect(isDisallowedIpAddress('2001:67c:2b1::1', opts)).toBe(false)
    expect(isDisallowedIpAddress('2606:4700:65::1', opts)).toBe(false)
    expect(isDisallowedIpAddress('8.8.8.8', opts)).toBe(false)
  })

  it('非法自定义 NAT64 前缀配置按 fail-closed 拒绝（isDisallowedIpAddress 返回 true）', () => {
    expect(isDisallowedIpAddress('2606:4700::1111', { nat64Prefixes: ['not-a-cidr'] })).toBe(true)
    expect(isDisallowedIpAddress('2606:4700::1111', { nat64Prefixes: ['2001:67c:2b0::/129'] })).toBe(true)
    expect(isDisallowedIpAddress('2606:4700::1111', { nat64Prefixes: ['2001:67c:2b0::/-1'] })).toBe(true)
    expect(isDisallowedIpAddress('2606:4700::1111', { nat64Prefixes: ['10.0.0.0/8'] })).toBe(true)
  })

  it('assertResolvedIpsPublic 与 assertStaticallyPublicUrl 透传自定义 NAT64 前缀并抛 forbidden', () => {
    const opts = { nat64Prefixes: ['2001:67c:2b0::/96'] }
    expect(() => assertResolvedIpsPublic('hook.example.com', ['2001:67c:2b0::8.8.8.8'], opts)).toThrow(/SSRF/)
    expect(() => assertResolvedIpsPublic('hook.example.com', ['8.8.8.8', '2001:67c:2b0::1'], opts)).toThrow(/SSRF/)
    expect(() => assertResolvedIpsPublic('hook.example.com', ['2606:4700::1111'], opts)).not.toThrow()
    expect(() => assertStaticallyPublicUrl('https://[2001:67c:2b0::8.8.8.8]/hook', { protocols: ['https:'], ...opts })).toThrow(/SSRF/)
    expect(() => assertStaticallyPublicUrl('https://[2606:4700::1111]/hook', { protocols: ['https:'], ...opts })).not.toThrow()
  })
})

describe('FIX-M-I6-DNS-B · TLS SNI 规范化与 OutboundWebhookSender 契约校验', () => {
  it('normalizeTlsServername 剥离 FQDN 结尾点、转小写、去 IPv6 方括号', () => {
    expect(normalizeTlsServername('Hook.Example.COM.')).toBe('hook.example.com')
    expect(normalizeTlsServername('hook.example.com...')).toBe('hook.example.com')
    expect(normalizeTlsServername('[2606:4700::1111]')).toBe('2606:4700::1111')
    expect(normalizeTlsServername('api.example.com')).toBe('api.example.com')
  })

  it('assertValidOutboundWebhookTarget 返回规范化 href、剥离结尾点后的 servername、固定 pinnedIps 与 redirect=error', () => {
    const verified = assertValidOutboundWebhookTarget('https://Hooks.Example.COM./crm/events', {
      href: 'https://hooks.example.com./crm/events',
      pinnedIps: ['93.184.216.34'],
    })
    expect(verified).toEqual({
      href: 'https://hooks.example.com./crm/events',
      servername: 'hooks.example.com',
      pinnedIps: ['93.184.216.34'],
      redirect: 'error',
    })
  })

  it('assertValidOutboundWebhookTarget 拒绝空 pinnedIps、私网 IP、自定义 NAT64 IP 与非 https 协议', () => {
    expect(() =>
      assertValidOutboundWebhookTarget('https://hooks.example.com/events', {
        href: 'https://hooks.example.com/events',
        pinnedIps: [],
      }),
    ).toThrow(/SSRF/)
    expect(() =>
      assertValidOutboundWebhookTarget('https://hooks.example.com/events', {
        href: 'https://hooks.example.com/events',
        pinnedIps: ['127.0.0.1'],
      }),
    ).toThrow(/SSRF/)
    expect(() =>
      assertValidOutboundWebhookTarget(
        'https://hooks.example.com/events',
        {
          href: 'https://hooks.example.com/events',
          pinnedIps: ['2001:67c:2b0::8.8.8.8'],
        },
        { nat64Prefixes: ['2001:67c:2b0::/96'] },
      ),
    ).toThrow(/SSRF/)
    expect(() =>
      assertValidOutboundWebhookTarget('http://hooks.example.com/events', {
        href: 'http://hooks.example.com/events',
        pinnedIps: ['93.184.216.34'],
      }),
    ).toThrow(/SSRF/)
  })

  it('OutboundWebhookSender 类型契约兼容 redirect=error 与 pinnedIps 目标', async () => {
    const calls: Array<{ servername: string; pinnedIps: readonly string[]; redirect?: string }> = []
    const sender: OutboundWebhookSender = async (url, _body, _sig, target, options) => {
      const checked = assertValidOutboundWebhookTarget(url, target)
      calls.push({ servername: checked.servername, pinnedIps: checked.pinnedIps, redirect: options?.redirect ?? checked.redirect })
      return { status: 200 }
    }
    const res = await sender('https://Hook.Example.COM./cb', '{}', 'sha256=deadbeef', {
      href: 'https://hook.example.com./cb',
      pinnedIps: ['93.184.216.34'],
    })
    expect(res.status).toBe(200)
    expect(calls).toEqual([{ servername: 'hook.example.com', pinnedIps: ['93.184.216.34'], redirect: 'error' }])
  })
})
