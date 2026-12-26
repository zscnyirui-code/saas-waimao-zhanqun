// FRZ-09 / LAUNCH-P0-TESTSERVER-STOREFRONT 买家站点的 Node HTTP 启动入口 → Fetch 网关（createStorefrontWorker）：
//
//   1. 本机默认演示模式（APP_PROFILE=local 且未配置 STOREFRONT_STATIC_ROOT / STOREFRONT_SERVER_MODE=live）：
//        node apps/storefront-worker/src/serve.ts [端口]     默认 3400，只监听 127.0.0.1，托管内置演示站点；
//   2. 测试服 / 生产多租户静态发布模式（配置了 STOREFRONT_STATIC_ROOT、STOREFRONT_SERVER_MODE=live 或 APP_PROFILE=staging|production）：
//        启动前先过 B-017 环境与密钥守卫（失败关闭，绝不回退演示站点），按真实 Host 头托管 STOREFRONT_STATIC_ROOT 已发布产物。

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput, DEMO_HOSTNAME } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { assertStorefrontBootEnvironment, runStorefrontBootGuard } from './boot-guard.ts'
import { assertDualHealthProbes, verifyDualHealthProbes } from './health-probe.ts'
import { createStorefrontWorker } from './index.ts'
import { createStaticRootStorefrontRuntime, startStorefrontServer } from './server-runtime.ts'
import type { StorefrontWorkerApp } from './types.ts'

export {
  assertDualHealthProbes,
  assertStorefrontBootEnvironment,
  createStaticRootStorefrontRuntime,
  runStorefrontBootGuard,
  startStorefrontServer,
  verifyDualHealthProbes,
}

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
    if (
      value === undefined ||
      lower === 'host' ||
      lower.startsWith('cf-') ||
      lower.startsWith('x-forwarded-') ||
      lower === 'x-real-ip' ||
      lower === 'forwarded' ||
      lower === 'true-client-ip' ||
      lower === 'x-client-ip'
    )
      continue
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
  const spec = runStorefrontBootGuard({
    nodeEnv: process.env.NODE_ENV,
    env: process.env,
    exit: (code) => process.exit(code),
    log: (msg) => console.error(msg),
  })
  const port = Number(process.argv[2] ?? process.env.PORT ?? 3400)
  const bindHost = (process.env.HOST ?? '').trim() || '127.0.0.1'
  const useLiveServer =
    (process.env.STOREFRONT_SERVER_MODE ?? '').trim() === 'live' ||
    (process.env.STOREFRONT_STATIC_ROOT ?? '').trim() !== '' ||
    (spec !== null && spec.key !== 'local') ||
    process.env.NODE_ENV === 'production'

  if (useLiveServer) {
    const server = await startStorefrontServer({
      port,
      host: bindHost,
      env: process.env,
      connectEdgeDbFromEnv: Boolean(process.env.DATABASE_URL?.trim()),
    })
    console.log(`买家站点网关（${server.profile}）已启动：${server.url}/`)
  } else {
    const server = await startStorefrontDevServer({ port, host: bindHost })
    console.log(`买家站点（演示数据）已启动：${server.url}/`)
  }
}
