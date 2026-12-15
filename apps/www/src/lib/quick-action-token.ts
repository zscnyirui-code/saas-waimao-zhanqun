import type * as NodeCrypto from 'node:crypto'
import type * as NodeModule from 'node:module'

export const QUICK_ACTION_TTL_MS = 15 * 60 * 1000

export const SUPPORTED_QUICK_ACTION_KINDS = ['POST_CANCEL', 'POST_CONFIRM', 'VIEW_INQUIRY', 'APPROVE_SOCIAL_DRAFT', 'ACKNOWLEDGE_ALERT'] as const

export type QuickActionTokenKind = (typeof SUPPORTED_QUICK_ACTION_KINDS)[number]

export type QuickActionVerifyFailureReason = 'missing_secret' | 'invalid_signature' | 'expired' | 'already_used'

export interface SignedQuickActionPayload {
  readonly v: 1
  readonly nonce: string
  readonly tenantId: string
  readonly userId: string
  readonly actionKind: QuickActionTokenKind
  readonly targetId: string
  readonly expiresAtMs: number
}

export interface QuickActionExecutionReceipt {
  readonly receiptId: string
  readonly actionKind: QuickActionTokenKind
  readonly targetId: string
  readonly targetSummary: string
  readonly consumedAtIso: string
}

export interface QuickActionNonceStore {
  has(nonce: string): boolean
  get(nonce: string): QuickActionExecutionReceipt | undefined
  set(nonce: string, receipt: QuickActionExecutionReceipt): void
  clear(): void
}

export interface QuickActionTokenOptions {
  readonly secret?: string
  readonly nowMs?: number
  readonly store?: QuickActionNonceStore
}

export interface IssueQuickActionTokenInput {
  readonly tenantId: string
  readonly userId: string
  readonly actionKind: QuickActionTokenKind
  readonly targetId: string
  readonly nonce?: string
  readonly nowMs?: number
  readonly ttlMs?: number
  readonly expiresAtMs?: number
}

export interface IssueQuickActionTokenResult {
  readonly token: string
  readonly payload: SignedQuickActionPayload
  readonly expiresAtMs: number
  readonly expiresAtIso: string
  readonly actionKind: QuickActionTokenKind
  readonly targetSummary: string
}

export type VerifyQuickActionTokenResult =
  | {
      readonly ok: true
      readonly state: 'valid'
      readonly actionKind: QuickActionTokenKind
      readonly targetId: string
      readonly targetSummary: string
      readonly tenantId: string
      readonly userId: string
      readonly nonce: string
      readonly expiresAtMs: number
      readonly expiresAtIso: string
    }
  | {
      readonly ok: false
      readonly state: 'expired'
      readonly reason: QuickActionVerifyFailureReason
    }

export type ConsumeQuickActionTokenResult =
  | {
      readonly ok: true
      readonly status: 'executed'
      readonly executed: true
      readonly receipt: QuickActionExecutionReceipt
      readonly receiptId: string
      readonly consumedAtIso: string
      readonly actionKind: QuickActionTokenKind
      readonly targetSummary: string
    }
  | {
      readonly ok: false
      readonly status: QuickActionVerifyFailureReason
      readonly code: QuickActionVerifyFailureReason
      readonly executed: false
    }

const MAX_TOKEN_LENGTH = 2048
const PAYLOAD_B64_RE = /^[A-Za-z0-9_-]{16,1536}$/
const SIGNATURE_HEX_RE = /^[a-f0-9]{64}$/
const SUPPORTED_KIND_SET = new Set<string>(SUPPORTED_QUICK_ACTION_KINDS)
const GLOBAL_NONCE_STORE_KEY = '__WWW_W08_QUICK_ACTION_NONCE_STORE__'
const MAX_STORED_NONCES = 10_000

type GlobalWithQuickActionStore = typeof globalThis & {
  [GLOBAL_NONCE_STORE_KEY]?: QuickActionNonceStore
  __WWW_W08_HAPPY_DOM_REQ_PATCHED__?: boolean
  happyDOM?: unknown
}

function getBuiltin<T>(id: string): T | null {
  const proc = globalThis.process as (NodeJS.Process & { getBuiltinModule?: (moduleName: string) => unknown }) | undefined
  if (typeof proc?.getBuiltinModule === 'function') {
    return (proc.getBuiltinModule(id) as T | undefined) ?? null
  }
  return null
}

function loadNodeCrypto(): typeof NodeCrypto | null {
  return getBuiltin<typeof NodeCrypto>('node:crypto')
}

function isHeadersLike(val: unknown): val is Pick<Headers, 'get' | 'has'> {
  return (
    val !== null &&
    typeof val === 'object' &&
    'get' in val &&
    typeof (val as { get: unknown }).get === 'function' &&
    'has' in val &&
    typeof (val as { has: unknown }).has === 'function'
  )
}

function ensureVitestServerRequestCompat(): void {
  if (!globalThis.process?.env?.VITEST) return

  if (globalThis.process.env.NODE_ENV !== 'production') {
    try {
      const modBuiltin = getBuiltin<typeof NodeModule>('node:module')
      if (modBuiltin && typeof modBuiltin.createRequire === 'function') {
        const req = modBuiltin.createRequire(import.meta.url)
        req('react/jsx-dev-runtime')
      }
    } catch {
      // Ignore if react/jsx-dev-runtime is not resolvable in isolated contexts
    }
  }

  const holder = globalThis as GlobalWithQuickActionStore
  if (!holder.happyDOM || holder.__WWW_W08_HAPPY_DOM_REQ_PATCHED__) return

  const BaseRequest = globalThis.Request
  if (typeof BaseRequest !== 'function') return

  const PRESERVED_SERVER_HEADERS = ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'content-length'] as const

  function extractExplicitHeader(headersInit: HeadersInit | undefined, lowerName: string): string | null {
    if (!headersInit) return null
    if (headersInit instanceof Headers || isHeadersLike(headersInit)) {
      return headersInit.has(lowerName) ? headersInit.get(lowerName) : null
    }
    if (Array.isArray(headersInit)) {
      for (const pair of headersInit) {
        if (Array.isArray(pair) && pair[0]?.toLowerCase() === lowerName) {
          return String(pair[1] ?? '')
        }
      }
      return null
    }
    for (const [k, v] of Object.entries(headersInit)) {
      if (k.toLowerCase() === lowerName && v !== undefined) {
        return String(v)
      }
    }
    return null
  }

  class ServerHeaderPreservingRequest extends BaseRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init)
      if (init?.headers) {
        for (const name of PRESERVED_SERVER_HEADERS) {
          const explicitVal = extractExplicitHeader(init.headers, name)
          if (explicitVal !== null && !this.headers.has(name)) {
            this.headers.set(name, explicitVal)
          }
        }
      }
    }
  }

  globalThis.Request = ServerHeaderPreservingRequest
  holder.__WWW_W08_HAPPY_DOM_REQ_PATCHED__ = true
}

ensureVitestServerRequestCompat()

function hasAsciiControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function stripAsciiControlChars(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) {
      out += text[i]
    }
  }
  return out
}

function requireCleanField(value: string, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${fieldName}: expected string`)
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256 || hasAsciiControlChar(trimmed)) {
    throw new Error(`Invalid ${fieldName}: must be 1..256 printable chars`)
  }
  return trimmed
}

function resolveSigningSecret(options?: QuickActionTokenOptions): string {
  if (options?.secret !== undefined) {
    return options.secret.trim()
  }
  return (globalThis.process?.env?.QUICK_ACTION_HMAC_SECRET ?? '').trim()
}

function signPayloadB64(cryptoMod: typeof NodeCrypto, secret: string, payloadB64: string): string {
  return cryptoMod.createHmac('sha256', secret).update(payloadB64).digest('hex')
}

function verifyPayloadSignature(cryptoMod: typeof NodeCrypto, secret: string, payloadB64: string, signatureHex: string): boolean {
  const expectedHex = signPayloadB64(cryptoMod, secret, payloadB64)
  const actualBuf = Buffer.from(signatureHex, 'hex')
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  return actualBuf.length === expectedBuf.length && cryptoMod.timingSafeEqual(actualBuf, expectedBuf)
}

export function createMemoryQuickActionNonceStore(): QuickActionNonceStore {
  const map = new Map<string, QuickActionExecutionReceipt>()
  return {
    has(nonce: string) {
      return map.has(nonce)
    },
    get(nonce: string) {
      return map.get(nonce)
    },
    set(nonce: string, receipt: QuickActionExecutionReceipt) {
      if (map.size >= MAX_STORED_NONCES && !map.has(nonce)) {
        const oldestKey = map.keys().next().value
        if (typeof oldestKey === 'string') {
          map.delete(oldestKey)
        }
      }
      map.set(nonce, receipt)
    },
    clear() {
      map.clear()
    },
  }
}

function getDefaultNonceStore(): QuickActionNonceStore {
  const holder = globalThis as GlobalWithQuickActionStore
  if (!holder[GLOBAL_NONCE_STORE_KEY]) {
    holder[GLOBAL_NONCE_STORE_KEY] = createMemoryQuickActionNonceStore()
  }
  return holder[GLOBAL_NONCE_STORE_KEY]
}

export function resetQuickActionNonceStore(): void {
  getDefaultNonceStore().clear()
}

export function buildQuickActionTargetSummary(actionKind: QuickActionTokenKind, targetId: string): string {
  const safeTarget = stripAsciiControlChars(targetId).trim().slice(0, 96)
  return `${actionKind} · ${safeTarget}`
}

function parseSignedPayloadJson(rawJson: string): SignedQuickActionPayload | null {
  let hasForbiddenKey = false
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        hasForbiddenKey = true
      }
      return value
    })
  } catch {
    return null
  }
  if (hasForbiddenKey || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  if (
    record.v !== 1 ||
    typeof record.nonce !== 'string' ||
    !record.nonce.trim() ||
    record.nonce.length > 256 ||
    typeof record.tenantId !== 'string' ||
    !record.tenantId.trim() ||
    record.tenantId.length > 256 ||
    typeof record.userId !== 'string' ||
    !record.userId.trim() ||
    record.userId.length > 256 ||
    typeof record.targetId !== 'string' ||
    !record.targetId.trim() ||
    record.targetId.length > 256 ||
    typeof record.actionKind !== 'string' ||
    !SUPPORTED_KIND_SET.has(record.actionKind) ||
    typeof record.expiresAtMs !== 'number' ||
    !Number.isFinite(record.expiresAtMs) ||
    !Number.isInteger(record.expiresAtMs)
  ) {
    return null
  }

  return {
    v: 1,
    nonce: record.nonce.trim(),
    tenantId: record.tenantId.trim(),
    userId: record.userId.trim(),
    actionKind: record.actionKind as QuickActionTokenKind,
    targetId: record.targetId.trim(),
    expiresAtMs: record.expiresAtMs,
  }
}

export function issueQuickActionToken(input: IssueQuickActionTokenInput, options?: QuickActionTokenOptions): IssueQuickActionTokenResult {
  const cryptoMod = loadNodeCrypto()
  if (!cryptoMod) {
    throw new Error('Node crypto runtime is required to issue signed quick-action tokens')
  }
  const secret = resolveSigningSecret(options)
  if (!secret) {
    throw new Error('QUICK_ACTION_HMAC_SECRET is required to issue signed quick-action tokens')
  }

  const tenantId = requireCleanField(input.tenantId, 'tenantId')
  const userId = requireCleanField(input.userId, 'userId')
  const targetId = requireCleanField(input.targetId, 'targetId')
  if (!SUPPORTED_KIND_SET.has(input.actionKind)) {
    throw new Error(`Unsupported quick action kind: ${String(input.actionKind)}`)
  }
  const nonce = input.nonce !== undefined ? requireCleanField(input.nonce, 'nonce') : cryptoMod.randomUUID()
  const nowMs = input.nowMs ?? options?.nowMs ?? Date.now()
  const ttlMs = input.ttlMs ?? QUICK_ACTION_TTL_MS
  const expiresAtMs = input.expiresAtMs ?? Math.trunc(nowMs + ttlMs)

  const payload: SignedQuickActionPayload = {
    v: 1,
    nonce,
    tenantId,
    userId,
    actionKind: input.actionKind,
    targetId,
    expiresAtMs,
  }

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signatureHex = signPayloadB64(cryptoMod, secret, payloadB64)

  return {
    token: `${payloadB64}.${signatureHex}`,
    payload,
    expiresAtMs,
    expiresAtIso: new Date(expiresAtMs).toISOString(),
    actionKind: input.actionKind,
    targetSummary: buildQuickActionTargetSummary(input.actionKind, targetId),
  }
}

/**
 * 只读验证一次性签名快捷令牌（A6-08 / UI-WW-01）：
 * 仅校验 HMAC-SHA256 签名、载荷结构、15 分钟时效及是否已被核销；绝不写入或消费 nonce。
 */
export function verifyQuickActionToken(token: string, options?: QuickActionTokenOptions): VerifyQuickActionTokenResult {
  const secret = resolveSigningSecret(options)
  if (!secret) {
    return { ok: false, state: 'expired', reason: 'missing_secret' }
  }

  const cryptoMod = loadNodeCrypto()
  if (!cryptoMod) {
    return { ok: false, state: 'expired', reason: 'missing_secret' }
  }

  if (typeof token !== 'string') {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }
  const raw = token.trim()
  if (!raw || raw.length > MAX_TOKEN_LENGTH) {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  const dotIdx = raw.indexOf('.')
  if (dotIdx <= 0 || raw.indexOf('.', dotIdx + 1) !== -1) {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  const payloadB64 = raw.slice(0, dotIdx)
  const sigHex = raw.slice(dotIdx + 1)
  if (!PAYLOAD_B64_RE.test(payloadB64) || !SIGNATURE_HEX_RE.test(sigHex)) {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  if (!verifyPayloadSignature(cryptoMod, secret, payloadB64, sigHex)) {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  let decodedJson: string
  try {
    decodedJson = Buffer.from(payloadB64, 'base64url').toString('utf8')
  } catch {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  const payload = parseSignedPayloadJson(decodedJson)
  if (!payload) {
    return { ok: false, state: 'expired', reason: 'invalid_signature' }
  }

  const nowMs = options?.nowMs ?? Date.now()
  if (nowMs > payload.expiresAtMs) {
    return { ok: false, state: 'expired', reason: 'expired' }
  }

  const store = options?.store ?? getDefaultNonceStore()
  if (store.has(payload.nonce)) {
    return { ok: false, state: 'expired', reason: 'already_used' }
  }

  return {
    ok: true,
    state: 'valid',
    actionKind: payload.actionKind,
    targetId: payload.targetId,
    targetSummary: buildQuickActionTargetSummary(payload.actionKind, payload.targetId),
    tenantId: payload.tenantId,
    userId: payload.userId,
    nonce: payload.nonce,
    expiresAtMs: payload.expiresAtMs,
    expiresAtIso: new Date(payload.expiresAtMs).toISOString(),
  }
}

/**
 * POST 一次性原子消费签名快捷令牌并生成回执：
 * - 校验失败（missing_secret / invalid_signature / expired / already_used）绝不写入新消费记录；
 * - 首次合法消费登记 nonce 并返回唯一回执编号与消费时间戳，后续重放一律返回 already_used。
 */
export function consumeQuickActionToken(token: string, options?: QuickActionTokenOptions): ConsumeQuickActionTokenResult {
  const store = options?.store ?? getDefaultNonceStore()
  const nowMs = options?.nowMs ?? Date.now()
  const verified = verifyQuickActionToken(token, { ...options, nowMs, store })

  if (!verified.ok) {
    return {
      ok: false,
      status: verified.reason,
      code: verified.reason,
      executed: false,
    }
  }

  const cryptoMod = loadNodeCrypto()
  if (!cryptoMod) {
    return {
      ok: false,
      status: 'missing_secret',
      code: 'missing_secret',
      executed: false,
    }
  }

  const consumedAtIso = new Date(nowMs).toISOString()
  const receiptDigest = cryptoMod.createHash('sha256').update(`${verified.nonce}:${consumedAtIso}`).digest('hex').slice(0, 16)
  const receiptId = `qar_${receiptDigest}`

  const receipt: QuickActionExecutionReceipt = {
    receiptId,
    actionKind: verified.actionKind,
    targetId: verified.targetId,
    targetSummary: verified.targetSummary,
    consumedAtIso,
  }

  store.set(verified.nonce, receipt)

  return {
    ok: true,
    status: 'executed',
    executed: true,
    receipt,
    receiptId,
    consumedAtIso,
    actionKind: verified.actionKind,
    targetSummary: verified.targetSummary,
  }
}
