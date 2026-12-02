// FRZ-09 验收：买家站点能在本机启动（Node HTTP 开发服务器 + 内置演示站点，经现有 Fetch 网关出页面）。
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startStorefrontDevServer } from '../src/serve.ts'

type Server = Awaited<ReturnType<typeof startStorefrontDevServer>>

const opened: Server[] = []

async function start(opts?: { port?: number; host?: string }): Promise<Server> {
  const server = await startStorefrontDevServer({ port: 0, ...opts })
  opened.push(server)
  return server
}

interface RawResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

/** 用 node:http 直接发请求，可自定义 Cookie 等请求头 */
function rawGet(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<RawResponse> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

function canConnect(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host })
    const done = (ok: boolean) => {
      socket.destroy()
      resolvePromise(ok)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(2000, () => done(false))
  })
}

afterEach(async () => {
  while (opened.length) {
    const s = opened.pop()
    try {
      await s?.close()
    } catch {
      // 用例里已经关过的，再关一次允许报错
    }
  }
})

describe('FRZ-09 买家站点本机开发服务器', () => {
  it('FRZ-09 port=0 时取随机端口，默认监听 127.0.0.1，url 与 port 一致', async () => {
    const server = await start()
    expect(server.port).toBeGreaterThan(0)
    const u = new URL(server.url)
    expect(u.protocol).toBe('http:')
    expect(u.hostname).toBe('127.0.0.1')
    expect(Number(u.port)).toBe(server.port)
    expect(await canConnect(server.port)).toBe(true)
  })

  it('FRZ-09 GET / 返回 200 的 HTML 页面，带 lang 属性', async () => {
    const server = await start()
    const res = await fetch(new URL('/', server.url))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type') ?? '').toMatch(/^text\/html/)
    const body = await res.text()
    expect(body).toMatch(/<html[^>]*\slang="[a-zA-Z]{2,3}(-[a-zA-Z0-9]+)*"/)
    expect(body).toMatch(/<\/html>/)
  })

  it('FRZ-09 页面经现有网关输出：带 nosniff、内容安全策略等安全响应头', async () => {
    const server = await start()
    const res = await fetch(new URL('/', server.url))
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy') ?? '').toMatch(/default-src 'self'/)
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  })

  it('FRZ-09 买家页面不下发 Set-Cookie（即便请求带 Cookie）', async () => {
    const server = await start()
    const res = await rawGet(new URL('/', server.url).toString(), { cookie: 'admin_session=leak; locale=en' })
    expect(res.status).toBe(200)
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('FRZ-09 不存在的路径返回 404', async () => {
    const server = await start()
    const res = await fetch(new URL('/this-page-does-not-exist-frz09', server.url))
    expect(res.status).toBe(404)
    await res.arrayBuffer()
  })

  it('FRZ-09 静态站点只接受 GET/HEAD：POST / 返回 405', async () => {
    const server = await start()
    const res = await fetch(new URL('/', server.url), { method: 'POST', body: 'x' })
    expect(res.status).toBe(405)
    await res.arrayBuffer()
  })

  it('FRZ-09 HEAD / 返回 200 且没有正文', async () => {
    const server = await start()
    const res = await rawGet(new URL('/', server.url).toString(), {}, 'HEAD')
    expect(res.status).toBe(200)
    expect(res.body).toBe('')
  })

  it('FRZ-09 两次请求得到相同的页面（演示快照确定、不随请求变化）', async () => {
    const server = await start()
    const a = await (await fetch(new URL('/', server.url))).text()
    const b = await (await fetch(new URL('/', server.url))).text()
    expect(b).toBe(a)
  })

  it('FRZ-09 可以同时起两个实例，端口不同、互不影响', async () => {
    const s1 = await start()
    const s2 = await start()
    expect(s1.port).not.toBe(s2.port)
    expect((await fetch(new URL('/', s1.url))).status).toBe(200)
    expect((await fetch(new URL('/', s2.url))).status).toBe(200)
  })

  it('FRZ-09 close() 后端口不再接受连接', async () => {
    const server = await start()
    const { port } = server
    expect(await canConnect(port)).toBe(true)
    await server.close()
    opened.splice(opened.indexOf(server), 1)
    expect(await canConnect(port)).toBe(false)
  })

  it('FRZ-09 close() 在有过请求（保持连接）后也能按时完成', async () => {
    const server = await start()
    await (await fetch(new URL('/', server.url))).text()
    const closed = server.close().then(() => 'closed')
    const timeout = new Promise((r) => setTimeout(() => r('timeout'), 5000))
    expect(await Promise.race([closed, timeout])).toBe('closed')
    opened.splice(opened.indexOf(server), 1)
  })
})
