// LAUNCH-P0-TESTSERVER-STOREFRONT：测试服/多租户买家站 Node HTTP 运行时入口（STOREFRONT_STATIC_ROOT 磁盘产物读取 + Host 透传 + B-017 失败关闭 + pgEdge 探库健康检查）。
// 与 serve.ts 中的本机演示入口（startStorefrontDevServer）并存：
//   - staging / production 或 live 模式下严禁回退内置演示站点；未提供 STOREFRONT_STATIC_ROOT（或显式 runtime）与合规签名密钥时直接失败关闭；
//   - 按请求真实 Host 头（剥离端口，拒绝伪造转发头与非法 Host）经 site-engine 动态读取磁盘路由指针与静态版本产物，热发版无需重启进程。

import { createHash, randomBytes } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { type AddressInfo, isIP } from 'node:net'
import path from 'node:path'
import {
  createAdapterSuite,
  createCloudLiveTurnstileAdapter,
  deriveSigningKey,
  type EdgeKvAdapter,
  type EdgeRoutePointer,
  type ObjectStorageAdapter,
  resolveHmacKeyMaterial,
  type StoredObjectMeta,
} from '@platform/adapters'
import { AppError } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { applyBasketAdd } from '@platform/renderer/buyer-basket-add'
import { assertSafeStaticRootPath, type StaticReleaseDiskManifest } from '@platform/renderer/release-writer'
import { createSiteEngine } from '@platform/site-engine'
import { connectFromEnv } from '../../../packages/db/src/connect.ts'
import { recordPublicStorefrontEventInDb, recordPublicStorefrontPageviewInDb } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'
import { coreRegistry } from '../../../packages/sitespec/src/index.ts'
import { inquiryUploadRateLimit } from './api.ts'
import { runStorefrontBootGuard } from './boot-guard.ts'
import { BOT_USER_AGENT_PATTERN } from './buyer-pageview-beacon.ts'
import { hasBuiltinChat, hideBuiltinChat, isChatSwitchedOff } from './chat-switch.ts'
import { addChatwootWidget, CHATWOOT_BOOTSTRAP_PATH, CHATWOOT_BOOTSTRAP_SCRIPT, chatwootOrigin, lookupChatwootWebsiteToken } from './chatwoot-widget.ts'
import { cspWithChatwoot, DEFAULT_MAX_JSON_BODY_BYTES, jsonResponse, normalizeHostname, SECURITY_HEADERS, withPreservedRedirectHeaders } from './http.ts'
import { createStorefrontWorker } from './index.ts'
import { MAX_INQUIRY_FORM_BYTES } from './inquiry-attachments.ts'
import {
  analyticsOptedIn,
  downloadedFileId,
  pageEvents,
  parseClientEvent,
  SITE_EVENTS_PATH,
  SITE_EVENTS_SCRIPT,
  SITE_EVENTS_SCRIPT_PATH,
} from './site-events.ts'
import { createSiteStateReader, siteUnavailableResponse } from './site-state.ts'
import type { StorefrontPgEdgeConfig, StorefrontWorkerApp } from './types.ts'
import { registerRuntimePgEdge } from './webhook.ts'
import { MAX_SLIP_FORM_BYTES, WIRE_SLIP_FILE_PATH } from './wire-slip-upload.ts'

const PROBE_TENANT_UUID = '00000000-0000-4000-8000-000000000000'
const VALID_HOST_HEADER_RE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/
const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface StaticRootStorefrontRuntimeOptions {
  readonly staticRootDir: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly signingSecret?: string
  readonly platformSiteRootDomain?: string
  readonly adminControlPlaneDomain?: string
  readonly now?: () => Date
}

export interface StartStorefrontServerOptions {
  readonly port?: number
  readonly host?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly nodeEnv?: string
  readonly staticRootDir?: string
  readonly runtime?: PlatformBackendRuntime
  readonly pgEdge?: StorefrontPgEdgeConfig
  readonly connectEdgeDbFromEnv?: boolean
  readonly signingSecret?: string
  readonly platformSiteRootDomain?: string
  readonly adminControlPlaneDomain?: string
  readonly webhookApiDomain?: string
  readonly maxBodyBytes?: number
  readonly now?: () => Date
}

export interface RunningStorefrontServer {
  readonly url: string
  readonly port: number
  readonly profile: string
  readonly worker: StorefrontWorkerApp
  close(): Promise<void>
}

function createDefaultPgEdgeSiteTargetResolver(
  edgeDb: StorefrontPgEdgeConfig['edgeDb'],
  platformSiteRootDomain: string,
): NonNullable<StorefrontPgEdgeConfig['resolveSiteTarget']> {
  const normalizedRootDomain = platformSiteRootDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '')

  return async ({ hostname, pointer }) => {
    const normalizedHost = normalizeHostname(hostname)
    if (!normalizedHost || !pointer?.tenantId || !pointer.releaseId) {
      return null
    }
    const fallbackTarget = {
      tenantId: pointer.tenantId,
      siteId: null,
      releaseId: pointer.releaseId,
      canonicalSiteUrl: `https://${normalizedHost}/`,
    }
    if (!UUID_VALUE_RE.test(pointer.tenantId)) {
      return fallbackTarget
    }
    if (!Array.isArray(edgeDb.roles) || edgeDb.roles.length !== 1 || edgeDb.roles[0] !== 'app_public') {
      return fallbackTarget
    }

    const pointerTenantId = pointer.tenantId.toLowerCase()
    const pointerReleaseIsUuid = UUID_VALUE_RE.test(pointer.releaseId)
    const pointerReleaseId = pointerReleaseIsUuid ? pointer.releaseId.toLowerCase() : pointer.releaseId

    return edgeDb.asPublic({ tenantId: pointerTenantId }, async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY')

      const routeRes = await tx.query<{
        hostname?: unknown
        tenant_id?: unknown
        site_id?: unknown
        release_id?: unknown
        site_status?: unknown
        canonical_hostname?: unknown
      }>(
        `SELECT hostname, tenant_id, site_id, release_id, site_status, canonical_hostname
           FROM public.edge_route
          WHERE hostname = $1`,
        [normalizedHost],
      )
      const routeRow = routeRes.rows?.[0]
      if (routeRow && typeof routeRow.tenant_id === 'string' && typeof routeRow.site_id === 'string') {
        if (routeRow.tenant_id.toLowerCase() !== pointerTenantId) {
          return null
        }
        if (routeRow.site_status !== 'NORMAL' && routeRow.site_status !== 'SUBDOMAIN_ONLY') {
          return null
        }
        if (routeRow.site_status === 'SUBDOMAIN_ONLY' && normalizedRootDomain && !normalizedHost.endsWith(`.${normalizedRootDomain}`)) {
          return null
        }
        const routeReleaseId = typeof routeRow.release_id === 'string' && routeRow.release_id.length > 0 ? routeRow.release_id.toLowerCase() : null
        if (routeReleaseId !== null && (!pointerReleaseIsUuid || routeReleaseId !== pointerReleaseId)) {
          return null
        }
        const routeSiteId = routeRow.site_id.toLowerCase()
        if (routeReleaseId !== null && pointerReleaseIsUuid) {
          const relCheck = await tx.query<{ id?: unknown; status?: unknown }>(
            `SELECT id, status
               FROM public.site_release
              WHERE tenant_id = $1::uuid
                AND id = $2::uuid
                AND site_id = $3::uuid
                AND status = 'LIVE'`,
            [pointerTenantId, pointerReleaseId, routeSiteId],
          )
          const relRow = relCheck.rows?.[0]
          if (relRow?.status !== 'LIVE') {
            return null
          }
        }
        const canonicalHost = (typeof routeRow.canonical_hostname === 'string' ? normalizeHostname(routeRow.canonical_hostname) : '') || normalizedHost
        return {
          tenantId: pointerTenantId,
          siteId: routeSiteId,
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `https://${canonicalHost}/`,
        }
      }

      if (pointerReleaseIsUuid) {
        const relRes = await tx.query<{ id?: unknown; site_id?: unknown; status?: unknown }>(
          `SELECT id, site_id, status
             FROM public.site_release
            WHERE tenant_id = $1::uuid
              AND id = $2::uuid
              AND status = 'LIVE'`,
          [pointerTenantId, pointerReleaseId],
        )
        const relRow = relRes.rows?.[0]
        if (relRow && typeof relRow.site_id === 'string' && relRow.status === 'LIVE') {
          return {
            tenantId: pointerTenantId,
            siteId: relRow.site_id.toLowerCase(),
            releaseId: pointer.releaseId,
            canonicalSiteUrl: `https://${normalizedHost}/`,
          }
        }
      }

      const anyLiveRes = await tx.query<{ site_id?: unknown }>(
        `SELECT site_id
           FROM public.site_release
          WHERE tenant_id = $1::uuid
            AND status = 'LIVE'
          ORDER BY published_at DESC NULLS LAST
          LIMIT 1`,
        [pointerTenantId],
      )
      const anyLiveRow = anyLiveRes.rows?.[0]
      if (anyLiveRow && typeof anyLiveRow.site_id === 'string') {
        return {
          tenantId: pointerTenantId,
          siteId: anyLiveRow.site_id.toLowerCase(),
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `https://${normalizedHost}/`,
        }
      }

      return fallbackTarget
    })
  }
}

async function assertExistingNonSymlinkStaticRoot(staticRootDir: string): Promise<string> {
  const resolved = path.resolve(staticRootDir)
  try {
    const st = await lstat(resolved)
    if (st.isSymbolicLink()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must not be a symbolic link')
    }
    if (!st.isDirectory()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must be a directory')
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT directory does not exist')
    }
    throw err
  }
  return resolved
}

function createReadOnlyDiskStorage<T extends ObjectStorageAdapter>(base: T, staticRootDir: string): T {
  const root = path.resolve(staticRootDir)
  const objectFileOf = (objectPath: string): string => path.resolve(root, 'objects', ...objectPath.replace(/^\/+/, '').split('/').filter(Boolean))
  const metaFileOf = (objectPath: string): string => `${objectFileOf(objectPath)}.__meta__.json`

  return {
    ...base,
    async getObject(input) {
      const objFile = objectFileOf(input.path)
      const metaFile = metaFileOf(input.path)
      await assertSafeStaticRootPath(root, objFile)
      await assertSafeStaticRootPath(root, metaFile)
      try {
        const [rawBody, rawMeta] = await Promise.all([readFile(objFile), readFile(metaFile, 'utf8')])
        const parsedMeta = JSON.parse(rawMeta) as StoredObjectMeta
        if (parsedMeta.tenantId !== input.tenantId) return null
        return {
          meta: parsedMeta,
          body: new Uint8Array(rawBody),
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return base.getObject(input)
        }
        throw err
      }
    },
  }
}

function createReadOnlyDiskEdgeKv<T extends EdgeKvAdapter>(base: T, staticRootDir: string): T {
  const root = path.resolve(staticRootDir)
  const routeFileOf = (hostname: string): string => path.resolve(root, 'routes', `${encodeURIComponent(hostname.trim().toLowerCase())}.json`)

  return {
    ...base,
    async resolveHost(hostname) {
      const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '')
      if (!normalized) return null
      const routeFile = routeFileOf(normalized)
      await assertSafeStaticRootPath(root, routeFile)
      try {
        const raw = await readFile(routeFile, 'utf8')
        return JSON.parse(raw) as EdgeRoutePointer
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return base.resolveHost(normalized)
        }
        throw err
      }
    },
  }
}

async function readReleaseManifestIfPresent(staticRootDir: string, tenantId: string, releaseId: string): Promise<StaticReleaseDiskManifest | null> {
  const manifestFile = path.resolve(staticRootDir, 'releases', tenantId, `${releaseId}.manifest.json`)
  await assertSafeStaticRootPath(staticRootDir, manifestFile)
  try {
    const raw = await readFile(manifestFile, 'utf8')
    return JSON.parse(raw) as StaticReleaseDiskManifest
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * 基于 STOREFRONT_STATIC_ROOT 构建买家站只读边缘服务运行时：
 *   - 每次请求直接从磁盘 routes/<hostname>.json 与 objects/releases/<tenantId>/<releaseId>/... 解析最新发布版本；
 *   - 若存在 releases/<tenantId>/<releaseId>.manifest.json，自动同步 trustLevel、servingState 与 redirectMap，无需重启服务。
 */
export async function createStaticRootStorefrontRuntime(opts: StaticRootStorefrontRuntimeOptions): Promise<PlatformBackendRuntime> {
  const env = opts.env ?? process.env
  const spec = runStorefrontBootGuard({ nodeEnv: env.NODE_ENV, env })
  const profileKey = spec?.key ?? 'local'
  const resolvedRoot = await assertExistingNonSymlinkStaticRoot(opts.staticRootDir)

  const effectiveKeyProfile = profileKey === 'production' ? 'production' : profileKey === 'staging' ? 'staging' : 'local'
  const rawSecret = opts.signingSecret ?? env.PLATFORM_SIGNING_SECRET
  // staging / production 强制通过 resolveHmacKeyMaterial 校验密钥存在且强度达标（禁止弱密钥或本地默认种子）
  const masterKey =
    effectiveKeyProfile === 'staging' || effectiveKeyProfile === 'production' || rawSecret?.trim()
      ? resolveHmacKeyMaterial(effectiveKeyProfile, rawSecret)
      : undefined
  const siteSigningKey = masterKey === undefined ? undefined : deriveSigningKey(masterKey, 'site')

  const prevProfile = process.env.APP_PROFILE
  const prevSigningSecret = process.env.PLATFORM_SIGNING_SECRET
  let baseRuntime: PlatformBackendRuntime
  try {
    // 严格按有效档位与显式注入签名密钥装配底层运行时：
    //   - production 档位绝不覆写为 local，直接触发 ADR-0003 沙盒禁令失败关闭；
    //   - staging/local 档位透传参数注入的 PLATFORM_SIGNING_SECRET，杜绝静默退回公开开发种子。
    process.env.APP_PROFILE = effectiveKeyProfile
    if (rawSecret !== undefined) {
      process.env.PLATFORM_SIGNING_SECRET = rawSecret
    } else if (opts.env !== undefined) {
      delete process.env.PLATFORM_SIGNING_SECRET
    }
    baseRuntime = createPlatformBackendRuntime({ now: opts.now })
  } finally {
    if (prevProfile === undefined) delete process.env.APP_PROFILE
    else process.env.APP_PROFILE = prevProfile
    if (prevSigningSecret === undefined) delete process.env.PLATFORM_SIGNING_SECRET
    else process.env.PLATFORM_SIGNING_SECRET = prevSigningSecret
  }

  const localSuite = createAdapterSuite({ profile: effectiveKeyProfile, signingSecret: rawSecret })
  const diskStorage = createReadOnlyDiskStorage(localSuite.storage, resolvedRoot)
  const diskEdgeKv = createReadOnlyDiskEdgeKv(localSuite.edgeKv, resolvedRoot)

  const platformSiteRootDomain = (opts.platformSiteRootDomain ?? env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim() || 'sites.neutral-host.test'
  const adminControlPlaneDomain = (opts.adminControlPlaneDomain ?? env.ADMIN_CONTROL_PLANE_DOMAIN ?? '').trim() || 'admin.neutral-host.test'

  const rawSiteEngine = createSiteEngine({
    signingSecret: siteSigningKey,
    edgeKv: diskEdgeKv,
    storage: diskStorage,
    customDomain: localSuite.customDomain,
    blockRegistry: coreRegistry,
    platformSiteRootDomain,
    adminControlPlaneDomain,
  })

  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim()
  const hydratedReleases = new Map<string, string>()

  const siteEngine: typeof rawSiteEngine = {
    ...rawSiteEngine,
    async handleStorefrontRequest(req, nowMs) {
      const normalizedHost = req.hostname.trim().toLowerCase().replace(/\.+$/, '')
      if (normalizedHost) {
        const pointer = await diskEdgeKv.resolveHost(normalizedHost).catch(() => null)
        if (pointer?.tenantId && pointer.releaseId) {
          const manifest = await readReleaseManifestIfPresent(resolvedRoot, pointer.tenantId, pointer.releaseId)
          if (manifest) {
            const stamp = `${manifest.trustLevel}::${manifest.servingState}::${manifest.writtenAtIso}`
            const cacheKey = `${pointer.tenantId}::${pointer.releaseId}`
            if (hydratedReleases.get(cacheKey) !== stamp) {
              await rawSiteEngine.publishStaticRelease({
                tenantId: pointer.tenantId,
                releaseId: pointer.releaseId,
                trustLevel: manifest.trustLevel,
                servingState: manifest.servingState,
                redirectMap: manifest.redirectMap,
                files: {},
              })
              hydratedReleases.set(cacheKey, stamp)
            } else {
              rawSiteEngine.setServingState(pointer.tenantId, manifest.servingState)
            }
          }
        }
      }
      const res = await rawSiteEngine.handleStorefrontRequest(req, nowMs)
      if ((res.status === 301 || res.status === 302) && req.query) {
        const incomingQuery = new URLSearchParams(
          Object.entries(req.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        ).toString()
        if (incomingQuery) {
          const nextHeaders = withPreservedRedirectHeaders(res.status, res.headers, incomingQuery)
          if (nextHeaders !== res.headers) {
            return { ...res, headers: nextHeaders }
          }
        }
      }
      return res
    },
  }

  return {
    ...baseRuntime,
    adapters: {
      ...baseRuntime.adapters,
      storage: diskStorage,
      edgeKv: diskEdgeKv,
      // A site key without its secret must not fall back to the sandbox adapter, which accepts any token
      ...(turnstileSecret
        ? { turnstile: createCloudLiveTurnstileAdapter(turnstileSecret) }
        : env.TURNSTILE_SITE_KEY?.trim()
          ? { turnstile: { ...baseRuntime.adapters.turnstile, verifyToken: () => Promise.reject(new Error('TURNSTILE_SECRET_KEY is not set')) } }
          : {}),
    },
    siteEngine,
  }
}

async function readBoundedIncomingBody(req: IncomingMessage, maxBytes: number): Promise<Uint8Array | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) {
      throw Object.assign(new Error('Payload too large'), { status: 413 })
    }
    chunks.push(buf)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

function extractValidatedHostHeader(req: IncomingMessage): string {
  const rawHost = req.headers.host
  if (typeof rawHost !== 'string') {
    throw Object.assign(new Error('Missing or duplicate Host header'), { status: 400 })
  }
  const trimmed = rawHost.trim()
  if (!trimmed || trimmed.length > 260 || !VALID_HOST_HEADER_RE.test(trimmed)) {
    throw Object.assign(new Error('Malformed Host header'), { status: 400 })
  }
  const portMatch = trimmed.match(/:(\d+)$/)
  if (portMatch) {
    const portNum = Number(portMatch[1])
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw Object.assign(new Error('Malformed Host header port'), { status: 400 })
    }
  }
  try {
    new URL(`https://${trimmed}/`)
  } catch {
    throw Object.assign(new Error('Malformed Host header'), { status: 400 })
  }
  return trimmed
}

function normalizeSingleIpLiteral(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  let candidate = raw.trim()
  if (!candidate) return null
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1).trim()
  }
  if (/^::ffff:/i.test(candidate)) {
    const mappedV4 = candidate.slice(7)
    if (isIP(mappedV4) === 4) {
      return mappedV4
    }
  }
  const kind = isIP(candidate)
  if (kind === 4) return candidate
  if (kind === 6) return candidate.toLowerCase()
  return null
}

function isLoopbackIp(normalizedIp: string | null): boolean {
  if (!normalizedIp) return false
  return normalizedIp === '::1' || normalizedIp.startsWith('127.')
}

export function resolveTrustedClientIpFromIncomingRequest(req: IncomingMessage): string {
  const remoteIp = normalizeSingleIpLiteral(req.socket.remoteAddress)
  if (isLoopbackIp(remoteIp)) {
    // Behind local nginx (127.0.0.1 / ::1), nginx overwrites X-Real-IP with $remote_addr.
    // Never trust X-Forwarded-For leftmost prefixes or client-supplied Forwarded / CF-Connecting-IP headers.
    const rawRealIp = req.headers['x-real-ip']
    const singleRealIp = typeof rawRealIp === 'string' ? normalizeSingleIpLiteral(rawRealIp) : null
    if (singleRealIp) {
      return singleRealIp
    }
  }
  return remoteIp ?? '0.0.0.0'
}

function isUntrustedClientIpHeader(lower: string): boolean {
  return (
    lower.startsWith('cf-') ||
    lower.startsWith('x-forwarded-') ||
    lower === 'x-real-ip' ||
    lower === 'forwarded' ||
    lower === 'true-client-ip' ||
    lower === 'x-client-ip'
  )
}

// Large bodies are held in memory until answered, in the one process that serves every site
const MAX_LARGE_BODIES = 4
const MAX_LARGE_BODIES_PER_ADDRESS = 2

/** The larger body limit this request may use, 0 for the normal one. Buyer files only: the bank slip and inquiry files. */
function largeBodyLimit(req: IncomingMessage): number {
  if (req.method !== 'POST') return 0
  const path = (req.url ?? '/').split('?')[0]
  if (path === WIRE_SLIP_FILE_PATH) return MAX_SLIP_FORM_BYTES
  return path === '/_api/inquiry' && req.headers['x-inquiry-attachments'] === '1' ? MAX_INQUIRY_FORM_BYTES : 0
}

/** Counts large bodies in flight; returns the release, or null when there is no place. */
function createLargeBodyGate(): (address: string) => (() => void) | null {
  const held = new Map<string, number>()
  let total = 0
  return (address) => {
    const mine = held.get(address) ?? 0
    if (total >= MAX_LARGE_BODIES || mine >= MAX_LARGE_BODIES_PER_ADDRESS) return null
    total += 1
    held.set(address, mine + 1)
    return () => {
      total -= 1
      const left = (held.get(address) ?? 1) - 1
      if (left > 0) held.set(address, left)
      else held.delete(address)
    }
  }
}

async function toLiveFetchRequest(req: IncomingMessage, maxBodyBytes: number): Promise<Request> {
  const hostHeader = extractValidatedHostHeader(req)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase()
    if (value === undefined || lower === 'host' || isUntrustedClientIpHeader(lower)) {
      continue
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(key, item)
    }
  }
  headers.set('host', hostHeader)
  const remoteIp = normalizeSingleIpLiteral(req.socket.remoteAddress)
  // D1-09: behind the local nginx the country Cloudflare derived from the source address arrives in this header; only the
  // two-letter code is kept. A direct connection's own header is not believed.
  const country = req.headers['cf-ipcountry']
  if (typeof country === 'string' && isLoopbackIp(remoteIp)) {
    headers.set('cf-ipcountry', country)
  }
  headers.set('cf-connecting-ip', resolveTrustedClientIpFromIncomingRequest(req))
  const rawUrl = req.url ?? '/'
  const body = await readBoundedIncomingBody(req, Math.max(maxBodyBytes, largeBodyLimit(req)))
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
    throw Object.assign(new Error('Request target must be origin-form path'), { status: 400 })
  }
  let target: URL
  try {
    target = new URL(rawUrl, `https://${hostHeader}`)
  } catch {
    throw Object.assign(new Error('Malformed request target or Host header'), { status: 400 })
  }
  return new Request(`https://${hostHeader}${target.pathname}${target.search}`, {
    method: req.method ?? 'GET',
    headers,
    // The admin type check reads this file with DOM types, which want a buffer backed by a plain ArrayBuffer
    ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
  })
}

// G1-02：访客种子 = SHA-256(当日随机盐 + 来源地址 + 浏览器标识)。盐只在内存里、按 UTC 日更换；地址与标识不落盘、不写日志。
let visitorSalt = { day: '', value: Buffer.alloc(0) }

function dailyVisitorSeed(req: IncomingMessage): string {
  const day = new Date().toISOString().slice(0, 10)
  if (visitorSalt.day !== day) visitorSalt = { day, value: randomBytes(32) }
  const trustedIp = resolveTrustedClientIpFromIncomingRequest(req)
  return createHash('sha256')
    .update(visitorSalt.value)
    .update(`${trustedIp}\n${req.headers['user-agent'] ?? ''}`)
    .digest('hex')
}

async function writeNodeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return
    res.setHeader(key, value)
  })
  const body = response.body ? Buffer.from(await response.arrayBuffer()) : undefined
  res.end(body)
}

// 站点若在配置人机验证站点密钥之前发布，页面里没有小组件，提交一律 403：出站时给缺的询盘表单补上，已有的不动。
function addHumanCheck(html: string, siteKey: string): string {
  const widget = `<div class="cf-turnstile" data-sitekey="${siteKey.replace(/[&"<>]/g, '')}" data-turnstile-container="true"></div>`
  let added = false
  const out = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/g, (form) => {
    const openTag = form.slice(0, form.indexOf('>') + 1)
    if (!openTag.includes('action="/_api/inquiry"') || openTag.includes('data-chat-lead-form') || /class="cf-turnstile["\s]/.test(form)) return form
    added = true
    const button = form.lastIndexOf('<button')
    const at = button >= 0 ? button : form.lastIndexOf('</form>')
    return form.slice(0, at) + widget + form.slice(at)
  })
  if (!added || out.includes('https://challenges.cloudflare.com/turnstile/v0/api.js')) return out
  return out.replace('</body>', '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></body>')
}

/** /inquiry-basket?add=SKU shows the product before any script runs; a SKU the site does not offer changes nothing. */
export async function withBasketAdd(request: Request, response: Response): Promise<Response> {
  const url = new URL(request.url)
  const sku = url.searchParams.get('add')
  if (!sku || request.method !== 'GET' || response.status !== 200 || !/\/inquiry-basket\/?$/.test(url.pathname)) return response
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/html')) return response
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('etag')
  return new Response(applyBasketAdd(await response.text(), sku), { status: response.status, headers })
}

async function withHumanCheck(request: Request, response: Response, siteKey: string | undefined): Promise<Response> {
  if (!siteKey || request.method !== 'GET' || response.status !== 200 || !response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
    return response
  }
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(addHumanCheck(await response.text(), siteKey), { status: response.status, headers })
}

/** Answers that are a page of the shop: its "not found" page is one too */
const isPublishedPage = (request: Request, response: Response) =>
  request.method === 'GET' && [200, 404].includes(response.status) && Boolean(response.headers.get('content-type')?.toLowerCase().includes('text/html'))

// Chatwoot widget injection, per tenant at page-out time (no republish). Token lookups are cached briefly
// per tenant, including misses, so ordinary page views do not each hit the database.
const chatwootTokenCache = new Map<string, { token: string | null; expiresAt: number }>()

const CHAT_SWITCH_TTL_MS = 30_000
// Per tenant, like the tokens above. When the database cannot say, the last known answer stays.
const chatOffCache = new Map<string, { off: boolean; expiresAt: number }>()

async function chatSwitchedOff(tenantId: string, lookup: (tenantId: string) => Promise<boolean>): Promise<boolean> {
  const cached = chatOffCache.get(tenantId)
  if (cached && cached.expiresAt > Date.now()) return cached.off
  const off = await lookup(tenantId).catch(() => cached?.off ?? false)
  chatOffCache.set(tenantId, { off, expiresAt: Date.now() + CHAT_SWITCH_TTL_MS })
  return off
}

async function withChatSwitch(
  request: Request,
  response: Response,
  opts: { resolveTenantId: (host: string) => Promise<string | null>; lookupOff: (tenantId: string) => Promise<boolean> },
): Promise<Response> {
  if (!isPublishedPage(request, response)) {
    return response
  }
  const html = await response.clone().text()
  const host = normalizeHostname(request.headers.get('host'))
  if (!host || !hasBuiltinChat(html)) return response
  const tenantId = await opts.resolveTenantId(host).catch(() => null)
  if (!tenantId || !(await chatSwitchedOff(tenantId, opts.lookupOff))) return response
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('etag')
  return new Response(hideBuiltinChat(html), { status: response.status, headers })
}

async function withChatwootWidget(
  request: Request,
  response: Response,
  opts: {
    baseUrl: string | undefined
    resolveTenantId: (host: string) => Promise<string | null>
    lookupToken: (tenantId: string) => Promise<string | null>
  },
): Promise<Response> {
  const origin = chatwootOrigin(opts.baseUrl)
  if (!origin || !isPublishedPage(request, response)) {
    return response
  }
  const host = normalizeHostname(request.headers.get('host'))
  if (!host) return response
  const tenantId = await opts.resolveTenantId(host).catch(() => null)
  if (!tenantId) return response
  const cached = chatwootTokenCache.get(tenantId)
  let token: string | null
  if (cached && cached.expiresAt > Date.now()) {
    token = cached.token
  } else {
    token = await opts.lookupToken(tenantId).catch(() => null)
    chatwootTokenCache.set(tenantId, { token, expiresAt: Date.now() + 30_000 })
  }
  if (!token) return response
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.set('content-security-policy', cspWithChatwoot(headers.get('content-security-policy') ?? SECURITY_HEADERS['content-security-policy'] ?? '', origin))
  return new Response(addChatwootWidget(await response.text(), origin, token), { status: response.status, headers })
}

function writeEarlyError(res: ServerResponse, status: number, message: string): void {
  if (!res.headersSent) {
    res.statusCode = status
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(k, v)
    }
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-robots-tag', 'noindex, nofollow')
  }
  res.end(message)
}

/**
 * 启动多租户/测试服买家站 HTTP 服务：
 *   - 入口先跑 B-017 环境与档位启动守卫（staging/production 要求 ADAPTER_MODE=live + 合规签名密钥 + 真实 STOREFRONT_STATIC_ROOT 或 runtime，绝不回退演示站）；
 *   - /_api/health 在接入 pgEdge 时执行 app_public 最小事务探库，库不可达时返回 503；
 *   - 买家站请求严格按 Host 头路由到对应租户的已发布静态版本。
 */
export async function startStorefrontServer(opts?: StartStorefrontServerOptions): Promise<RunningStorefrontServer> {
  const env = opts?.env ?? process.env
  const spec = runStorefrontBootGuard({
    nodeEnv: opts?.nodeEnv !== undefined ? opts.nodeEnv : env.NODE_ENV,
    env,
  })
  const profile = spec?.key ?? 'local'
  const isStrictLive = profile === 'staging' || profile === 'production' || (env.STOREFRONT_SERVER_MODE ?? '').trim() === 'live'

  const staticRootCandidate = (opts?.staticRootDir ?? env.STOREFRONT_STATIC_ROOT ?? '').trim()
  if (!opts?.runtime && !staticRootCandidate) {
    throw new AppError(
      'precondition_failed',
      'Storefront live server requires STOREFRONT_STATIC_ROOT (or explicit runtime); refusing to fall back to demo site',
    )
  }

  const adminControlPlaneDomain = (opts?.adminControlPlaneDomain ?? env.ADMIN_CONTROL_PLANE_DOMAIN ?? '').trim() || 'admin.neutral-host.test'
  // the deployed entry connects to the real database and only the merchant app gets PLATFORM_SITE_ROOT_DOMAIN: use the same default as that app
  const platformSiteRootDomain =
    (opts?.platformSiteRootDomain ?? env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim() ||
    (opts?.connectEdgeDbFromEnv ? 'residential-agent.com' : 'sites.neutral-host.test')
  const webhookApiDomain = (opts?.webhookApiDomain ?? env.WEBHOOK_API_DOMAIN ?? '').trim() || undefined
  const maxBodyBytes =
    typeof opts?.maxBodyBytes === 'number' && Number.isFinite(opts.maxBodyBytes) && opts.maxBodyBytes > 0
      ? Math.floor(opts.maxBodyBytes)
      : DEFAULT_MAX_JSON_BODY_BYTES

  if (isStrictLive && opts?.runtime) {
    const keyProfile = profile === 'production' ? 'production' : profile === 'staging' ? 'staging' : 'local'
    if (keyProfile === 'staging' || keyProfile === 'production') {
      resolveHmacKeyMaterial(keyProfile, opts?.signingSecret ?? env.PLATFORM_SIGNING_SECRET)
    }
  }

  const runtime =
    opts?.runtime ??
    (await createStaticRootStorefrontRuntime({
      staticRootDir: staticRootCandidate,
      env,
      signingSecret: opts?.signingSecret,
      platformSiteRootDomain,
      adminControlPlaneDomain,
      now: opts?.now,
    }))

  let pgEdge = opts?.pgEdge
  let ownedEdgeDb: Awaited<ReturnType<typeof connectFromEnv>> | undefined
  if (!pgEdge && opts?.connectEdgeDbFromEnv) {
    ownedEdgeDb = await connectFromEnv({ entry: 'edge', env: env as NodeJS.ProcessEnv })
    pgEdge = { edgeDb: ownedEdgeDb }
  }
  if (pgEdge && !pgEdge.resolveSiteTarget) {
    pgEdge = {
      ...pgEdge,
      resolveSiteTarget: createDefaultPgEdgeSiteTargetResolver(pgEdge.edgeDb, platformSiteRootDomain),
    }
  }
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()
  if (pgEdge && turnstileSiteKey && !pgEdge.turnstileSiteKey) {
    pgEdge = { ...pgEdge, turnstileSiteKey }
  }
  if (pgEdge) {
    registerRuntimePgEdge(runtime, pgEdge)
  }

  const nowFn = opts?.now
  // G1-01: 新询盘入库时记一次表单提交；访客种子按请求暂存。
  const visitorSeeds = new WeakMap<Request, string>()
  const onInquiryStored = (request: Request): void => {
    const from = URL.parse(request.headers.get('referer') ?? '')
    void recordSiteEvent(request, visitorSeeds.get(request) ?? '', { eventType: 'FORM_SUBMIT', pagePath: from?.pathname || '/inquiry' })
  }
  const worker = createStorefrontWorker({
    runtime,
    pgEdge: pgEdge && { ...pgEdge, onInquiryStored },
    platformSiteRootDomain,
    adminControlPlaneDomain,
    webhookApiDomain,
    maxJsonBodyBytes: maxBodyBytes,
    nowMs: nowFn ? () => nowFn().getTime() : undefined,
  })

  const handleHealthWithOptionalDb = async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
    }
    if (pgEdge) {
      try {
        await pgEdge.edgeDb.asPublic({ tenantId: PROBE_TENANT_UUID }, (tx) => tx.query('SELECT 1 AS ok'))
      } catch (err) {
        console.error('[storefront-worker] health db probe failed:', err instanceof Error ? err.message : err)
        const degraded = jsonResponse(503, { ok: false, service: 'storefront-worker', profile, db: 'down' }, { noindex: true })
        return method === 'HEAD' ? new Response(null, { status: degraded.status, headers: degraded.headers }) : degraded
      }
      const healthyDb = jsonResponse(200, { ok: true, service: 'storefront-worker', profile, db: 'ok' }, { noindex: true })
      return method === 'HEAD' ? new Response(null, { status: healthyDb.status, headers: healthyDb.headers }) : healthyDb
    }
    const healthyStatic = jsonResponse(200, { ok: true, service: 'storefront-worker', profile }, { noindex: true })
    return method === 'HEAD' ? new Response(null, { status: healthyStatic.status, headers: healthyStatic.headers }) : healthyStatic
  }

  // G1-01 浏览以外的事件。爬虫、脚本与拒绝统计的买家不记；写库失败不影响页面。
  const recordSiteEvent = async (
    request: Request,
    visitorSeed: string,
    event: Omit<Parameters<typeof recordPublicStorefrontEventInDb>[1], 'tenantId' | 'visitorSeed'>,
  ): Promise<void> => {
    if (!pgEdge || BOT_USER_AGENT_PATTERN.test(request.headers.get('user-agent') || 'bot') || !analyticsOptedIn(request.headers.get('cookie'))) return
    const reqHost = normalizeHostname(request.headers.get('host'))
    if (!reqHost || reqHost === normalizeHostname(adminControlPlaneDomain)) return
    try {
      const pointer = await runtime.adapters.edgeKv.resolveHost(reqHost)
      if (pointer?.tenantId) await recordPublicStorefrontEventInDb(pgEdge.edgeDb, { ...event, tenantId: pointer.tenantId, visitorSeed })
    } catch (err) {
      console.error('[storefront-worker] site event not recorded:', err instanceof Error ? err.message : err)
    }
  }

  const readSiteState = createSiteStateReader(pgEdge?.edgeDb, () => runtime.adapters.edgeKv)
  const handleSiteEvents = async (request: Request, visitorSeed: string): Promise<Response> => {
    const pathname = new URL(request.url).pathname
    if (pathname === SITE_EVENTS_SCRIPT_PATH) {
      return new Response(SITE_EVENTS_SCRIPT, {
        headers: { ...SECURITY_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' },
      })
    }
    const origin = request.headers.get('origin')
    if (request.method !== 'POST' || (origin !== null && origin.replace(/^https?:\/\//, '') !== request.headers.get('host'))) {
      return jsonResponse(403, { ok: false }, { noindex: true })
    }
    const siteState = await readSiteState(normalizeHostname(request.headers.get('host')))
    if (siteState === 'FROZEN' || siteState === 'OFFLINE') return siteUnavailableResponse(siteState)
    const event = parseClientEvent((await request.text()).slice(0, 2048))
    if (event) await recordSiteEvent(request, visitorSeed, event)
    return new Response(null, { status: 204 })
  }

  const holdLargeBody = createLargeBodyGate()
  /** The answer that turns a large upload away before any of it is read, or null to take it. */
  const refuseLargeBody = async (req: IncomingMessage, res: ServerResponse): Promise<Response | null> => {
    if (!largeBodyLimit(req)) return null
    const address = resolveTrustedClientIpFromIncomingRequest(req)
    if (pgEdge && (req.url ?? '').split('?')[0] === '/_api/inquiry') {
      const headers = new Headers({ host: extractValidatedHostHeader(req), 'cf-connecting-ip': address })
      const limited = await inquiryUploadRateLimit(runtime, pgEdge, new Request('https://local.invalid/', { headers }), nowFn?.().getTime() ?? Date.now())
      if (limited) return limited
    }
    const release = holdLargeBody(address)
    if (!release) {
      return jsonResponse(503, { code: 'attachment_busy', message: 'Too many uploads right now, please try again in a moment' }, { noindex: true })
    }
    // The buyer may have left during the lookup above; 'close' does not come a second time
    if (res.destroyed || req.socket.destroyed) release()
    else res.once('close', release)
    return null
  }

  const server = createServer((req, res) => {
    let liveReq: Request | null = null
    refuseLargeBody(req, res)
      .then(async (refusal) => {
        if (refusal) {
          // The unread body is thrown away as it arrives, and the connection is not reused
          req.resume()
          res.setHeader('connection', 'close')
          return refusal
        }
        const request = await toLiveFetchRequest(req, maxBodyBytes)
        liveReq = request
        const pathname = new URL(request.url).pathname
        if (pgEdge && (pathname === SITE_EVENTS_PATH || pathname === SITE_EVENTS_SCRIPT_PATH)) {
          return handleSiteEvents(request, dailyVisitorSeed(req))
        }
        if (pathname === CHATWOOT_BOOTSTRAP_PATH && chatwootOrigin(env.CHATWOOT_BASE_URL)) {
          return new Response(CHATWOOT_BOOTSTRAP_SCRIPT, {
            headers: { ...SECURITY_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' },
          })
        }
        if (pathname === '/_api/health') {
          const reqHost = normalizeHostname(request.headers.get('host'))
          if (reqHost && reqHost === normalizeHostname(adminControlPlaneDomain)) {
            return worker.fetch(request)
          }
          return handleHealthWithOptionalDb(request)
        }
        // 在 staging/production 或 live 模式下未配置 pgEdge 时，买家询盘提交与报价核验同样失败关闭（503），绝不落内存假装成功
        if (isStrictLive && !pgEdge && (pathname === '/_api/inquiry' || pathname.startsWith('/_api/quote/'))) {
          return jsonResponse(
            503,
            {
              code: 'service_unavailable',
              message: pathname.startsWith('/_api/quote/')
                ? 'Public quote database reader is not configured'
                : 'Public inquiry database persistence is not configured',
            },
            { noindex: true },
          )
        }
        if (pgEdge && request.method === 'POST') visitorSeeds.set(request, dailyVisitorSeed(req))
        return worker.fetch(request)
      })
      .then(async (response) => {
        if (
          pgEdge &&
          liveReq &&
          liveReq.method.toUpperCase() === 'GET' &&
          response.status === 200 &&
          // G1-04：爬虫、脚本（含不带 User-Agent 的请求）不计入浏览量
          !BOT_USER_AGENT_PATTERN.test(liveReq.headers.get('user-agent') || 'bot') &&
          (response.headers.get('content-type') ?? '').toLowerCase().includes('text/html')
        ) {
          const capturedReq = liveReq
          const visitorSeed = dailyVisitorSeed(req)
          const edgeRef = pgEdge
          const reqUrl = new URL(capturedReq.url)
          const pathname = reqUrl.pathname
          if (
            pathname !== '/_api' &&
            !pathname.startsWith('/_api/') &&
            !pathname.startsWith('/_assets/') &&
            !pathname.startsWith('/assets/') &&
            pathname !== '/robots.txt' &&
            pathname !== '/sitemap.xml' &&
            pathname !== '/webhooks/payment'
          ) {
            const reqHost = normalizeHostname(capturedReq.headers.get('host'))
            if (reqHost && reqHost !== normalizeHostname(adminControlPlaneDomain)) {
              void runtime.adapters.edgeKv
                .resolveHost(reqHost)
                .then(async (pointer) => {
                  if (!pointer?.tenantId) return false
                  const resolved = edgeRef.resolveSiteTarget
                    ? await Promise.resolve(edgeRef.resolveSiteTarget({ hostname: reqHost, pointer })).catch(() => null)
                    : null
                  if (edgeRef.resolveSiteTarget && !resolved) return false
                  return recordPublicStorefrontPageviewInDb(edgeRef.edgeDb, {
                    tenantId: resolved?.tenantId ?? pointer.tenantId,
                    siteId: resolved?.siteId ?? null,
                    pagePath: pathname,
                    referrer: capturedReq.headers.get('referer'),
                    searchParams: reqUrl.searchParams,
                    visitorSeed,
                    visitorCountry: capturedReq.headers.get('cf-ipcountry'),
                  })
                })
                .catch(() => {})
            }
          }
        }
        if (pgEdge && liveReq && liveReq.method === 'GET' && response.status === 200) {
          const fileId = downloadedFileId(new URL(liveReq.url).pathname)
          if (fileId) {
            const path = new URL(liveReq.url).pathname
            void recordSiteEvent(liveReq, dailyVisitorSeed(req), { eventType: 'FILE_DOWNLOAD', pagePath: path, assetId: fileId })
          }
          const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
          const host = liveReq.headers.get('host') ?? ''
          if (contentType.includes('text/html') && normalizeHostname(host) !== normalizeHostname(adminControlPlaneDomain)) {
            // 读副本：页面原样送出（点击脚本在发布时就写进页面了）。
            const html = await response.clone().text()
            const pathname = new URL(liveReq.url).pathname
            const found = pageEvents({ html, pathname, host, referrer: liveReq.headers.get('referer') })
            if (found.localeSwitched && found.locale) {
              void recordSiteEvent(liveReq, dailyVisitorSeed(req), { eventType: 'LOCALE_SWITCH', pagePath: pathname, locale: found.locale })
            }
          }
        }
        // turned away before a request was built: there is no page to add to
        if (!liveReq) return writeNodeResponse(res, response)
        const siteKey = env.TURNSTILE_SITE_KEY?.trim()
        const shopOfHost = async (host: string) =>
          host === normalizeHostname(adminControlPlaneDomain) ? null : ((await runtime.adapters.edgeKv.resolveHost(host))?.tenantId ?? null)
        return withBasketAdd(liveReq as Request, response)
          .then((page) => withHumanCheck(liveReq as Request, page, siteKey))
          .then((page) =>
            pgEdge
              ? withChatSwitch(liveReq as Request, page, { resolveTenantId: shopOfHost, lookupOff: (tenantId) => isChatSwitchedOff(pgEdge.edgeDb, tenantId) })
              : page,
          )
          .then((page) =>
            pgEdge
              ? withChatwootWidget(liveReq as Request, page, {
                  baseUrl: env.CHATWOOT_BASE_URL,
                  resolveTenantId: shopOfHost,
                  lookupToken: (tenantId) => lookupChatwootWebsiteToken(pgEdge.edgeDb, tenantId),
                })
              : page,
          )
          .then((out) => writeNodeResponse(res, out))
      })
      .catch((err: unknown) => {
        const status = typeof err === 'object' && err !== null && 'status' in err && (err.status === 400 || err.status === 413) ? (err.status as number) : 500
        if (status === 500) {
          console.error('[storefront-server] request failed:', err instanceof Error ? err.message : err)
        }
        writeEarlyError(res, status, status === 413 ? 'Payload too large' : status === 400 ? 'Bad Request' : 'Internal error')
      })
  })

  const bindHost = opts?.host ?? '127.0.0.1'
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(opts?.port ?? 0, bindHost, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (err) {
    if (ownedEdgeDb) {
      await ownedEdgeDb.close().catch(() => {})
    }
    throw err
  }
  const { port } = server.address() as AddressInfo
  const urlHost = bindHost.includes(':') ? `[${bindHost}]` : bindHost

  return {
    url: `http://${urlHost}:${port}`,
    port,
    profile,
    worker,
    close: async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()))
          server.closeAllConnections()
        })
      } finally {
        if (ownedEdgeDb) {
          await ownedEdgeDb.close()
        }
      }
    },
  }
}
