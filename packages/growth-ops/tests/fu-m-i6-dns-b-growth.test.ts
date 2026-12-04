// FU-M-I6-DNS-B-GROWTH 独立验收测试（J2-03，非实现方编写）：growth-ops 的 SSRF 服务接入运营方配置的拒绝网段。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06（SSRF 防护：只允许公网地址，解析后复核）；
// FIX-M-I6-DNS-B 安全审查低级余项（deniedCidrs 只接到了 crm-inquiries，growth-ops 的通用出站校验没有接）。
//
// 规格（实现者照此写）：
//   createSecurityAndObservabilityService({ db, deniedCidrs?: readonly string[] })
//   1. assertSafePublicWebhookOrFetchUrl 与 fetchPublicUrlPinned 的静态检查和解析复核都使用 deniedCidrs：
//      IP 字面量或解析结果落在段内（含 IPv4 段对 ::ffff:、64:ff9b::/96、2002:: 嵌入写法）→ AppError('forbidden')，
//      且 fetchPublicUrlPinned 不得调用 requestImpl。
//   2. 不传或空数组：行为与现在一致（原本放行的公网地址照样放行）。
//   3. deniedCidrs 含非法 CIDR → AppError('invalid_input')，消息不含配置原文；创建时抛或首次调用时抛均可，不得静默放行。
//
// 不做真实 DNS、不访问网络、不连数据库：解析结果与 requestImpl 一律注入。合成夹具，零真实商户或买家信息（J2-08）。

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

// 93.184.216.34 = 0x5d 0xb8 0xd8 0x22
const PUBLIC_V4 = '93.184.216.34'
const OTHER_PUBLIC_V4 = '151.101.1.69'
const V4_CIDR = '93.184.216.0/24'
const PUBLIC_V6 = '2606:4700::1111'
const V6_CIDR = '2606:4700::/32'
const OTHER_PUBLIC_V6 = '2a00:1450:4001:80b::200e'

type Resolver = (hostname: string) => Promise<readonly string[]>
type CreateOpts = Parameters<typeof createSecurityAndObservabilityService>[0] & { deniedCidrs?: readonly string[] }

function svc(deniedCidrs?: readonly string[]) {
  const opts: CreateOpts = { db: {} as unknown as Db }
  if (deniedCidrs !== undefined) opts.deniedCidrs = deniedCidrs
  return createSecurityAndObservabilityService(opts as Parameters<typeof createSecurityAndObservabilityService>[0])
}

class FakeReq extends EventEmitter {
  private readonly onEnd: () => void
  constructor(onEnd: () => void) {
    super()
    this.onEnd = onEnd
  }
  write(): boolean {
    return true
  }
  end(): this {
    queueMicrotask(this.onEnd)
    return this
  }
  destroy(): this {
    return this
  }
}

/** 假 requestImpl：记录调用次数；响应的 remoteAddress 取 options.lookup 给出的第一个地址 */
function fakeRequest() {
  let calls = 0
  const impl = (options: Record<string, unknown>, callback: (res: unknown) => void) => {
    calls += 1
    const req = new FakeReq(() => {
      const lookup = options.lookup as (h: string, o: unknown, cb: (...a: unknown[]) => void) => void
      lookup(String(options.hostname), { all: true }, (_e: unknown, list: unknown) => {
        const first = Array.isArray(list) ? (list[0] as { address: string }).address : String(list)
        const res = Readable.from([Buffer.from('ok')]) as Readable & {
          statusCode: number
          headers: Record<string, string>
          socket: { remoteAddress: string }
        }
        res.statusCode = 200
        res.headers = { 'content-type': 'text/plain' }
        res.socket = { remoteAddress: first }
        callback(res)
      })
    })
    return req
  }
  return { impl, calls: () => calls }
}

async function capture(p: Promise<unknown>): Promise<{ err: unknown; value: unknown }> {
  try {
    return { err: undefined, value: await p }
  } catch (err) {
    return { err, value: undefined }
  }
}

const resolverOf =
  (ips: readonly string[]): Resolver =>
  async () =>
    ips

// ------------------------------------------------------------------ 1. 拒绝网段生效

describe('FU-M-I6-DNS-B-GROWTH · 1 deniedCidrs 拦 IP 字面量（静态检查）', () => {
  const literalCases: Array<[string, string, readonly string[]]> = [
    ['IPv4 字面量落在 IPv4 段', `https://${PUBLIC_V4}/hook`, [V4_CIDR]],
    ['IPv4 映射写法 ::ffff:a.b.c.d', `https://[::ffff:${PUBLIC_V4}]/hook`, [V4_CIDR]],
    ['IPv4 映射十六进制写法 ::ffff:5db8:d822', 'https://[::ffff:5db8:d822]/hook', [V4_CIDR]],
    ['NAT64 64:ff9b::/96 嵌入', 'https://[64:ff9b::5db8:d822]/hook', [V4_CIDR]],
    ['6to4 2002::/16 嵌入', 'https://[2002:5db8:d822::1]/hook', [V4_CIDR]],
    ['IPv6 字面量落在 IPv6 段', `https://[${PUBLIC_V6}]/hook`, [V6_CIDR]],
    ['多个网段时命中第二个', `https://[${PUBLIC_V6}]/hook`, ['198.18.0.0/15', V6_CIDR]],
  ]
  for (const [label, url, cidrs] of literalCases) {
    it(`${label} → assertSafePublicWebhookOrFetchUrl 抛 forbidden，且不调用解析器`, async () => {
      const sec = svc(cidrs)
      let resolverCalls = 0
      const { err, value } = await capture(
        sec.assertSafePublicWebhookOrFetchUrl(url, async () => {
          resolverCalls += 1
          return [OTHER_PUBLIC_V4]
        }),
      )
      expect(value, label).toBeUndefined()
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
      expect(resolverCalls, 'IP 字面量不应走解析').toBe(0)
    })

    it(`${label} → fetchPublicUrlPinned 抛 forbidden，requestImpl 一次都不调用`, async () => {
      const sec = svc(cidrs)
      const fake = fakeRequest()
      const { err } = await capture(sec.fetchPublicUrlPinned(url, { resolveIps: resolverOf([OTHER_PUBLIC_V4]), requestImpl: fake.impl as never }))
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
      expect(fake.calls(), label).toBe(0)
    })
  }

  it('被拦时 ssrfBlockedCount 增加（与其它 SSRF 拦截同口径计数）', async () => {
    const sec = svc([V4_CIDR])
    const before = sec.getObservabilityMetrics().ssrfBlockedCount
    await capture(sec.assertSafePublicWebhookOrFetchUrl(`https://${PUBLIC_V4}/hook`))
    expect(sec.getObservabilityMetrics().ssrfBlockedCount).toBe(before + 1)
  })
})

describe('FU-M-I6-DNS-B-GROWTH · 1 deniedCidrs 拦解析结果（解析复核）', () => {
  const resolvedCases: Array<[string, readonly string[], readonly string[]]> = [
    ['解析出 IPv4 段内地址', [PUBLIC_V4], [V4_CIDR]],
    ['解析结果混有段外与段内地址（任一命中即拒）', [OTHER_PUBLIC_V4, PUBLIC_V4], [V4_CIDR]],
    ['解析出 ::ffff: 映射的段内 IPv4', [`::ffff:${PUBLIC_V4}`], [V4_CIDR]],
    ['解析出 NAT64 嵌入的段内 IPv4', ['64:ff9b::5db8:d822'], [V4_CIDR]],
    ['解析出 6to4 嵌入的段内 IPv4', ['2002:5db8:d822::1'], [V4_CIDR]],
    ['解析出 IPv6 段内地址', [PUBLIC_V6], [V6_CIDR]],
  ]
  for (const [label, ips, cidrs] of resolvedCases) {
    it(`${label} → assertSafePublicWebhookOrFetchUrl 抛 forbidden`, async () => {
      const sec = svc(cidrs)
      const { err, value } = await capture(sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf(ips)))
      expect(value, label).toBeUndefined()
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
    })

    it(`${label} → fetchPublicUrlPinned 抛 forbidden，requestImpl 一次都不调用`, async () => {
      const sec = svc(cidrs)
      const fake = fakeRequest()
      const { err } = await capture(
        sec.fetchPublicUrlPinned('https://api.partner.example/hook', { resolveIps: resolverOf(ips), requestImpl: fake.impl as never }),
      )
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
      expect(fake.calls(), label).toBe(0)
    })
  }

  it('同一被拦请求重放 3 次：每次都拒，requestImpl 始终未调用', async () => {
    const sec = svc([V4_CIDR])
    const fake = fakeRequest()
    for (let i = 0; i < 3; i += 1) {
      const { err } = await capture(
        sec.fetchPublicUrlPinned('https://api.partner.example/hook', { resolveIps: resolverOf([PUBLIC_V4]), requestImpl: fake.impl as never }),
      )
      expect((err as AppError)?.code, `第 ${i + 1} 次`).toBe('forbidden')
    }
    expect(fake.calls()).toBe(0)
  })
})

describe('FU-M-I6-DNS-B-GROWTH · 1 段外地址照常放行（不误拦）', () => {
  it('配置了 IPv4 段：段外 IPv4 字面量、段外解析结果放行', async () => {
    const sec = svc([V4_CIDR])
    await expect(sec.assertSafePublicWebhookOrFetchUrl(`https://${OTHER_PUBLIC_V4}/hook`)).resolves.toMatchObject({ verifiedIps: [OTHER_PUBLIC_V4] })
    await expect(sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf([OTHER_PUBLIC_V4]))).resolves.toMatchObject({
      verifiedIps: [OTHER_PUBLIC_V4],
    })
  })

  it('配置了 IPv4 段：段外的 ::ffff: 映射写法放行', async () => {
    const sec = svc([V4_CIDR])
    const r = await sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf([`::ffff:${OTHER_PUBLIC_V4}`]))
    expect(r.verifiedIps).toHaveLength(1)
  })

  it('配置了 IPv6 段：不误拦无关纯 IPv4 与段外 IPv6', async () => {
    const sec = svc([V6_CIDR])
    await expect(sec.assertSafePublicWebhookOrFetchUrl(`https://${PUBLIC_V4}/hook`)).resolves.toMatchObject({ verifiedIps: [PUBLIC_V4] })
    await expect(sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf([OTHER_PUBLIC_V6]))).resolves.toMatchObject({
      verifiedIps: [OTHER_PUBLIC_V6],
    })
  })

  it('配置了网段：段外地址的 fetchPublicUrlPinned 正常发出并返回', async () => {
    const sec = svc([V4_CIDR])
    const fake = fakeRequest()
    const res = await sec.fetchPublicUrlPinned('https://api.partner.example/hook', {
      resolveIps: resolverOf([OTHER_PUBLIC_V4]),
      requestImpl: fake.impl as never,
    })
    expect(res.status).toBe(200)
    expect(res.connectedIp).toBe(OTHER_PUBLIC_V4)
    expect(fake.calls()).toBe(1)
  })

  it('私网、回环仍被基础规则拦截（拒绝网段是叠加，不是替换）', async () => {
    const sec = svc([V4_CIDR])
    for (const url of ['https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://169.254.169.254/latest']) {
      const { err } = await capture(sec.assertSafePublicWebhookOrFetchUrl(url))
      expect((err as AppError)?.code, url).toBe('forbidden')
    }
  })

  it('配置按实例隔离：带拒绝网段的实例不影响另一个不带配置的实例', async () => {
    const strict = svc([V4_CIDR])
    const plain = svc()
    const { err } = await capture(strict.assertSafePublicWebhookOrFetchUrl(`https://${PUBLIC_V4}/hook`))
    expect((err as AppError)?.code).toBe('forbidden')
    await expect(plain.assertSafePublicWebhookOrFetchUrl(`https://${PUBLIC_V4}/hook`)).resolves.toMatchObject({ verifiedIps: [PUBLIC_V4] })
  })
})

// ------------------------------------------------------------------ 2. 不配置时行为不变

describe('FU-M-I6-DNS-B-GROWTH · 2 不传或空数组：行为与原来一致', () => {
  for (const [label, cidrs] of [
    ['不传 deniedCidrs', undefined],
    ['deniedCidrs 为空数组', [] as readonly string[]],
  ] as const) {
    it(`${label}：公网 IPv4 字面量、IPv6 字面量、主机名解析结果放行`, async () => {
      const sec = svc(cidrs)
      await expect(sec.assertSafePublicWebhookOrFetchUrl(`https://${PUBLIC_V4}/hook`)).resolves.toMatchObject({ verifiedIps: [PUBLIC_V4] })
      await expect(sec.assertSafePublicWebhookOrFetchUrl(`https://[${PUBLIC_V6}]/hook`)).resolves.toMatchObject({ verifiedIps: [PUBLIC_V6] })
      await expect(sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf([PUBLIC_V4]))).resolves.toMatchObject({
        verifiedIps: [PUBLIC_V4],
      })
    })

    it(`${label}：fetchPublicUrlPinned 正常发出`, async () => {
      const sec = svc(cidrs)
      const fake = fakeRequest()
      const res = await sec.fetchPublicUrlPinned('https://api.partner.example/hook', { resolveIps: resolverOf([PUBLIC_V4]), requestImpl: fake.impl as never })
      expect(res.status).toBe(200)
      expect(fake.calls()).toBe(1)
    })

    it(`${label}：私网仍被拦`, async () => {
      const sec = svc(cidrs)
      const { err } = await capture(sec.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf(['10.1.2.3'])))
      expect((err as AppError)?.code).toBe('forbidden')
    })
  }
})

// ------------------------------------------------------------------ 3. 非法配置 fail-closed

describe('FU-M-I6-DNS-B-GROWTH · 3 非法 CIDR：invalid_input，不回显配置原文，不得静默放行', () => {
  const MARK = 'cfgleakmark'
  const badConfigs: Array<[string, readonly string[], string]> = [
    ['前缀超过 32', ['10.0.0.0/33'], '10.0.0.0/33'],
    ['IPv6 前缀超过 128', ['2001:db8::/129'], '2001:db8::/129'],
    ['不是 CIDR 的文本', [`${MARK}-not-a-cidr`], MARK],
    ['缺前缀长度', ['93.184.216.0'], '93.184.216.0'],
    ['合法与非法混在一起', [V4_CIDR, `${MARK}/24`], MARK],
  ]

  for (const [label, cidrs, leak] of badConfigs) {
    it(`${label} → 创建时或首次调用时抛 invalid_input；消息不含配置原文；不发请求`, async () => {
      let createErr: unknown
      let sec: ReturnType<typeof svc> | undefined
      try {
        sec = svc(cidrs)
      } catch (err) {
        createErr = err
      }
      if (createErr !== undefined) {
        expect(createErr, label).toBeInstanceOf(AppError)
        expect((createErr as AppError).code, label).toBe('invalid_input')
        expect((createErr as AppError).message, label).not.toContain(leak)
        return
      }
      // 创建没抛：首次调用必须抛 invalid_input（对一个本应放行的段外公网地址也一样，不得静默放行）
      const s = sec as ReturnType<typeof svc>
      const first = await capture(s.assertSafePublicWebhookOrFetchUrl(`https://${OTHER_PUBLIC_V4}/hook`))
      expect(first.value, `${label}：不得静默放行`).toBeUndefined()
      expect(first.err, label).toBeInstanceOf(AppError)
      expect((first.err as AppError).code, label).toBe('invalid_input')
      expect((first.err as AppError).message, label).not.toContain(leak)

      const viaHost = await capture(s.assertSafePublicWebhookOrFetchUrl('https://api.partner.example/hook', resolverOf([OTHER_PUBLIC_V4])))
      expect((viaHost.err as AppError)?.code, `${label}：主机名路径`).toBe('invalid_input')

      const fake = fakeRequest()
      const fetched = await capture(
        s.fetchPublicUrlPinned('https://api.partner.example/hook', { resolveIps: resolverOf([OTHER_PUBLIC_V4]), requestImpl: fake.impl as never }),
      )
      expect((fetched.err as AppError)?.code, `${label}：fetchPublicUrlPinned`).toBe('invalid_input')
      expect((fetched.err as AppError).message).not.toContain(leak)
      expect(fake.calls(), `${label}：不得发请求`).toBe(0)
    })
  }
})
