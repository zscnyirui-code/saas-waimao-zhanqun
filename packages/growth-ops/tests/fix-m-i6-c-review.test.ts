// FIX-M-I6-C 安全预审后的变异测试（J2-03，非实现方编写）：fetchPublicUrlPinned 的 connectedIp 来源与参数校验。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 B′ 节：
//   - connectedIp 在收到响应时立即从 res.socket.remoteAddress 读取，读不到或不在 verifiedIps 内一律失败关闭（AppError('forbidden')），
//     不再回退到 verifiedIps[0]；
//   - timeoutMs、maxResponseBytes 必须是正的有限整数，否则抛 AppError('invalid_input')。
// 假 requestImpl（node:events / node:stream），注入解析结果，不做真实 DNS、不访问网络、不连数据库。

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const PUBLIC_V4 = '93.184.216.34'
const PUBLIC_V4_B = '151.101.1.69'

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

/** socket 形状由用例决定：undefined 表示响应上没有 socket */
function fakeRequestImpl(socket: { remoteAddress?: string } | undefined) {
  let calls = 0
  const impl = (_options: Record<string, unknown>, callback?: (res: Readable) => void) => {
    calls += 1
    const req = new FakeReq(() => {
      const res = Readable.from([Buffer.from('payload-from-unknown-peer')]) as Readable & {
        statusCode: number
        headers: Record<string, string>
        socket?: { remoteAddress?: string }
      }
      res.statusCode = 200
      res.headers = { 'content-type': 'text/plain' }
      if (socket !== undefined) res.socket = socket
      req.emit('response', res)
      callback?.(res)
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

describe('FIX-M-I6-C 复审 B′ · connectedIp 只认实际连接地址，读不到或不在校验结果内失败关闭', () => {
  const cases: Array<[string, { remoteAddress?: string } | undefined]> = [
    ['res.socket 没有 remoteAddress', {}],
    ['res.socket.remoteAddress 为空字符串', { remoteAddress: '' }],
    ['响应上没有 socket', undefined],
    ['remoteAddress 是回环 127.0.0.1（不在 verifiedIps）', { remoteAddress: '127.0.0.1' }],
    ['remoteAddress 是私网 10.0.0.5（不在 verifiedIps）', { remoteAddress: '10.0.0.5' }],
    ['remoteAddress 是另一个公网地址（不在 verifiedIps）', { remoteAddress: PUBLIC_V4_B }],
  ]
  for (const [label, socket] of cases) {
    it(`${label} → AppError(forbidden)，不返回响应内容`, async () => {
      const sec = svc()
      const fake = fakeRequestImpl(socket)
      const { err, value } = await capture(pinned(sec)('https://api.example.com/hook', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl }))
      expect(value, label).toBeUndefined()
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')
    })
  }

  it('对照：remoteAddress 属于 verifiedIps 时正常返回，connectedIp 就是它', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4_B })
    const res = await pinned(sec)('https://api.example.com/hook', { resolveIps: async () => [PUBLIC_V4, PUBLIC_V4_B], requestImpl: fake.impl })
    expect(res.connectedIp).toBe(PUBLIC_V4_B)
    expect(res.status).toBe(200)
  })

  it('同一请求重放 3 次、每次 remoteAddress 都不在校验结果内：每次都拒', async () => {
    const sec = svc()
    for (let i = 0; i < 3; i += 1) {
      const fake = fakeRequestImpl({ remoteAddress: '169.254.169.254' })
      const { err } = await capture(pinned(sec)('https://api.example.com/hook', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl }))
      expect((err as AppError)?.code, `第 ${i + 1} 次`).toBe('forbidden')
    }
  })
})

describe('FIX-M-I6-C 复审 B′ · timeoutMs、maxResponseBytes 必须是正的有限整数', () => {
  const BAD: Array<[string, number]> = [
    ['NaN', Number.NaN],
    ['0', 0],
    ['负数 -1', -1],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['非整数 1.5', 1.5],
  ]
  for (const field of ['timeoutMs', 'maxResponseBytes']) {
    for (const [label, v] of BAD) {
      it(`${field} = ${label} → AppError(invalid_input)`, async () => {
        const sec = svc()
        const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4 })
        const { err, value } = await capture(
          pinned(sec)('https://api.example.com/hook', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl, [field]: v }),
        )
        expect(value).toBeUndefined()
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
      })
    }
  }

  it('对照：timeoutMs=1000、maxResponseBytes=1024 正常返回', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ remoteAddress: PUBLIC_V4 })
    const res = await pinned(sec)('https://api.example.com/hook', {
      resolveIps: async () => [PUBLIC_V4],
      requestImpl: fake.impl,
      timeoutMs: 1000,
      maxResponseBytes: 1024,
    })
    expect(res.connectedIp).toBe(PUBLIC_V4)
  })
})
