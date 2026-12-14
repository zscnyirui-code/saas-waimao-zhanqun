// LAUNCH-P0-TESTSERVER-STOREFRONT：测试服管理后台（/api/health）与买家站网关（/_api/health + 可选同版买家页）双健康探针校验器。
// 供部署后冒烟校验与进程外巡检直接调用；任一探针非 200、超时、ok !== true、泄漏 Set-Cookie 或缺失同版标记/摘要时一律失败关闭。

import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError } from '@platform/core'

export interface BuyerPageSmokeProbeConfig {
  /** 买家网关监听地址或页面路径目标 */
  readonly url: string
  /** 买家站点 Host 请求头（如 alpha-lighting.sites.neutral-host.test） */
  readonly hostHeader: string
  /** 可选：期望在同版 HTML/响应体中出现的版本或已确认事实标记 */
  readonly expectedSubstring?: string
  /** 可选：期望的同版响应体 SHA-256 摘要（用于标题不变、内容变化时的严格同版校验） */
  readonly expectedBodySha256?: string
}

export interface DualHealthProbeOptions {
  readonly adminHealthUrl: string
  readonly storefrontHealthUrl: string
  readonly requireAdminDbOk?: boolean
  readonly requireStorefrontDbOk?: boolean
  readonly buyerPageProbe?: BuyerPageSmokeProbeConfig
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

export interface SingleProbeOutcome {
  readonly name: 'admin_health' | 'storefront_health' | 'buyer_page'
  readonly ok: boolean
  readonly status: number
  readonly reason?: string
}

export interface DualHealthProbeResult {
  readonly ok: boolean
  readonly probes: readonly SingleProbeOutcome[]
  readonly failures: readonly string[]
}

async function fetchWithTimeout(fetchImpl: typeof fetch, targetUrl: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(targetUrl, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Node 22 的 globalThis.fetch（Undici）按 Fetch 规范将 `host` 视为 forbidden header 并静默剥离，
 * 在测试服未切公网 DNS 前经 127.0.0.1 传买家域名 Host 探测时会误落为 127.0.0.1 导致 404。
 * 未注入自定义 fetchImpl 时，买家页探针直接使用 node:http / node:https 原生请求保留显式 Host 头。
 */
async function fetchBuyerPageWithExplicitHost(targetUrl: string, hostHeader: string, timeoutMs: number): Promise<Response> {
  const parsed = new URL(targetUrl)
  const isHttps = parsed.protocol === 'https:'
  if (!isHttps && parsed.protocol !== 'http:') {
    throw new AppError('invalid_input', `Unsupported buyer page probe protocol: ${parsed.protocol}`)
  }
  const requestFn = isHttps ? httpsRequest : httpRequest

  return new Promise<Response>((resolve, reject) => {
    let settled = false
    const finishError = (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    }

    const req = requestFn(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { host: hostHeader },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        res.on('end', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          const headers = new Headers()
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue
            if (Array.isArray(value)) {
              for (const item of value) headers.append(key, item)
            } else {
              headers.set(key, value)
            }
          }
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 0, headers }))
        })
        res.on('error', finishError)
      },
    )

    const timer = setTimeout(() => {
      const timeoutErr = new Error(`buyer page probe timed out after ${timeoutMs}ms`)
      req.destroy(timeoutErr)
      finishError(timeoutErr)
    }, timeoutMs)

    req.on('error', finishError)
    req.end()
  })
}

export async function verifyDualHealthProbes(opts: DualHealthProbeOptions): Promise<DualHealthProbeResult> {
  if (!opts.adminHealthUrl?.trim() || !opts.storefrontHealthUrl?.trim()) {
    throw new AppError('precondition_failed', 'Both adminHealthUrl and storefrontHealthUrl are required for dual health verification')
  }
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 8_000
  const requireAdminDbOk = opts.requireAdminDbOk ?? true
  const requireStorefrontDbOk = opts.requireStorefrontDbOk ?? false

  const probes: SingleProbeOutcome[] = []
  const failures: string[] = []

  // 1. 后台 /api/health 探针
  try {
    const res = await fetchWithTimeout(fetchImpl, opts.adminHealthUrl, { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs)
    let payload: Record<string, unknown> | null = null
    try {
      const parsed = (await res.json()) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>
      }
    } catch {
      payload = null
    }
    if (res.status !== 200) {
      const reason = `admin health returned HTTP ${res.status}`
      probes.push({ name: 'admin_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (payload?.ok !== true) {
      const reason = 'admin health payload missing ok=true'
      probes.push({ name: 'admin_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (requireAdminDbOk && payload.db !== 'ok') {
      const reason = `admin health db status is not ok (${String(payload.db ?? 'missing')})`
      probes.push({ name: 'admin_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else {
      probes.push({ name: 'admin_health', ok: true, status: 200 })
    }
  } catch (err) {
    const reason = `admin health request failed: ${err instanceof Error ? err.message : String(err)}`
    probes.push({ name: 'admin_health', ok: false, status: 0, reason })
    failures.push(reason)
  }

  // 2. 买家站网关 /_api/health 探针
  try {
    const res = await fetchWithTimeout(fetchImpl, opts.storefrontHealthUrl, { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs)
    const setCookie = res.headers.get('set-cookie')
    const nosniff = res.headers.get('x-content-type-options')
    let payload: Record<string, unknown> | null = null
    try {
      const parsed = (await res.json()) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>
      }
    } catch {
      payload = null
    }
    if (res.status !== 200) {
      const reason = `storefront health returned HTTP ${res.status}`
      probes.push({ name: 'storefront_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (setCookie !== null) {
      const reason = 'storefront health leaked Set-Cookie header'
      probes.push({ name: 'storefront_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (nosniff !== 'nosniff') {
      const reason = 'storefront health missing x-content-type-options: nosniff'
      probes.push({ name: 'storefront_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (payload?.ok !== true) {
      const reason = 'storefront health payload missing ok=true'
      probes.push({ name: 'storefront_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else if (requireStorefrontDbOk && payload.db !== 'ok') {
      const reason = `storefront health db status is not ok (${String(payload.db ?? 'missing')})`
      probes.push({ name: 'storefront_health', ok: false, status: res.status, reason })
      failures.push(reason)
    } else {
      probes.push({ name: 'storefront_health', ok: true, status: 200 })
    }
  } catch (err) {
    const reason = `storefront health request failed: ${err instanceof Error ? err.message : String(err)}`
    probes.push({ name: 'storefront_health', ok: false, status: 0, reason })
    failures.push(reason)
  }

  // 3. 可选：同版已发布买家页面可达性与安全头探针
  if (opts.buyerPageProbe) {
    const { url: pageUrl, hostHeader, expectedSubstring, expectedBodySha256 } = opts.buyerPageProbe
    try {
      const res = opts.fetchImpl
        ? await fetchWithTimeout(opts.fetchImpl, pageUrl, { method: 'GET', headers: { host: hostHeader } }, timeoutMs)
        : await fetchBuyerPageWithExplicitHost(pageUrl, hostHeader, timeoutMs)
      const bodyBytes = Buffer.from(await res.arrayBuffer())
      const body = bodyBytes.toString('utf8')
      const setCookie = res.headers.get('set-cookie')
      const contentType = res.headers.get('content-type') ?? ''
      const nosniff = res.headers.get('x-content-type-options')
      const expectedShaNormalized = expectedBodySha256?.trim().toLowerCase()
      const actualSha = expectedShaNormalized ? createHash('sha256').update(bodyBytes).digest('hex') : undefined
      if (res.status !== 200) {
        const reason = `buyer page probe returned HTTP ${res.status}`
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else if (setCookie !== null) {
        const reason = 'buyer page probe leaked Set-Cookie header'
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else if (!contentType.toLowerCase().startsWith('text/html')) {
        const reason = `buyer page probe returned unexpected content-type: ${contentType}`
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else if (nosniff !== 'nosniff') {
        const reason = 'buyer page probe missing x-content-type-options: nosniff'
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else if (expectedSubstring && !body.includes(expectedSubstring)) {
        const reason = 'buyer page probe body did not contain expected release marker'
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else if (expectedShaNormalized && actualSha !== expectedShaNormalized) {
        const reason = 'buyer page probe body sha256 did not match expected release digest'
        probes.push({ name: 'buyer_page', ok: false, status: res.status, reason })
        failures.push(reason)
      } else {
        probes.push({ name: 'buyer_page', ok: true, status: 200 })
      }
    } catch (err) {
      const reason = `buyer page probe failed: ${err instanceof Error ? err.message : String(err)}`
      probes.push({ name: 'buyer_page', ok: false, status: 0, reason })
      failures.push(reason)
    }
  }

  return {
    ok: failures.length === 0,
    probes,
    failures,
  }
}

export async function assertDualHealthProbes(opts: DualHealthProbeOptions): Promise<DualHealthProbeResult> {
  const result = await verifyDualHealthProbes(opts)
  if (!result.ok) {
    throw new AppError('external_unavailable', `Dual health probe failed: ${result.failures.join('; ')}`)
  }
  return result
}

function parseFlag(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  return idx >= 0 ? args[idx + 1] : undefined
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  const args = process.argv.slice(2)
  const adminHealthUrl = parseFlag(args, '--admin-url') ?? process.env.ADMIN_HEALTH_URL ?? ''
  const storefrontHealthUrl = parseFlag(args, '--storefront-url') ?? process.env.STOREFRONT_HEALTH_URL ?? ''
  const buyerPageUrl = parseFlag(args, '--buyer-page-url')
  const buyerHost = parseFlag(args, '--buyer-host')
  const expectedMarker = parseFlag(args, '--expected-marker')
  const expectedBodySha256 = parseFlag(args, '--expected-sha256')
  const requireStorefrontDbOk = args.includes('--require-storefront-db')

  if (!adminHealthUrl.trim() || !storefrontHealthUrl.trim()) {
    console.error('缺少必选参数：--admin-url 与 --storefront-url（或 ADMIN_HEALTH_URL / STOREFRONT_HEALTH_URL）')
    process.exit(1)
  }

  const result = await verifyDualHealthProbes({
    adminHealthUrl,
    storefrontHealthUrl,
    requireStorefrontDbOk,
    ...(buyerPageUrl && buyerHost
      ? {
          buyerPageProbe: {
            url: buyerPageUrl,
            hostHeader: buyerHost,
            expectedSubstring: expectedMarker,
            expectedBodySha256,
          },
        }
      : {}),
  })
  if (!result.ok) {
    console.error(JSON.stringify(result))
    process.exit(1)
  }
  console.log(JSON.stringify(result))
}
