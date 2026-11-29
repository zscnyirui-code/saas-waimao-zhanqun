// 额度池（规格第 3 节）：额度耗尽只冷却、等重置，不换账号。所有函数不修改入参。

const DAY_MS = 86_400_000
const MAX_AHEAD_MS = 7 * DAY_MS

const QUOTA_PATTERNS = [
  /\b429\b/i,
  /rate[ _-]?limit/i,
  /usage limit/i,
  /quota (exceeded|exhausted)/i,
  /exceeded (your )?quota/i,
  /RESOURCE_EXHAUSTED/i,
  /insufficient_quota/i,
  /limit reached/i,
  /额度/,
  /限流/,
]

export function isQuotaText(text) {
  if (typeof text !== 'string' || text === '') return false
  return QUOTA_PATTERNS.some((re) => re.test(text))
}

const UNIT_MS = (u) => {
  const s = u.toLowerCase()
  if (/^(h|hr|hrs|hour|hours)$/.test(s)) return 3_600_000
  if (/^(m|min|mins|minute|minutes)$/.test(s)) return 60_000
  if (/^(s|sec|secs|second|seconds)$/.test(s)) return 1000
  return null
}

function parseDuration(str) {
  // 从开头连续读取“数字+单位”片段，如 "2h 30m"、"1 hour 5 minutes"、"90 seconds"
  const re = /^\s*(?:and\s+|,\s*)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/i
  let rest = str
  let total = 0
  let matched = false
  for (;;) {
    const m = re.exec(rest)
    if (!m) break
    const unit = UNIT_MS(m[2])
    if (unit === null) break
    total += Number(m[1]) * unit
    matched = true
    rest = rest.slice(m[0].length)
  }
  return matched ? total : null
}

export function parseResetAt(text, nowMs) {
  if (typeof text !== 'string' || text === '') return null
  const accept = (t) => (Number.isFinite(t) && t > nowMs && t <= nowMs + MAX_AHEAD_MS ? t : null)

  // 1. 关键词后 40 个字符内的 ISO 8601 时间（必须带 Z 或时区偏移）
  for (const m of text.matchAll(/(reset|until|retry|available)/gi)) {
    const win = text.slice(m.index + m[0].length, m.index + m[0].length + 40)
    const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(win)
    if (iso) {
      const t = Date.parse(iso[0])
      if (!Number.isNaN(t)) return accept(t)
    }
  }

  // 2. Retry-After 秒数
  const ra = /Retry-After:\s*(\d+)/i.exec(text) ?? /retry after (\d+) seconds?/i.exec(text)
  if (ra) return accept(nowMs + Number(ra[1]) * 1000)

  // 3. “try again in / resets in / available in” 后的时长
  for (const m of text.matchAll(/(?:try again|resets?|available) in\s+/gi)) {
    const d = parseDuration(text.slice(m.index + m[0].length))
    if (d !== null) return accept(nowMs + d)
  }
  return null
}

const poolOf = (state, family) => state?.pools?.[family] ?? {}

function withPool(state, family, next) {
  return { ...(state ?? {}), pools: { ...(state?.pools ?? {}), [family]: next } }
}

export function coolDown(state, family, { nowMs, text, defaultCooldownMs } = {}) {
  const prev = poolOf(state, family)
  const resetAt = parseResetAt(text, nowMs) ?? nowMs + defaultCooldownMs
  return withPool(state, family, {
    ...prev,
    cooldownUntil: Math.max(prev.cooldownUntil || 0, resetAt),
    quotaHits: (prev.quotaHits || 0) + 1,
    lastQuotaAt: nowMs,
  })
}

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10)
const monthKey = (ms) => new Date(ms).toISOString().slice(0, 7)

export function recordSpend(state, family, usd, nowMs) {
  const prev = poolOf(state, family)
  const spend = prev.spend ?? {}
  const day = { ...(spend.day ?? {}) }
  const month = { ...(spend.month ?? {}) }
  const d = dayKey(nowMs)
  const mo = monthKey(nowMs)
  day[d] = (day[d] || 0) + usd
  month[mo] = (month[mo] || 0) + usd
  return withPool(state, family, { ...prev, spend: { ...spend, day, month } })
}

export function overBudget(state, family, config, nowMs) {
  const budget = config?.pools?.[family]?.budget
  if (!budget) return false
  const spend = poolOf(state, family).spend ?? {}
  const daily = spend.day?.[dayKey(nowMs)] || 0
  const monthly = spend.month?.[monthKey(nowMs)] || 0
  if (typeof budget.dailyUsd === 'number' && daily >= budget.dailyUsd) return true
  if (typeof budget.monthlyUsd === 'number' && monthly >= budget.monthlyUsd) return true
  return false
}

export function isAvailable(state, family, nowMs, config) {
  const until = poolOf(state, family).cooldownUntil
  if (typeof until === 'number' && until > nowMs) return false
  return !overBudget(state, family, config, nowMs)
}

export function earliestWake(state, families, nowMs) {
  let best = null
  for (const f of families ?? []) {
    const until = poolOf(state, f).cooldownUntil
    if (typeof until === 'number' && until > nowMs && (best === null || until < best)) best = until
  }
  return best
}
