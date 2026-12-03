// FRZ-09 买家站点的本机启动入口：Node HTTP 服务 → 现有的 Fetch 网关（createStorefrontWorker）。
//
//   node apps/storefront-worker/src/serve.ts [端口]     默认 3400，只监听 127.0.0.1
//
// 站点内容是 @platform/renderer 内置的演示数据（虚构公司、示例文案），编译后发布到进程内的本机实现
// （site-engine 与 builtin 适配器，APP_PROFILE=local）。不连真实 Cloudflare，也不读任何商户资料。
// 生产环境里同一份 fetch 入口跑在 Cloudflare Workers 上，不经过这个文件。

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput, DEMO_HOSTNAME } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { createStorefrontWorker } from './index.ts'
import type { StorefrontWorkerApp } from './types.ts'

/** 单个请求体上限与网关默认一致；本机演示用不到大请求 */
const MAX_BODY_BYTES = 256 * 1024

/** 把内置演示站点编译、发布到进程内运行时，返回挂好这个站点的网关 */
export async function createDemoStorefront(): Promise<{ worker: StorefrontWorkerApp; hostname: string }> {
  const runtime = createPlatformBackendRuntime()
  const input = buildDemoCompileInput()
  const artifact = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)

  const subLabel = DEMO_HOSTNAME.split('.')[0] ?? 'demo'
  const check = runtime.siteEngine.validatePlatformSubdomain(subLabel)
  if (!check.allowed) throw new Error(`演示子域名不可用：${check.reasonCode ?? subLabel}`)
  runtime.siteEngine.allocatePlatformSubdomain(input.tenantId, subLabel)

  const { storagePrefix } = await runtime.siteEngine.publishStaticRelease({
    tenantId: input.tenantId,
    releaseId: input.releaseId,
    trustLevel: input.trustLevel,
    servingState: input.servingState ?? 'NORMAL',
    redirectMap: {},
    files: artifact.files,
  })
  await runtime.adapters.edgeKv.putRoute({ hostname: DEMO_HOSTNAME, tenantId: input.tenantId, releaseId: input.releaseId, storagePrefix })

  return { worker: createStorefrontWorker({ runtime }), hostname: DEMO_HOSTNAME }
}

async function readBody(req: IncomingMessage): Promise<Uint8Array | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('payload too large'), { status: 413 })
    chunks.push(buf)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

/** 本机的请求一律当作发给演示站点：浏览器打开 http://127.0.0.1:端口/ 就能看到 */
async function toFetchRequest(req: IncomingMessage, hostname: string): Promise<Request> {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase()
    // 来源地址类的头只认本机连接的真实地址（线上由 Cloudflare 覆盖），客户端自带的一律丢掉
    if (value === undefined || lower === 'host' || lower.startsWith('cf-') || lower.startsWith('x-forwarded-') || lower === 'x-real-ip') continue
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v)
  }
  headers.set('host', hostname)
  if (req.socket.remoteAddress) headers.set('cf-connecting-ip', req.socket.remoteAddress)
  const body = await readBody(req)
  // 只取路径与查询串；绝对形式的请求行（GET http://x/ HTTP/1.1）也落在演示站点上
  const target = new URL(req.url ?? '/', `https://${hostname}`)
  return new Request(`https://${hostname}${target.pathname}${target.search}`, { method: req.method ?? 'GET', headers, ...(body ? { body } : {}) })
}

async function writeFetchResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  const body = response.body ? Buffer.from(await response.arrayBuffer()) : undefined
  res.end(body)
}

export async function startStorefrontDevServer(opts?: { port?: number; host?: string }): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const { worker, hostname } = await createDemoStorefront()
  const server = createServer((req, res) => {
    toFetchRequest(req, hostname)
      .then((request) => worker.fetch(request))
      .then((response) => writeFetchResponse(res, response))
      .catch((err: unknown) => {
        console.error('[storefront-dev] request failed:', err instanceof Error ? err.message : err)
        const status = typeof err === 'object' && err !== null && 'status' in err && err.status === 413 ? 413 : 500
        if (!res.headersSent) {
          res.statusCode = status
          res.setHeader('content-type', 'text/plain; charset=utf-8')
          res.setHeader('x-content-type-options', 'nosniff')
        }
        res.end(status === 413 ? 'Payload too large' : 'Internal error')
      })
  })

  const host = opts?.host ?? '127.0.0.1'
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts?.port ?? 0, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  const urlHost = host.includes(':') ? `[${host}]` : host

  return {
    url: `http://${urlHost}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeAllConnections()
      }),
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 3400)
  const server = await startStorefrontDevServer({ port })
  console.log(`买家站点（演示数据）已启动：${server.url}/`)
}
