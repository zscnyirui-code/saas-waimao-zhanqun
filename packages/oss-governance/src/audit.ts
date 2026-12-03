import { classifyLicensePolicy } from './license-policy.ts'
import type { GovernanceAuditResult, R1SelfHostedServiceKey, SelfHostedContainerSpec } from './types.ts'

export const REQUIRED_R1_SERVICE_KEYS: readonly R1SelfHostedServiceKey[] = [
  'logto',
  'litellm',
  'lago',
  'novu',
  'chatwoot',
  'trigger_dev',
  'umami',
  'langfuse',
  'hyperswitch',
]

const SHA256_DIGEST_PATTERN = /^[^\s@]+@sha256:[a-f0-9]{64}$/

const MODEL_PROVIDER_SECRET_PATTERN =
  /(?:^|_)(?:OPENAI|ANTHROPIC|DEEPSEEK|DASHSCOPE|QWEN|GEMINI|GOOGLE_AI|VERTEX|AZURE_OPENAI|COHERE|MISTRAL|GROQ|TOGETHER|OPENROUTER|BEDROCK|MODEL_PROVIDER|LLM_PROVIDER)(?:_|$)/i

const PROPRIETARY_PATH_REQUIRED_SERVICES = new Set<R1SelfHostedServiceKey>(['litellm', 'chatwoot'])

function isWildcardOrUnsafeEgress(domain: string): boolean {
  const trimmed = domain.trim()
  if (!trimmed || /\s/.test(trimmed)) return true
  if (trimmed.includes('*')) return true
  return trimmed === '0.0.0.0/0' || trimmed === '::/0' || trimmed === '0.0.0.0'
}

const DAY_MS = 24 * 60 * 60 * 1000

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i

/** 发布时间：Date，或带 Z / 显式时区偏移的 ISO 8601 字符串；其他一律无效（返回 null） */
export function parseReleaseTime(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw : null
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!ISO_WITH_ZONE.test(text)) return null
  const d = new Date(text)
  return Number.isFinite(d.getTime()) ? d : null
}

/** tag 解码后以版本号结尾，且版本号前面是开头、v/V 或 @ */
function tagMatchesVersion(tag: string, version: string): boolean {
  if (!tag.endsWith(version)) return false
  const prefix = tag.slice(0, tag.length - version.length)
  return prefix === '' || prefix === 'v' || prefix === 'V' || prefix.endsWith('@')
}

function repoSlug(repoUrl: string): string | null {
  try {
    const u = new URL(repoUrl.trim())
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com') return null
    const m = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname)
    return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * 发布页校验：只认 https://github.com/<org>/<repo>/releases/tag/<tag>（<tag> 为单段，解码后以版本号结尾，前缀只能是开头、v、V 或 @）
 * 或 https://pypi.org/project/<name>/<version>/。给了 repoUrl 时，github 发布页的 org/repo 必须与它一致（大小写不敏感）。
 * 通过返回规范化后的 href，否则返回 null。
 */
export function parseReleasePage(rawUrl: unknown, version: string, repoUrl?: string): string | null {
  const ver = typeof version === 'string' ? version.trim() : ''
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || ver.length === 0) return null
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.search !== '' || url.hash !== '') return null
  const host = url.hostname.toLowerCase()
  if (host === 'github.com') {
    const m = /^\/([^/]+)\/([^/]+)\/releases\/tag\/([^/]+)\/?$/.exec(url.pathname)
    if (!m) return null
    if (repoUrl !== undefined && repoSlug(repoUrl) !== `${m[1]}/${m[2]}`.toLowerCase()) return null
    let tag: string
    try {
      tag = decodeURIComponent(m[3] ?? '')
    } catch {
      return null
    }
    return tagMatchesVersion(tag, ver) ? url.href : null
  }
  if (host === 'pypi.org') {
    const m = /^\/project\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname)
    return m && m[2] === ver ? url.href : null
  }
  return null
}

export function releaseUrlMatchesVersion(rawUrl: unknown, version: string): boolean {
  return parseReleasePage(rawUrl, version) !== null
}

export function auditSelfHostedSpecs(specs: readonly SelfHostedContainerSpec[], opts?: { readonly now?: Date }): GovernanceAuditResult {
  const nowMs = (opts?.now ?? new Date()).getTime()
  const violations: {
    readonly serviceKey: string
    readonly ruleId: 'J5-02' | 'J5-04' | 'J5-05' | 'J5-06' | 'J5-07' | 'J5-10' | 'J5-14'
    readonly detail: string
  }[] = []

  const seenKeys = new Set<string>()
  for (const spec of specs) {
    if (seenKeys.has(spec.key)) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-14',
        detail: `Duplicate R1 service definition: ${spec.key}`,
      })
    }
    seenKeys.add(spec.key)

    if (spec.fallbackBuiltinModule.trim().length === 0) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-14',
        detail: `Missing fallbackBuiltinModule for ${spec.key}`,
      })
    }

    if (/:latest(?:@|$)/i.test(spec.imageWithDigest) || !SHA256_DIGEST_PATTERN.test(spec.imageWithDigest)) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Image must be pinned with @sha256:64-hex digest and never use :latest (${spec.imageWithDigest})`,
      })
    }

    if (!releaseUrlMatchesVersion(spec.upstreamReleaseUrl, spec.upstreamVersion)) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Upstream release page must be an https URL containing version ${spec.upstreamVersion} (${String(spec.upstreamReleaseUrl)})`,
      })
    }

    const releasedAtRaw: unknown = spec.upstreamReleasedAt
    const releasedMs = parseReleaseTime(releasedAtRaw)?.getTime() ?? Number.NaN
    if (!Number.isFinite(releasedMs)) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Upstream release time is missing, unparseable or lacks a Z/UTC-offset (${String(releasedAtRaw)})`,
      })
    } else if (releasedMs > nowMs) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Upstream release time ${spec.upstreamReleasedAt} is in the future`,
      })
    } else if (nowMs - releasedMs < 14 * DAY_MS) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Release ${spec.upstreamReleasedAt} is less than the 14-day cooldown threshold old`,
      })
    }

    if (spec.hasUnpatchedHighCve) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Service ${spec.key} has unpatched high/critical CVE`,
      })
    }

    if (classifyLicensePolicy(spec.licenseSpdx) === 'FORBIDDEN') {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-02',
        detail: `Forbidden license policy: ${spec.licenseSpdx}`,
      })
    }

    if (PROPRIETARY_PATH_REQUIRED_SERVICES.has(spec.key) && !spec.excludedProprietaryPaths.some((entry) => entry.toLowerCase().includes('enterprise'))) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-04',
        detail: `${spec.key} must explicitly exclude proprietary enterprise directory`,
      })
    }

    for (const domain of spec.egressAllowlistDomains) {
      if (isWildcardOrUnsafeEgress(domain)) {
        violations.push({
          serviceKey: spec.key,
          ruleId: 'J5-06',
          detail: `Wildcard or unrestricted egress allowlist entry is forbidden: ${domain}`,
        })
      }
    }

    for (const secretRef of spec.mountedSecretRefs) {
      const trimmed = secretRef.trim()
      if (!trimmed) {
        violations.push({
          serviceKey: spec.key,
          ruleId: 'J5-07',
          detail: `Empty secret reference in ${spec.key}`,
        })
        continue
      }
      if (spec.key !== 'litellm' && MODEL_PROVIDER_SECRET_PATTERN.test(trimmed)) {
        violations.push({
          serviceKey: spec.key,
          ruleId: 'J5-07',
          detail: `Model provider credential ref ${trimmed} is only permitted on litellm`,
        })
      }
    }

    if (!spec.includedInUnifiedBackup) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-10',
        detail: `Stateful service ${spec.key} must be included in unified backup`,
      })
    }
  }

  for (const requiredKey of REQUIRED_R1_SERVICE_KEYS) {
    if (!seenKeys.has(requiredKey)) {
      violations.push({
        serviceKey: requiredKey,
        ruleId: 'J5-14',
        detail: `Missing required R1 self-hosted service: ${requiredKey}`,
      })
    }
  }

  return Object.freeze({
    compliant: violations.length === 0,
    checkedServices: specs.length,
    violations: Object.freeze(violations.map((v) => Object.freeze(v))),
  })
}
