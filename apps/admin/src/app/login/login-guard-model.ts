// UI-AU-01（ADM-LOGIN-LIMITED-TIMEOUT）：登录限次锁定计数、会话过期白名单、站内安全回跳与短信通道模式纯模型。
// 保持纯同构函数（无 'use client'、零硬编码色值），供 RSC page.tsx、Server Actions actions.ts 与客户端 LoginForm 共享。

/** 同一验证码挑战连续允许返回 invalidCode 的上限；连错 5 次后第 6 次进入 limited 锁定态 */
export const MAX_INVALID_CODE_ATTEMPTS = 5

/** 进入 limited 锁定态后的默认冷却窗口（15 分钟 = 900 秒） */
export const LIMITED_LOCKOUT_SEC = 15 * 60

/** 验证码挑战计数缓存存活窗口（与挑战 Cookie 10 分钟对齐） */
export const CHALLENGE_TRACKER_TTL_SEC = 10 * 60

/** 短信通道已接通模式下的重发冷却倒计时（60 秒） */
export const SMS_RESEND_COOLDOWN_SEC = 60

const MAX_TRACKED_LOGIN_CHALLENGES = 5_000
const INTERNAL_ORIGIN = 'http://admin.internal'

export type LoginReason = 'expired'

export type SmsChannelMode = 'interactive-fallback' | 'b008-disabled' | 'connected'

interface TrackedChallengeEntry {
  failedAttempts: number
  lockedUntilMs: number | null
  expiresAtMs: number
}

const challengeAttempts = new Map<string, TrackedChallengeEntry>()

function normalizeChallengeKey(challengeId: string): string {
  return typeof challengeId === 'string' && challengeId.length > 0 && challengeId.length <= 128 ? challengeId : ''
}

function pruneExpiredChallenges(nowMs: number): void {
  for (const [key, entry] of challengeAttempts) {
    const expiry = entry.lockedUntilMs !== null ? Math.max(entry.expiresAtMs, entry.lockedUntilMs) : entry.expiresAtMs
    if (nowMs >= expiry) {
      challengeAttempts.delete(key)
    }
  }
}

function saveTrackedChallenge(key: string, entry: TrackedChallengeEntry): void {
  if (!key) return
  if (!challengeAttempts.has(key) && challengeAttempts.size >= MAX_TRACKED_LOGIN_CHALLENGES) {
    const oldest = challengeAttempts.keys().next().value
    if (oldest !== undefined) challengeAttempts.delete(oldest)
  }
  challengeAttempts.set(key, entry)
}

function hasControlOrBackslash(input: string, rejectWhitespace: boolean): boolean {
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true
    if (rejectWhitespace && code === 0x20) return true
  }
  return rejectWhitespace && /\s/.test(input)
}

/** 新发码或登录核验成功时清除指定 challengeId 的失败计数记录 */
export function resetChallengeAttempts(challengeId: string): void {
  const key = normalizeChallengeKey(challengeId)
  if (key) challengeAttempts.delete(key)
}

/**
 * 在调用底层核验前检查当前提交是否已经跨过 5 次失败阈值（即本次是第 6+ 次尝试）。
 * 同时兼容 stateless prev.failedAttempts 链式累加与同一非空 challengeId 内存计数。
 */
export function checkPreLockedChallenge(params: {
  challengeId: string
  prevFailedAttempts?: number | undefined
  nowMs?: number | undefined
}): { locked: false } | { locked: true; failedAttempts: number; retryAfterSec: number } {
  const nowMs = params.nowMs ?? Date.now()
  pruneExpiredChallenges(nowMs)
  const key = normalizeChallengeKey(params.challengeId)
  const existing = key ? challengeAttempts.get(key) : undefined
  const priorFailed = Math.max(params.prevFailedAttempts ?? 0, existing?.failedAttempts ?? 0)

  if (priorFailed < MAX_INVALID_CODE_ATTEMPTS) {
    return { locked: false }
  }

  const nextFailed = priorFailed + 1
  const lockedUntilMs =
    existing?.lockedUntilMs !== null && existing?.lockedUntilMs !== undefined && existing.lockedUntilMs > nowMs
      ? existing.lockedUntilMs
      : nowMs + LIMITED_LOCKOUT_SEC * 1000
  const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000))

  saveTrackedChallenge(key, {
    failedAttempts: nextFailed,
    lockedUntilMs,
    expiresAtMs: Math.max(nowMs + CHALLENGE_TRACKER_TTL_SEC * 1000, lockedUntilMs),
  })

  return {
    locked: true,
    failedAttempts: nextFailed,
    retryAfterSec,
  }
}

/**
 * 底层验证码核验失败后推进失败计数：
 * - 第 1..5 次失败返回 error: 'invalidCode'；
 * - 第 6 次起返回 error: 'limited' 与正整数 retryAfterSec。
 */
export function recordFailedChallengeAttempt(params: { challengeId: string; prevFailedAttempts?: number | undefined; nowMs?: number | undefined }): {
  error: 'invalidCode' | 'limited'
  failedAttempts: number
  retryAfterSec?: number
} {
  const nowMs = params.nowMs ?? Date.now()
  pruneExpiredChallenges(nowMs)
  const key = normalizeChallengeKey(params.challengeId)
  const existing = key ? challengeAttempts.get(key) : undefined
  const nextFailed = Math.max(params.prevFailedAttempts ?? 0, existing?.failedAttempts ?? 0) + 1

  if (nextFailed > MAX_INVALID_CODE_ATTEMPTS) {
    const lockedUntilMs =
      existing?.lockedUntilMs !== null && existing?.lockedUntilMs !== undefined && existing.lockedUntilMs > nowMs
        ? existing.lockedUntilMs
        : nowMs + LIMITED_LOCKOUT_SEC * 1000
    const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000))
    saveTrackedChallenge(key, {
      failedAttempts: nextFailed,
      lockedUntilMs,
      expiresAtMs: Math.max(nowMs + CHALLENGE_TRACKER_TTL_SEC * 1000, lockedUntilMs),
    })
    return {
      error: 'limited',
      failedAttempts: nextFailed,
      retryAfterSec,
    }
  }

  saveTrackedChallenge(key, {
    failedAttempts: nextFailed,
    lockedUntilMs: null,
    expiresAtMs: nowMs + CHALLENGE_TRACKER_TTL_SEC * 1000,
  })

  return {
    error: 'invalidCode',
    failedAttempts: nextFailed,
  }
}

/** 严格白名单过滤 /login?reason=... 查询参数：仅接受精确 'expired'，其余一律返回 null */
export function parseLoginReason(raw: unknown): LoginReason | null {
  if (typeof raw !== 'string') return null
  return raw === 'expired' ? 'expired' : null
}

/**
 * 严格净化登录成功后的站内回跳路径 next：
 * 仅放行单斜杠站内相对路径（如 /inquiries、/mobile/approvals?tab=quotes），
 * 拦截 //evil.com、协议绝对地址、反斜杠、控制字符、.. 路径穿越及 /login 自循环跳转。
 */
export function sanitizeLoginNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw.length === 0 || raw.length > 512) return null
  if (hasControlOrBackslash(raw, true)) return null
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  if (raw.includes('..')) return null

  let parsed: URL
  try {
    parsed = new URL(raw, INTERNAL_ORIGIN)
  } catch {
    return null
  }
  if (parsed.origin !== INTERNAL_ORIGIN) return null
  if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return null

  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  if (hasControlOrBackslash(decodedPath, false)) return null
  if (!decodedPath.startsWith('/') || decodedPath.startsWith('//') || decodedPath.includes('..')) return null

  if (parsed.pathname === '/login' || parsed.pathname.startsWith('/login/') || decodedPath === '/login' || decodedPath.startsWith('/login/')) {
    return null
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

/** 根据环境变量解析短信通道状态，缺省保持 interactive-fallback 以兼容现有交互回退行为 */
export function resolveSmsChannelMode(rawEnv?: string | undefined): SmsChannelMode {
  const normalized = rawEnv?.trim().toLowerCase()
  if (normalized === 'disabled' || normalized === 'b008-disabled') return 'b008-disabled'
  if (normalized === 'connected' || normalized === 'enabled') return 'connected'
  return 'interactive-fallback'
}

// The sign-up parameters the website's /join hands to /login; everything else (email, company, next) stays behind
const SIGNUP_QUERY_KEYS = [
  'invite',
  'referral',
  'ref',
  'locale',
  'industry',
  'plan',
  'billing',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
] as const
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** Builds the /signup link from the /login query, dropping unlisted keys, raw UUIDs, markup and control characters */
export function buildSignupHref(params: Record<string, string | string[] | undefined>): string {
  const search = new URLSearchParams()
  for (const key of SIGNUP_QUERY_KEYS) {
    const raw = params[key]
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim()
    if (!value || value.length > 128 || RAW_UUID_RE.test(value) || /[<>'"`]/.test(value) || hasControlOrBackslash(value, false)) continue
    search.set(key, value)
  }
  const query = search.toString()
  return query ? `/signup?${query}` : '/signup'
}

/** 将秒数格式化为 mm:ss 倒计时文本（如 900 -> 15:00） */
export function formatCountdownClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds))
  const mins = String(Math.floor(clamped / 60)).padStart(2, '0')
  const secs = String(clamped % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

/** 轻量消息模板插值（替换 {key} 占位符） */
export function formatLoginMessage(template: string, vars: Record<string, string | number>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

/** The refusal shown to a member of a suspended workspace; the category falls back to the general one. */
export function suspendedMessage(copy: { readonly suspended: string; readonly suspendedReason_UNSPECIFIED: string }, category: string | undefined): string {
  const reasons: Readonly<Record<string, unknown>> = copy
  const reason = reasons[`suspendedReason_${category}`]
  return formatLoginMessage(copy.suspended, { reason: typeof reason === 'string' ? reason : copy.suspendedReason_UNSPECIFIED })
}
