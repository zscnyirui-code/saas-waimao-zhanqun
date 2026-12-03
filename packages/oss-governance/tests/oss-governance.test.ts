import { OSS_COMPONENT_CATALOG } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { createOssGovernanceEngine } from '../src/index.ts'
import type { R1SelfHostedServiceKey, SelfHostedContainerSpec } from '../src/types.ts'

const EXPECTED_R1_SERVICE_KEYS: readonly R1SelfHostedServiceKey[] = [
  'chatwoot',
  'hyperswitch',
  'lago',
  'langfuse',
  'litellm',
  'logto',
  'novu',
  'trigger_dev',
  'umami',
]

const SHA256_DIGEST_PATTERN = /^.+@sha256:[a-f0-9]{64}$/

function replaceServiceSpec(
  specs: readonly SelfHostedContainerSpec[],
  key: R1SelfHostedServiceKey,
  patch: Partial<SelfHostedContainerSpec>,
): readonly SelfHostedContainerSpec[] {
  return specs.map((spec) => (spec.key === key ? { ...spec, ...patch } : spec))
}

describe('J5-14 / J5-10 默认 9 个 R1 有状态自托管系统完整性与全绿审计', () => {
  it('loadDefaultSelfHostedSpecs 精确包含全部 9 个 R1 服务且具备退路模块与统一备份标记', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    expect(specs).toHaveLength(9)
    const keys = [...specs.map((s) => s.key)].sort()
    expect(keys).toEqual([...EXPECTED_R1_SERVICE_KEYS].sort())

    for (const spec of specs) {
      expect(spec.fallbackBuiltinModule.trim().length).toBeGreaterThan(0)
      expect(spec.includedInUnifiedBackup).toBe(true)
      expect(spec.imageWithDigest).toMatch(SHA256_DIGEST_PATTERN)
      // FIX-M-J5-E 裁定（2026-12-03）：手填的 releaseAgeDays 已从 stack JSON 删除，改断言有来源的上游发布时间满 14 天、发布页为 https
      const release = spec as unknown as { upstreamReleasedAt?: unknown; upstreamReleaseUrl?: unknown }
      const releasedMs = Date.parse(String(release.upstreamReleasedAt))
      expect(Number.isFinite(releasedMs)).toBe(true)
      expect(Date.now() - releasedMs).toBeGreaterThanOrEqual(14 * 24 * 60 * 60 * 1000)
      expect(String(release.upstreamReleaseUrl)).toMatch(/^https:\/\//)
      expect(spec.hasUnpatchedHighCve).toBe(false)
    }
  })

  it('auditSelfHostedSpecs 对默认 9 个系统配置审计全绿', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const result = engine.auditSelfHostedSpecs(specs)

    expect(result.compliant).toBe(true)
    expect(result.checkedServices).toBe(9)
    expect(result.violations).toEqual([])
  })

  it('缺失任一 R1 服务或未纳入统一备份时检出 J5-14 / J5-10 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const missingServiceSpecs = specs.filter((spec) => spec.key !== 'hyperswitch')
    const missingResult = engine.auditSelfHostedSpecs(missingServiceSpecs)
    expect(missingResult.compliant).toBe(false)
    expect(missingResult.violations.some((v) => v.ruleId === 'J5-14')).toBe(true)

    const unbackedSpecs = replaceServiceSpec(specs, 'umami', { includedInUnifiedBackup: false })
    const backupResult = engine.auditSelfHostedSpecs(unbackedSpecs)
    expect(backupResult.compliant).toBe(false)
    expect(backupResult.violations.some((v) => v.ruleId === 'J5-10' && v.serviceKey === 'umami')).toBe(true)
  })
})

describe('J5-05 镜像 @sha256: 摘要锁定与 14 天延迟升级门禁', () => {
  it('镜像使用 :latest 时检出 J5-05 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const mutated = replaceServiceSpec(specs, 'litellm', {
      imageWithDigest: 'ghcr.io/berriai/litellm:latest',
    })

    const result = engine.auditSelfHostedSpecs(mutated)
    expect(result.compliant).toBe(false)
    expect(result.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === 'litellm')).toBe(true)
  })

  it('镜像使用裸版本标签或非 64 位 sha256 摘要时检出 J5-05 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const bareTagSpecs = replaceServiceSpec(specs, 'umami', {
      imageWithDigest: 'ghcr.io/umami-software/umami:postgresql-v2.15.0',
    })
    const bareTagResult = engine.auditSelfHostedSpecs(bareTagSpecs)
    expect(bareTagResult.compliant).toBe(false)
    expect(bareTagResult.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === 'umami')).toBe(true)

    const shortDigestSpecs = replaceServiceSpec(specs, 'logto', {
      imageWithDigest: 'ghcr.io/logto-io/logto@sha256:deadbeef1234',
    })
    const shortDigestResult = engine.auditSelfHostedSpecs(shortDigestSpecs)
    expect(shortDigestResult.compliant).toBe(false)
    expect(shortDigestResult.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === 'logto')).toBe(true)
  })

  // FIX-M-J5-E 裁定（2026-12-03）：冷静期不再读手填的 releaseAgeDays，改按 upstreamReleasedAt 与注入的同一个 now 计算；保持原意（7 天违规、恰好 14 天通过）
  it('镜像发布未满 14 天冷静期（如上游发布 7 天）检出 J5-05 违规，满 14 天允许通过', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const now = new Date('2026-12-01T00:00:00.000Z')
    const dayMs = 24 * 60 * 60 * 1000
    const auditAt = engine.auditSelfHostedSpecs as unknown as (
      s: readonly SelfHostedContainerSpec[],
      opts: { now: Date },
    ) => ReturnType<typeof engine.auditSelfHostedSpecs>
    const releasedAt = (msBeforeNow: number) =>
      ({ upstreamReleasedAt: new Date(now.getTime() - msBeforeNow).toISOString() }) as unknown as Partial<SelfHostedContainerSpec>

    const tooFreshSpecs = replaceServiceSpec(specs, 'litellm', releasedAt(7 * dayMs))
    const tooFreshResult = auditAt(tooFreshSpecs, { now })
    expect(tooFreshResult.compliant).toBe(false)
    expect(tooFreshResult.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === 'litellm')).toBe(true)

    const boundarySpecs = replaceServiceSpec(specs, 'litellm', releasedAt(14 * dayMs))
    const boundaryResult = auditAt(boundarySpecs, { now })
    expect(boundaryResult.compliant).toBe(true)
  })

  it('镜像存在未修复高危 CVE（hasUnpatchedHighCve=true）时检出 J5-05 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const vulnerableSpecs = replaceServiceSpec(specs, 'logto', { hasUnpatchedHighCve: true })

    const result = engine.auditSelfHostedSpecs(vulnerableSpecs)
    expect(result.compliant).toBe(false)
    expect(result.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === 'logto')).toBe(true)
  })
})

describe('J5-04 LiteLLM 与 Chatwoot 强制排除专有 enterprise 目录', () => {
  it('默认配置中 litellm 与 chatwoot 的 excludedProprietaryPaths 均显式包含 enterprise 目录', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const litellm = specs.find((spec) => spec.key === 'litellm')
    const chatwoot = specs.find((spec) => spec.key === 'chatwoot')

    expect(litellm).toBeDefined()
    expect(chatwoot).toBeDefined()
    expect(litellm?.excludedProprietaryPaths.some((p) => p.toLowerCase().includes('enterprise'))).toBe(true)
    expect(chatwoot?.excludedProprietaryPaths.some((p) => p.toLowerCase().includes('enterprise'))).toBe(true)
  })

  it('清空 litellm 或 chatwoot 的 excludedProprietaryPaths 时立即检出 J5-04 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const noLitellmExcl = replaceServiceSpec(specs, 'litellm', { excludedProprietaryPaths: [] })
    const litellmRes = engine.auditSelfHostedSpecs(noLitellmExcl)
    expect(litellmRes.compliant).toBe(false)
    expect(litellmRes.violations.some((v) => v.ruleId === 'J5-04' && v.serviceKey === 'litellm')).toBe(true)

    const noChatwootExcl = replaceServiceSpec(specs, 'chatwoot', { excludedProprietaryPaths: [] })
    const chatwootRes = engine.auditSelfHostedSpecs(noChatwootExcl)
    expect(chatwootRes.compliant).toBe(false)
    expect(chatwootRes.violations.some((v) => v.ruleId === 'J5-04' && v.serviceKey === 'chatwoot')).toBe(true)

    const unrelatedExcl = replaceServiceSpec(specs, 'litellm', { excludedProprietaryPaths: ['docs'] })
    const unrelatedRes = engine.auditSelfHostedSpecs(unrelatedExcl)
    expect(unrelatedRes.compliant).toBe(false)
    expect(unrelatedRes.violations.some((v) => v.ruleId === 'J5-04' && v.serviceKey === 'litellm')).toBe(true)
  })
})

describe('J5-06 出网白名单与 J5-07 密钥最小化隔离', () => {
  it('模型供应商密钥引用挂载到非 litellm 服务时立即检出 J5-07 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const leakedToChatwoot = replaceServiceSpec(specs, 'chatwoot', {
      mountedSecretRefs: ['CHATWOOT_SECRET_KEY_BASE_REF', 'OPENAI_API_KEY_REF'],
    })
    const chatwootRes = engine.auditSelfHostedSpecs(leakedToChatwoot)
    expect(chatwootRes.compliant).toBe(false)
    expect(chatwootRes.violations.some((v) => v.ruleId === 'J5-07' && v.serviceKey === 'chatwoot')).toBe(true)

    const providerRefs = ['ANTHROPIC_API_KEY_REF', 'DEEPSEEK_API_KEY_REF', 'DASHSCOPE_API_KEY_REF', 'MODEL_PROVIDER_API_KEY_REF']
    for (const refName of providerRefs) {
      const leakedToUmami = replaceServiceSpec(specs, 'umami', {
        mountedSecretRefs: ['UMAMI_APP_SECRET_REF', refName],
      })
      const res = engine.auditSelfHostedSpecs(leakedToUmami)
      expect(res.compliant).toBe(false)
      expect(res.violations.some((v) => v.ruleId === 'J5-07' && v.serviceKey === 'umami')).toBe(true)
    }
  })

  it('litellm 自身合法持有模型供应商密钥引用且不触发 J5-07 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const withModelRefs = replaceServiceSpec(specs, 'litellm', {
      mountedSecretRefs: ['LITELLM_MASTER_KEY_REF', 'DEEPSEEK_API_KEY_REF', 'OPENAI_API_KEY_REF'],
    })

    const result = engine.auditSelfHostedSpecs(withModelRefs)
    expect(result.compliant).toBe(true)
    expect(result.violations).toEqual([])
  })

  it('任一服务出网白名单包含通配符 * 或 0.0.0.0/0 时检出 J5-06 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()

    const wildcardSpecs = replaceServiceSpec(specs, 'novu', {
      egressAllowlistDomains: ['*'],
    })
    const wildcardRes = engine.auditSelfHostedSpecs(wildcardSpecs)
    expect(wildcardRes.compliant).toBe(false)
    expect(wildcardRes.violations.some((v) => v.ruleId === 'J5-06' && v.serviceKey === 'novu')).toBe(true)

    const cidrAnySpecs = replaceServiceSpec(specs, 'umami', {
      egressAllowlistDomains: ['0.0.0.0/0'],
    })
    const cidrAnyRes = engine.auditSelfHostedSpecs(cidrAnySpecs)
    expect(cidrAnyRes.compliant).toBe(false)
    expect(cidrAnyRes.violations.some((v) => v.ruleId === 'J5-06' && v.serviceKey === 'umami')).toBe(true)
  })

  it('子域通配符如 *.example.com 同样被视为非法出网白名单并检出 J5-06 违规', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const subWildcardSpecs = replaceServiceSpec(specs, 'langfuse', {
      egressAllowlistDomains: ['*.openai.com'],
    })

    const result = engine.auditSelfHostedSpecs(subWildcardSpecs)
    expect(result.compliant).toBe(false)
    expect(result.violations.some((v) => v.ruleId === 'J5-06' && v.serviceKey === 'langfuse')).toBe(true)
  })
})

describe('J5-02 许可证分类策略与违规拦截', () => {
  it('MIT、Apache-2.0、BSD-3-Clause、ISC、MPL-2.0 分类为 ALLOWED', () => {
    const engine = createOssGovernanceEngine()
    for (const spdx of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', 'ISC', 'MPL-2.0']) {
      expect(engine.classifyLicensePolicy(spdx)).toBe('ALLOWED')
    }
  })

  it('AGPL-3.0-only 与 GPL-3.0-or-later 分类为 CONDITIONAL_NETWORK_ONLY', () => {
    const engine = createOssGovernanceEngine()
    for (const spdx of ['AGPL-3.0-only', 'AGPL-3.0', 'GPL-3.0-or-later']) {
      expect(engine.classifyLicensePolicy(spdx)).toBe('CONDITIONAL_NETWORK_ONLY')
    }
  })

  it('BUSL-1.1、SSPL-1.0、Commons-Clause 及禁商用/多租户条款分类为 FORBIDDEN 并被审计拦截', () => {
    const engine = createOssGovernanceEngine()
    const forbiddenCases = [
      'BUSL-1.1',
      'SSPL-1.0',
      'Apache-2.0 WITH Commons-Clause',
      'Custom License (no multi-tenant hosting allowed)',
      'Proprietary internal use only',
    ]
    for (const licenseText of forbiddenCases) {
      expect(engine.classifyLicensePolicy(licenseText)).toBe('FORBIDDEN')
    }

    const specs = engine.loadDefaultSelfHostedSpecs()
    const forbiddenContainerSpecs = replaceServiceSpec(specs, 'lago', {
      licenseSpdx: 'BUSL-1.1',
    })
    const result = engine.auditSelfHostedSpecs(forbiddenContainerSpecs)
    expect(result.compliant).toBe(false)
    expect(result.violations.some((v) => v.ruleId === 'J5-02' && v.serviceKey === 'lago')).toBe(true)
  })
})

describe('J5-01 CycloneDX 1.5 SBOM 生成与加固 Compose YAML 渲染', () => {
  it('generateCycloneDxSbom 输出 CycloneDX 1.5 文档并包含目录组件、9 个容器镜像与退出方案属性', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const generatedAtIso = '2026-11-28T05:00:00.000Z'

    const sbom = engine.generateCycloneDxSbom({
      generatedAtIso,
      adapterCatalog: OSS_COMPONENT_CATALOG,
      containerSpecs: specs,
    })

    expect(sbom.bomFormat).toBe('CycloneDX')
    expect(sbom.specVersion).toBe('1.5')
    expect(sbom.version).toBeGreaterThanOrEqual(1)
    expect(sbom.metadata.timestamp).toBe(generatedAtIso)
    expect(sbom.metadata.component.type).toBe('application')
    expect(sbom.metadata.component.name.trim().length).toBeGreaterThan(0)

    expect(sbom.components.length).toBeGreaterThanOrEqual(OSS_COMPONENT_CATALOG.length + specs.length)

    for (const component of sbom.components) {
      expect(component.purl.trim().length).toBeGreaterThan(0)
      expect(component.licenses.length).toBeGreaterThan(0)
      expect(component.licenses[0]?.license.id.trim().length).toBeGreaterThan(0)
      const hasExitProp = component.properties.some((p) => (p.name === 'exitStrategy' || p.name === 'fallbackBuiltinModule') && p.value.trim().length > 0)
      expect(hasExitProp).toBe(true)
    }

    for (const spec of specs) {
      const containerFound = sbom.components.some((c) => c.type === 'container' && (c.name.includes(spec.key) || c.purl.includes(spec.key)))
      expect(containerFound).toBe(true)
    }

    const defaultSbom = engine.generateCycloneDxSbom({ generatedAtIso })
    expect(defaultSbom.bomFormat).toBe('CycloneDX')
    expect(defaultSbom.specVersion).toBe('1.5')
    expect(defaultSbom.components.length).toBeGreaterThanOrEqual(18)
  })

  it('renderSelfHostedComposeYaml 输出合法 Compose YAML 且包含 9 个服务、@sha256 镜像与安全加固项', () => {
    const engine = createOssGovernanceEngine()
    const specs = engine.loadDefaultSelfHostedSpecs()
    const yaml = engine.renderSelfHostedComposeYaml(specs)

    expect(yaml).toContain('services:')
    expect(yaml).not.toContain(':latest')
    expect(yaml).toContain('networks:')
    expect(yaml).toContain('read_only')
    expect(yaml).toContain('cap_drop')
    expect(yaml).toContain('ALL')
    expect(yaml).toContain('no-new-privileges:true')

    for (const spec of specs) {
      expect(yaml).toContain(`${spec.key}:`)
      expect(yaml).toContain(spec.imageWithDigest)
    }

    const noNewPrivMatches = yaml.match(/no-new-privileges:true/g) ?? []
    expect(noNewPrivMatches.length).toBeGreaterThanOrEqual(9)
  })
})
