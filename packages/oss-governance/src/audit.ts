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

/** 发布页必须是 https，且 URL（解码后）含版本号（版本号边界匹配） */
export function releaseUrlMatchesVersion(rawUrl: unknown, version: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || version.trim().length === 0) return false
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
  let decoded = url.pathname
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    // 保持未解码路径
  }
  const esc = version.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^0-9.])${esc}($|[^0-9])`).test(decoded)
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
    const releasedMs = typeof releasedAtRaw === 'string' && releasedAtRaw.trim() ? Date.parse(releasedAtRaw) : Number.NaN
    if (!Number.isFinite(releasedMs)) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Upstream release time is missing or unparseable (${String(releasedAtRaw)})`,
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
