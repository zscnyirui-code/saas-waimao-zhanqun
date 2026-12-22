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

export function auditSelfHostedSpecs(specs: readonly SelfHostedContainerSpec[]): GovernanceAuditResult {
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

    if (spec.upstreamReleaseUrl !== undefined) {
      let validUrl = false
      try {
        const parsed = new URL(spec.upstreamReleaseUrl.trim())
        validUrl = parsed.protocol === 'https:'
      } catch {
        validUrl = false
      }
      if (!validUrl) {
        violations.push({
          serviceKey: spec.key,
          ruleId: 'J5-05',
          detail: `Upstream release URL must be a valid https:// URL (${spec.upstreamReleaseUrl})`,
        })
      }
    }

    let computedAgeDays = spec.releaseAgeDays
    if (spec.upstreamPublishedAt !== undefined) {
      const publishedMs = Date.parse(spec.upstreamPublishedAt)
      if (!Number.isFinite(publishedMs)) {
        violations.push({
          serviceKey: spec.key,
          ruleId: 'J5-05',
          detail: `Invalid upstreamPublishedAt ISO timestamp (${spec.upstreamPublishedAt})`,
        })
        computedAgeDays = Number.NaN
      } else {
        const derivedAgeDays = Math.floor((Date.now() - publishedMs) / 86_400_000)
        computedAgeDays = Number.isFinite(spec.releaseAgeDays) ? Math.min(spec.releaseAgeDays, derivedAgeDays) : derivedAgeDays
      }
    }

    if (!Number.isFinite(computedAgeDays) || computedAgeDays < 14) {
      violations.push({
        serviceKey: spec.key,
        ruleId: 'J5-05',
        detail: `Release age ${computedAgeDays} days is below the 14-day cooldown threshold`,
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

    // 清单来自 JSON，字符串 "false" 等真值不能作为已纳入备份的声明。
    if (spec.includedInUnifiedBackup !== true) {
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
