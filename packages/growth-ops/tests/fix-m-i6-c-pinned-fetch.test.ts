// FIX-M-I6-C 独立验收测试（J2-03，非实现方编写）：固定 IP 的出站请求 fetchPublicUrlPinned（防 DNS 重绑定），
// 以及 inspectUntrustedUploadInSandbox 接入压缩流检查。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A.5、B 节；来源为 M-I6 交叉评审第 6 节
// “函数返回 verifiedIps，但没有按这些 IP 固定连接的 fetch，防不住 DNS 重绑定”。
// 约定：校验失败抛 AppError('forbidden') 且 ssrfBlockedCount +1，并且根本不调用 requestImpl；
// requestImpl 形状同 node:https.request(options, callback)，测试用假实现捕获 options、调用 options.lookup 取得连接 IP。
// 解析结果一律注入（93.184.216.34 等公网样例），不做真实 DNS、不访问真实网络、不连数据库。

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { deflateSync } from 'node:zlib'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const PUBLIC_V4 = '93.184.216.34'
const PUBLIC_V4_B = '151.101.1.69'
const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946'

type Resolver = (hostname: string) => Promise<readonly string[]>
// biome-ignore lint/suspicious/noExplicitAny: 假 requestImpl 需接住实现传入的任意 options 形状
type AnyOptions = Record<string, any>

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

type PinnedFetch = (
  url: string,
  init?: Record<string, unknown>,
) => Promise<{ status: number; headers: Record<string, string>; body: Uint8Array; connectedIp: string }>
function pinned(sec: ReturnType<typeof svc>): PinnedFetch {
  const fn = (sec as unknown as { fetchPublicUrlPinned?: PinnedFetch }).fetchPublicUrlPinned
  if (typeof fn !== 'function') throw new TypeError('fetchPublicUrlPinned 未实现')
  return fn.bind(sec)
}

/** 调用实现给出的 lookup，兼容 all:true（数组）与单地址两种回调形状，返回全部地址 */
function callLookup(options: AnyOptions, hostname: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const lookup = options.lookup
    if (typeof lookup !== 'function') {
      reject(new Error('options.lookup 不是函数'))
      return
    }
    lookup(hostname, { all: true }, (err: Error | null, address: unknown, family?: number) => {
      if (err) return reject(err)
      if (Array.isArray(address)) return resolve(address.map((a: { address: string } | string) => (typeof a === 'string' ? a : a.address)))
      void family
      resolve([String(address)])
    })
  })
}

interface FakeResponse {
  status: number
  headers?: Record<string, string>
  body?: Uint8Array | string
  /** 不响应（用于超时） */
  hang?: boolean
}

interface FakeRecord {
  options: AnyOptions
  connectIps: string[]
  written: Uint8Array[]
  req: FakeReq
  res?: Readable
}

class FakeReq extends EventEmitter {
  destroyed = false
  ended = false
  written: Uint8Array[] = []
  private timer?: ReturnType<typeof setTimeout>
  private readonly onEnd: () => void
  constructor(onEnd: () => void) {
    super()
    this.onEnd = onEnd
  }
  write(chunk: string | Uint8Array, ..._rest: unknown[]): boolean {
    this.written.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    return true
  }
  end(chunk?: unknown, ..._rest: unknown[]): this {
    if (chunk && (typeof chunk === 'string' || chunk instanceof Uint8Array)) this.write(chunk)
    this.ended = true
    queueMicrotask(this.onEnd)
    return this
  }
  setTimeout(ms: number, cb?: () => void): this {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.emit('timeout')
      cb?.()
    }, ms)
    return this
  }
  setHeader(): void {}
  flushHeaders(): void {}
  abort(): void {
    this.destroy()
  }
  destroy(err?: Error): this {
    if (this.destroyed) return this
    this.destroyed = true
    if (this.timer) clearTimeout(this.timer)
    queueMicrotask(() => {
      if (err) this.emit('error', err)
      this.emit('close')
    })
    return this
  }
}

function fakeRequestImpl(response: FakeResponse | ((n: number) => FakeResponse)) {
  const records: FakeRecord[] = []
  const impl = (options: AnyOptions, callback?: (res: Readable) => void) => {
    const record = { options, connectIps: [] as string[], written: [] as Uint8Array[] } as unknown as FakeRecord
    const req = new FakeReq(async () => {
      record.written = req.written
      const spec = typeof response === 'function' ? response(records.length) : response
      try {
        const host = String(options.hostname ?? options.host)
        // 已经是 IP 字面量时实现可能不给 lookup：此时直接连 hostname
        const ips = typeof options.lookup === 'function' ? await callLookup(options, host) : [host]
        record.connectIps = ips
      } catch (err) {
        req.destroy(err as Error)
        return
      }
      if (spec.hang) return
      const bodyBytes = typeof spec.body === 'string' ? new TextEncoder().encode(spec.body) : (spec.body ?? new Uint8Array())
      const chunks: Uint8Array[] = []
      for (let i = 0; i < bodyBytes.byteLength; i += 256) chunks.push(bodyBytes.subarray(i, i + 256))
      const res = Readable.from(
        chunks.map((c) => Buffer.from(c)),
        { objectMode: false },
      ) as Readable & {
        statusCode: number
        headers: Record<string, string>
        socket: { remoteAddress: string }
      }
      res.statusCode = spec.status
      res.headers = Object.fromEntries(Object.entries(spec.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
      res.socket = { remoteAddress: record.connectIps[0] as string }
      record.res = res
      ;(req as unknown as { socket: unknown }).socket = res.socket
      req.emit('response', res)
      callback?.(res)
    })
    record.req = req
    records.push(record)
    return req
  }
  return { impl, records }
}

function counter(seq: Array<readonly string[]>) {
  let calls = 0
  const resolver: Resolver = async () => {
    const r = seq[Math.min(calls, seq.length - 1)] as readonly string[]
    calls += 1
    return r
  }
  return { resolver, calls: () => calls }
}

async function expectBlocked(url: string, resolver: Resolver, label: string) {
  const sec = svc()
  const fake = fakeRequestImpl({ status: 200, body: 'ok' })
  const before = sec.getObservabilityMetrics().ssrfBlockedCount
  let caught: unknown
  try {
    await pinned(sec)(url, { resolveIps: resolver, requestImpl: fake.impl })
  } catch (err) {
    caught = err
  }
  expect(caught, `${label} 应被拦截`).toBeInstanceOf(AppError)
  expect((caught as AppError).code, `${label} 错误码`).toBe('forbidden')
  expect(sec.getObservabilityMetrics().ssrfBlockedCount, `${label} 计数`).toBe(before + 1)
  expect(fake.records, `${label} 不应发起请求`).toHaveLength(0)
}

function headerValues(headers: unknown, name: string): string[] {
  const out: string[] = []
  if (!headers || typeof headers !== 'object') return out
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === name) out.push(Array.isArray(v) ? v.join(',') : String(v))
  }
  return out
}

const dec = (b: Uint8Array) => new TextDecoder().decode(b)

describe('FIX-M-I6-C · B1 先做 SSRF 校验，失败抛 forbidden、计数、不发请求', () => {
  const pub: Resolver = async () => [PUBLIC_V4]
  it('http:// 被拒', () => expectBlocked('http://api.example.com/hook', pub, 'http'))
  it('IP 字面量回环 127.0.0.1 被拒', () => expectBlocked('https://127.0.0.1/hook', pub, '127.0.0.1'))
  it('IP 字面量私网 10.0.0.5 被拒', () => expectBlocked('https://10.0.0.5/hook', pub, '10.0.0.5'))
  it('云元数据 169.254.169.254 被拒', () => expectBlocked('https://169.254.169.254/latest/meta-data/', pub, 'metadata'))
  it('localhost 被拒', () => expectBlocked('https://localhost/hook', pub, 'localhost'))
  it('主机名解析出私网 IP 被拒', () => expectBlocked('https://api.example.com/hook', async () => ['10.0.0.5'], '解析私网'))
  it('解析结果中混有一个私网 IP 也被拒', () => expectBlocked('https://api.example.com/hook', async () => [PUBLIC_V4, '192.168.1.10'], '混合'))
  it('DNS 解析失败被拒', () =>
    expectBlocked(
      'https://api.example.com/hook',
      async () => {
        throw new Error('ENOTFOUND')
      },
      'DNS 失败',
    ))
})

describe('FIX-M-I6-C · B2 建连只用校验过的 IP（防 DNS 重绑定）', () => {
  it('lookup 只返回第一次校验的公网 IP；resolveIps 只调用一次，第二次的 127.0.0.1 永远用不上', async () => {
    const sec = svc()
    const dns = counter([[PUBLIC_V4], ['127.0.0.1']])
    const fake = fakeRequestImpl({ status: 200, body: 'pong' })
    const res = await pinned(sec)('https://api.example.com/hook', { resolveIps: dns.resolver, requestImpl: fake.impl })
    expect(fake.records).toHaveLength(1)
    const rec = fake.records[0] as FakeRecord
    expect(typeof rec.options.lookup).toBe('function')
    expect(rec.connectIps).toEqual([PUBLIC_V4])
    // 再调一次 lookup（模拟重连），仍只给出已校验地址，且不触发新的解析
    expect(await callLookup(rec.options, 'api.example.com')).toEqual([PUBLIC_V4])
    expect(dns.calls()).toBe(1)
    expect(res.connectedIp).toBe(PUBLIC_V4)
    expect(res.status).toBe(200)
    expect(dec(res.body)).toBe('pong')
  })

  it('lookup 被问到别的主机名也不另解析，只给 verifiedIps 中的地址', async () => {
    const sec = svc()
    const dns = counter([[PUBLIC_V4], ['127.0.0.1']])
    const fake = fakeRequestImpl({ status: 204 })
    await pinned(sec)('https://api.example.com/', { resolveIps: dns.resolver, requestImpl: fake.impl })
    const addrs = await callLookup((fake.records[0] as FakeRecord).options, 'evil.attacker.test')
    for (const a of addrs) expect([PUBLIC_V4]).toContain(a)
    expect(dns.calls()).toBe(1)
  })

  it('解析出多个公网 IP：lookup 结果与 connectedIp 都属于 verifiedIps', async () => {
    const sec = svc()
    const verified = [PUBLIC_V4, PUBLIC_V4_B, PUBLIC_V6]
    const fake = fakeRequestImpl({ status: 200, body: 'x' })
    const res = await pinned(sec)('https://cdn.example.com/a', { resolveIps: async () => verified, requestImpl: fake.impl })
    const rec = fake.records[0] as FakeRecord
    expect(rec.connectIps.length).toBeGreaterThan(0)
    for (const ip of rec.connectIps) expect(verified).toContain(ip)
    expect(verified).toContain(res.connectedIp)
  })

  it('URL 是公网 IP 字面量时直接连该 IP，不调用 resolveIps', async () => {
    const sec = svc()
    const dns = counter([['127.0.0.1']])
    const fake = fakeRequestImpl({ status: 200, body: 'lit' })
    const res = await pinned(sec)(`https://${PUBLIC_V4}/x`, { resolveIps: dns.resolver, requestImpl: fake.impl })
    expect(dns.calls()).toBe(0)
    expect((fake.records[0] as FakeRecord).connectIps).toEqual([PUBLIC_V4])
    expect(res.connectedIp).toBe(PUBLIC_V4)
  })

  it('hostname 与 servername（SNI）保持原主机名，Host 头为原主机名，不关闭证书校验', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, body: 'ok' })
    await pinned(sec)('https://api.example.com/hook?x=1', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl })
    const o = (fake.records[0] as FakeRecord).options
    expect(o.hostname).toBe('api.example.com')
    expect(o.servername).toBe('api.example.com')
    expect(headerValues(o.headers, 'host')).toEqual(['api.example.com'])
    expect(o.rejectUnauthorized).not.toBe(false)
  })

  it('非默认端口：Host 头含端口（api.example.com:8443）', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, body: 'ok' })
    await pinned(sec)('https://api.example.com:8443/hook', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl })
    const o = (fake.records[0] as FakeRecord).options
    expect(o.hostname).toBe('api.example.com')
    expect(o.servername).toBe('api.example.com')
    expect(headerValues(o.headers, 'host')).toEqual(['api.example.com:8443'])
  })
})

describe('FIX-M-I6-C · B6 调用方传入的 Host 头一律被原主机名覆盖', () => {
  for (const key of ['Host', 'host', 'HOST', 'hOsT']) {
    it(`头名 ${key}: 169.254.169.254 被覆盖为原主机名，且只有一个 Host 头`, async () => {
      const sec = svc()
      const fake = fakeRequestImpl({ status: 200, body: 'ok' })
      await pinned(sec)('https://api.example.com/hook', {
        resolveIps: async () => [PUBLIC_V4],
        requestImpl: fake.impl,
        headers: { [key]: '169.254.169.254', 'X-Trace': 't-1' },
      })
      const o = (fake.records[0] as FakeRecord).options
      expect(headerValues(o.headers, 'host')).toEqual(['api.example.com'])
      expect(headerValues(o.headers, 'x-trace')).toEqual(['t-1'])
      expect(o.hostname).toBe('api.example.com')
    })
  }
})

describe('FIX-M-I6-C · 方法与请求体', () => {
  it('默认 GET', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, body: 'ok' })
    await pinned(sec)('https://api.example.com/', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl })
    expect(String((fake.records[0] as FakeRecord).options.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('POST 带 body：方法与写出的请求体一致', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 201, body: 'created' })
    const res = await pinned(sec)('https://api.example.com/hook', {
      resolveIps: async () => [PUBLIC_V4],
      requestImpl: fake.impl,
      method: 'POST',
      body: '{"a":1}',
    })
    const rec = fake.records[0] as FakeRecord
    expect(String(rec.options.method).toUpperCase()).toBe('POST')
    expect(dec(Buffer.concat(rec.written.map((c) => Buffer.from(c))))).toBe('{"a":1}')
    expect(res.status).toBe(201)
  })
})

describe('FIX-M-I6-C · B3 不跟随重定向', () => {
  for (const status of [301, 302, 307, 308]) {
    it(`${status} 原样返回状态与 location，只发一次请求`, async () => {
      const sec = svc()
      const dns = counter([[PUBLIC_V4]])
      const fake = fakeRequestImpl({ status, headers: { Location: 'https://169.254.169.254/latest/meta-data/' } })
      const res = await pinned(sec)('https://api.example.com/start', { resolveIps: dns.resolver, requestImpl: fake.impl })
      expect(res.status).toBe(status)
      expect(res.headers.location).toBe('https://169.254.169.254/latest/meta-data/')
      expect(fake.records).toHaveLength(1)
      expect(dns.calls()).toBe(1)
    })
  }
})

describe('FIX-M-I6-C · B4 响应体上限与超时', () => {
  it('响应体超过 maxResponseBytes：抛 AppError，中止请求，不返回截断内容', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, body: new Uint8Array(4096).fill(0x41) })
    let caught: unknown
    let result: unknown
    try {
      result = await pinned(sec)('https://api.example.com/big', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl, maxResponseBytes: 1000 })
    } catch (err) {
      caught = err
    }
    expect(result).toBeUndefined()
    expect(caught).toBeInstanceOf(AppError)
    const rec = fake.records[0] as FakeRecord
    expect(rec.req.destroyed || Boolean(rec.res?.destroyed), '请求或响应应被中止').toBe(true)
  })

  it('响应体恰好等于 maxResponseBytes 时正常返回', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, body: new Uint8Array(1000).fill(0x42) })
    const res = await pinned(sec)('https://api.example.com/ok', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl, maxResponseBytes: 1000 })
    expect(res.body.byteLength).toBe(1000)
  })

  it('超时：服务器不响应时抛 AppError 并中止请求', async () => {
    const sec = svc()
    const fake = fakeRequestImpl({ status: 200, hang: true })
    let caught: unknown
    const started = Date.now()
    try {
      await pinned(sec)('https://api.example.com/slow', { resolveIps: async () => [PUBLIC_V4], requestImpl: fake.impl, timeoutMs: 50 })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect(Date.now() - started).toBeLessThan(5000)
    expect((fake.records[0] as FakeRecord).req.destroyed).toBe(true)
  }, 10000)
})

describe('FIX-M-I6-C · B5 返回值 connectedIp 属于 verifiedIps', () => {
  it('connectedIp 等于实际连接地址，且在校验结果内', async () => {
    const sec = svc()
    const verified = [PUBLIC_V4_B]
    const fake = fakeRequestImpl({ status: 200, headers: { 'Content-Type': 'text/plain' }, body: 'hi' })
    const res = await pinned(sec)('https://api.example.com/', { resolveIps: async () => verified, requestImpl: fake.impl })
    expect(res.connectedIp).toBe((fake.records[0] as FakeRecord).connectIps[0])
    expect(verified).toContain(res.connectedIp)
    expect(res.headers['content-type']).toBe('text/plain')
    expect(res.body).toBeInstanceOf(Uint8Array)
  })

  it('同一 URL 重复调用多次，每次都只解析一次、各自只发一次请求、IP 都在校验结果内', async () => {
    const sec = svc()
    for (let i = 0; i < 3; i += 1) {
      const dns = counter([[PUBLIC_V4], ['127.0.0.1']])
      const fake = fakeRequestImpl({ status: 200, body: `r${i}` })
      const res = await pinned(sec)('https://api.example.com/', { resolveIps: dns.resolver, requestImpl: fake.impl })
      expect(dns.calls()).toBe(1)
      expect(fake.records).toHaveLength(1)
      expect(res.connectedIp).toBe(PUBLIC_V4)
    }
    expect(sec.getObservabilityMetrics().ssrfBlockedCount).toBe(0)
  })
})

describe('FIX-M-I6-C · A5 接线：inspectUntrustedUploadInSandbox 检查 PDF 压缩流', () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  function pdfWithFlate(content: string): Uint8Array {
    const data = deflateSync(enc(content))
    return Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length ${data.byteLength} /Filter /FlateDecode >>\nstream\n`),
      data,
      Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'),
    ])
  }

  it('压缩流里藏 /JS 的 PDF：safe:false', () => {
    const verdict = svc().inspectUntrustedUploadInSandbox({
      fileName: 'catalog.pdf',
      declaredMime: 'application/pdf',
      bytes: pdfWithFlate('<< /S /JavaScript /JS (app.alert(1)) >>'),
    })
    expect(verdict.safe).toBe(false)
  })

  it('压缩流里只有正常内容的 PDF：safe:true（不误杀）', () => {
    const verdict = svc().inspectUntrustedUploadInSandbox({
      fileName: 'catalog.pdf',
      declaredMime: 'application/pdf',
      bytes: pdfWithFlate('BT /F1 12 Tf (Valve catalog) Tj ET'),
    })
    expect(verdict.safe).toBe(true)
  })
})
