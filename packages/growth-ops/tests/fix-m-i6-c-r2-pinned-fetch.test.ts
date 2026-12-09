// FIX-M-I6-C-R2 独立验收测试（J2-03，非实现方编写）：fetchPublicUrlPinned F6–F7 修复验收。
// 依据：docs/engineering/reviews/FIX-M-I6-C-cross-review.md 发现清单 F6–F7：
//   - F6（中）：remoteAddress 与 verifiedIps 比对须做 IPv4/IPv6 16 字节规范化，合法公网 ::ffff: 映射字面量、
//     双栈映射地址及非压缩/大写公网 IPv6 必须放行返回 200；不在 verifiedIps 中的公网/私网地址必须抛 forbidden；
//   - F7（低）：(a) timeoutMs/maxResponseBytes 校验须早于 DNS 解析（resolveIps 零调用）；
//     (b) 公网 FQDN 尾点不得带入 TLS SNI options.servername；
//     (c) remoteAddress 校验失败调用 res.destroy() 时即使同步触发 r.emit('error')，Promise 仍干净 reject 为 AppError('forbidden')。
// 纯内存假 requestImpl 与注入 resolveIps，不做真实 DNS、不访问网络、不连数据库。

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const PUBLIC_V4 = '93.184.216.34'
const PUBLIC_V4_MAPPED = '::ffff:93.184.216.34'
const PUBLIC_V6_COMPRESSED = '2606:2800:220:1:248:1893:25c8:1946'
const PUBLIC_V6_EXPANDED_UPPER = '2606:2800:0220:0001:0248:1893:25C8:1946'

// biome-ignore lint/suspicious/noExplicitAny: 假 requestImpl 需捕获任意 options 形状
type AnyOptions = Record<string, any>

type PinnedFetch = (
  url: string,
  init?: Record<string, unknown>,
) => Promise<{ status: number; headers: Record<string, string>; body: Uint8Array; connectedIp: string }>

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

function pinned(sec: ReturnType<typeof svc>): PinnedFetch {
  const fn = (sec as unknown as { fetchPublicUrlPinned?: PinnedFetch }).fetchPublicUrlPinned
  if (typeof fn !== 'function') throw new TypeError('fetchPublicUrlPinned 未实现')
  return fn.bind(sec)
}

class FakeReq extends EventEmitter {
  destroyed = false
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
  setTimeout(): this {
    return this
  }
  destroy(): this {
    this.destroyed = true
    return this
  }
}

interface FakeResConfig {
  remoteAddress?: string
  status?: number
  body?: string
  syncErrorOnDestroy?: boolean
}

function fakeRequestImpl(cfg: FakeResConfig) {
  const capturedOptions: AnyOptions[] = []
  let destroyEmitThrew = false
  const impl = (options: AnyOptions, callback?: (res: Readable) => void) => {
    capturedOptions.push(options)
    const req = new FakeReq(() => {
      const res = Readable.from([Buffer.from(cfg.body ?? 'ok')]) as Readable & {
        statusCode: number
        headers: Record<string, string>
        socket: { remoteAddress?: string }
      }
      res.statusCode = cfg.status ?? 200
      res.headers = { 'content-type': 'text/plain' }
      res.socket = { remoteAddress: cfg.remoteAddress }
      if (cfg.syncErrorOnDestroy) {
        res.destroy = ((_err?: Error) => {
          try {
            res.emit('error', new Error('destroyed'))
          } catch (e) {
            destroyEmitThrew = true
            throw e
          }
          return res
        }) as typeof res.destroy
      }
      req.emit('response', res)
      callback?.(res)
    })
    return req
  }
  return { impl, capturedOptions, didDestroyEmitThrow: () => destroyEmitThrew }
}

async function capture(p: Promise<unknown>): Promise<{ err: unknown; value: unknown }> {
  try {
    return { err: undefined, value: await p }
  } catch (err) {
    return { err, value: undefined }
  }
}

describe('FIX-M-I6-C-R2 · F6 IPv4/IPv6 16 字节规范化比对', () => {
  it('(a1) 合法公网映射字面量 https://[::ffff:93.184.216.34]/ok，remoteAddress 为 ::ffff:93.184.216.34 应返回 200', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4_MAPPED, body: 'ok-a1' })
    const res = await pinned(sec)(`https://[${PUBLIC_V4_MAPPED}]/ok`, { requestImpl: fake.impl })
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(res.body)).toBe('ok-a1')
  })

  it('(a2) 合法公网映射字面量 https://[::ffff:93.184.216.34]/ok，remoteAddress 为 93.184.216.34 应返回 200', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4, body: 'ok-a2' })
    const res = await pinned(sec)(`https://[${PUBLIC_V4_MAPPED}]/ok`, { requestImpl: fake.impl })
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(res.body)).toBe('ok-a2')
  })

  it('(b1) 公网域名 resolveIps 返回 ::ffff:93.184.216.34，remoteAddress 为 93.184.216.34 应返回 200', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4, body: 'ok-b1' })
    const res = await pinned(sec)('https://api.example.com/ok', {
      resolveIps: async () => [PUBLIC_V4_MAPPED],
      requestImpl: fake.impl,
    })
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(res.body)).toBe('ok-b1')
  })

  it('(b2) 公网域名 resolveIps 返回 93.184.216.34，remoteAddress 为 ::ffff:93.184.216.34 应返回 200', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4_MAPPED, body: 'ok-b2' })
    const res = await pinned(sec)('https://api.example.com/ok', {
      resolveIps: async () => [PUBLIC_V4],
      requestImpl: fake.impl,
    })
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(res.body)).toBe('ok-b2')
  })

  it('(c) 公网域名 resolveIps 返回非压缩大写 IPv6，remoteAddress 为压缩小写 IPv6 应返回 200', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V6_COMPRESSED, body: 'ok-c' })
    const res = await pinned(sec)('https://api.example.com/ok', {
      resolveIps: async () => [PUBLIC_V6_EXPANDED_UPPER],
      requestImpl: fake.impl,
    })
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(res.body)).toBe('ok-c')
  })

  const badRemotes: Array<[string, string]> = [
    ['未在 verifiedIps 中的其他公网 IP 1.1.1.1', '1.1.1.1'],
    ['私网映射回环 ::ffff:127.0.0.1', '::ffff:127.0.0.1'],
    ['云元数据私网 169.254.169.254', '169.254.169.254'],
  ]
  for (const [label, remoteAddress] of badRemotes) {
    it(`(d) 反例：${label} 必须抛 AppError(forbidden)`, async () => {
      const sec = svc()
      const fake = fakeRequestImpl({ remoteAddress })
      const { err, value } = await capture(
        pinned(sec)('https://api.example.com/ok', {
          resolveIps: async () => [PUBLIC_V4, PUBLIC_V6_COMPRESSED],
          requestImpl: fake.impl,
        }),
      )
      expect(value, label).toBeUndefined()
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
    })
  }
})

describe('FIX-M-I6-C-R2 · F7 参数校验顺序、SNI 尾点与错误监听', () => {
  it('(a1) 非法 timeoutMs: 0 抛 invalid_input 且 resolveIps 零次调用', async () => {
    const sec = svc()
    let dnsCalls = 0
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4 })
    const { err } = await capture(
      pinned(sec)('https://api.example.com/hook', {
        timeoutMs: 0,
        resolveIps: async () => {
          dnsCalls += 1
          return [PUBLIC_V4]
        },
        requestImpl: fake.impl,
      }),
    )
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('invalid_input')
    expect(dnsCalls).toBe(0)
  })

  it('(a2) 非法 maxResponseBytes: -1 抛 invalid_input 且 resolveIps 零次调用', async () => {
    const sec = svc()
    let dnsCalls = 0
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4 })
    const { err } = await capture(
      pinned(sec)('https://api.example.com/hook', {
        maxResponseBytes: -1,
        resolveIps: async () => {
          dnsCalls += 1
          return [PUBLIC_V4]
        },
        requestImpl: fake.impl,
      }),
    )
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('invalid_input')
    expect(dnsCalls).toBe(0)
  })

  it('(b) 公网 FQDN 带尾点 https://api.example.com./hook 时，options.servername 不得带尾点', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4 })
    const res = await pinned(sec)('https://api.example.com./hook', {
      resolveIps: async () => [PUBLIC_V4],
      requestImpl: fake.impl,
    })
    expect(res.status).toBe(200)
    expect(fake.capturedOptions).toHaveLength(1)
    expect(fake.capturedOptions[0]?.servername).toBe('api.example.com')
  })

  it('(c) remoteAddress 校验失败时 res.destroy() 同步触发 error 事件，Promise 仍干净 reject 为 AppError(forbidden)', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: '127.0.0.1', syncErrorOnDestroy: true })
    const { err, value } = await capture(
      pinned(sec)('https://api.example.com/hook', {
        resolveIps: async () => [PUBLIC_V4],
        requestImpl: fake.impl,
      }),
    )
    expect(value).toBeUndefined()
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('forbidden')
    expect(fake.didDestroyEmitThrow(), 'res.destroy() 触发 error 时响应流必须已挂载 error 监听器').toBe(false)
  })
})
