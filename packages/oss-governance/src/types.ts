// J5-01..15 与 FRZ-07 九个自托管开源系统静态部署治理、摘要锁定、出网白名单、密钥隔离、排除 enterprise 目录与 CycloneDX 1.5 SBOM 生成契约。

import type { OssComponentEntry } from '@platform/adapters'

export type R1SelfHostedServiceKey = 'logto' | 'litellm' | 'lago' | 'novu' | 'chatwoot' | 'trigger_dev' | 'umami' | 'langfuse' | 'hyperswitch'

export interface SelfHostedContainerSpec {
  readonly key: R1SelfHostedServiceKey
  /** J5-05 必须带 @sha256:64位十六进制摘要，禁止裸 tag 或 :latest */
  readonly imageWithDigest: string
  readonly upstreamVersion: string
  /** J5-05 上游发布页 HTTPS URL（可核对来源） */
  readonly upstreamReleaseUrl?: string
  /** J5-05 上游发布时间 ISO 字符串（不手填天数，由加载器动态计算 releaseAgeDays） */
  readonly upstreamPublishedAt?: string
  /** J5-05 发布距今天数（由 upstreamPublishedAt 动态计算；首次部署与升级均须 >= 14 天且无未修高危通告） */
  readonly releaseAgeDays: number
  readonly hasUnpatchedHighCve: boolean
  readonly licenseSpdx: string
  /** J5-04 LiteLLM 与 Chatwoot 必须显式排除专有 enterprise 目录 */
  readonly excludedProprietaryPaths: readonly string[]
  /** J5-06 允许出网的域名白名单（无外网需求的容器为空数组） */
  readonly egressAllowlistDomains: readonly string[]
  /** J5-07 仅注入该服务自身必需的密钥引用名称（模型供应商密钥仅允许出现在 litellm） */
  readonly mountedSecretRefs: readonly string[]
  readonly includedInUnifiedBackup: boolean
  readonly fallbackBuiltinModule: string
}

export interface GovernanceAuditResult {
  readonly compliant: boolean
  readonly checkedServices: number
  readonly violations: readonly {
    readonly serviceKey: string
    readonly ruleId: 'J5-02' | 'J5-04' | 'J5-05' | 'J5-06' | 'J5-07' | 'J5-10' | 'J5-14'
    readonly detail: string
  }[]
}

export interface CycloneDxSbomDocument {
  readonly bomFormat: 'CycloneDX'
  readonly specVersion: '1.5'
  readonly version: number
  readonly metadata: {
    readonly timestamp: string
    readonly component: {
      readonly name: string
      readonly version: string
      readonly type: 'application'
    }
  }
  readonly components: readonly {
    readonly type: 'application' | 'library' | 'container'
    readonly name: string
    readonly version: string
    readonly licenses: readonly { readonly license: { readonly id: string } }[]
    readonly purl: string
    readonly properties: readonly { readonly name: string; readonly value: string }[]
  }[]
}

export interface OssGovernanceEngine {
  /** 加载仓库 infra/selfhosted/selfhosted-stack.json 定义的全部 9 个 R1 有状态自托管系统配置 */
  loadDefaultSelfHostedSpecs(): readonly SelfHostedContainerSpec[]
  /** J5-02..14 全面审计部署清单（摘要锁定、14天冷静期、禁禁用协议、LiteLLM/Chatwoot 排除 enterprise、模型密钥仅归网关、解析器禁外网、纳入备份） */
  auditSelfHostedSpecs(specs: readonly SelfHostedContainerSpec[]): GovernanceAuditResult
  /** J5-02 许可分类判定：allowed / conditional_network_isolated / forbidden */
  classifyLicensePolicy(licenseTextOrSpdx: string): 'ALLOWED' | 'CONDITIONAL_NETWORK_ONLY' | 'FORBIDDEN'
  /** J5-01 自动汇总 OSS_COMPONENT_CATALOG + 9 个自托管容器 + 工作区包生成标准 CycloneDX 1.5 软件物料清单（SBOM） */
  generateCycloneDxSbom(input: {
    readonly generatedAtIso: string
    readonly adapterCatalog?: readonly OssComponentEntry[]
    readonly containerSpecs?: readonly SelfHostedContainerSpec[]
  }): CycloneDxSbomDocument
  /** 导出标准 Docker Compose YAML（带 read_only、cap_drop: ALL、no-new-privileges 与隔离网络声明） */
  renderSelfHostedComposeYaml(specs: readonly SelfHostedContainerSpec[]): string
}
