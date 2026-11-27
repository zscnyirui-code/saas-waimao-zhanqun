// B6 行业包类型契约：把行业知识做成纯数据，不把特定两个行业写死进代码（B6 验收、R-024）。
// 任何新行业只要满足 IndustryPack 结构并注册进 IndustryPackRegistry，即可跑通属性解析、声明扫描与开通向导。

import type { FactRiskLevel } from '@platform/core'

export const ATTRIBUTE_LAYERS = ['GLOBAL', 'FAMILY', 'SUBCATEGORY', 'TENANT_CUSTOM'] as const
export type AttributeLayer = (typeof ATTRIBUTE_LAYERS)[number]

export const ATTRIBUTE_VALUE_TYPES = ['text', 'number', 'range', 'enum', 'date', 'boolean', 'list'] as const
export type AttributeValueType = (typeof ATTRIBUTE_VALUE_TYPES)[number]

/** B6-06 声明风险高的六类产品特征：命中其一，相关安全与功效声明一律按 HIGH 风险事实处理 */
export const HIGH_RISK_PRODUCT_FLAGS = ['lithium_battery', 'wireless_radio', 'food_contact', 'health_sanitizing', 'heating_blade', 'children_use'] as const
export type HighRiskProductFlag = (typeof HIGH_RISK_PRODUCT_FLAGS)[number]

export const TARGET_MARKETS = ['EU', 'US', 'UK', 'AU', 'JP', 'ASEAN', 'GLOBAL'] as const
export type TargetMarket = (typeof TARGET_MARKETS)[number]

export interface LocalizedLabel {
  readonly 'zh-CN': string
  readonly en: string
}

export interface AttributeEnumOption {
  readonly code: string
  readonly labels: LocalizedLabel
}

/** B6-01 三层属性定义（加 B6-07 租户自定义属性） */
export interface AttributeDef {
  readonly key: string
  readonly layer: AttributeLayer
  readonly familyCode?: string
  readonly subcategoryCode?: string
  readonly valueType: AttributeValueType
  readonly unit?: string
  readonly allowedUnits?: readonly string[]
  readonly enumOptions?: readonly AttributeEnumOption[]
  readonly required: boolean
  readonly riskLevel: FactRiskLevel
  readonly labels: LocalizedLabel
}

/** 租户自建属性输入（B6-07）：默认至少 MEDIUM 风险，不允许商户自己标成 LOW 来绕过核验 */
export interface TenantCustomAttributeInput {
  readonly key: string
  readonly nameZh: string
  readonly nameEn: string
  readonly valueType: AttributeValueType
  readonly unit?: string
  readonly required?: boolean
  readonly riskLevel?: FactRiskLevel
}

/** 细分品类定义（B6-02、B6-03、B6-06、B6-09） */
export interface SubcategoryDef {
  readonly code: string
  readonly labels: LocalizedLabel
  /** 是否已有评估集覆盖（B6-09：未经评估的细分品类，建站可用，社媒默认改为逐条人工确认） */
  readonly evaluated: boolean
  readonly highRiskFlags: readonly HighRiskProductFlag[]
}

/** B6-04 认证矩阵条目：市场 × 品类 → 常见认证提示（以商户实际持有的证书为准） */
export interface CertMatrixEntry {
  readonly market: TargetMarket
  /** 为空表示该行业全品类通用 */
  readonly subcategoryCodes?: readonly string[]
  readonly certifications: readonly string[]
  readonly note: LocalizedLabel
}

export type ClaimViolationAction = 'BLOCK' | 'REQUIRE_HIGH_RISK_FACT'

/**
 * B6-05、B6-06 声明措辞与证据规则：
 * 例如禁止小家电写 FDA approved、禁止写“某机构颁发的 CE 证书”、区分整机 UL Listed 与部件 UL Recognized、
 * Energy Star / DLC 须在公开名录内、品牌光源或驱动须有采购或授权证明、功效除菌声明须有检测报告。
 */
export interface ClaimRule {
  readonly id: string
  readonly code: string
  readonly pattern: string
  readonly flags?: string
  /** 限定适用的细分品类；不填表示本行业全品类适用 */
  readonly subcategoryCodes?: readonly string[]
  /** 仅当产品不是该角色时报错（如 UL Recognized 用在 whole_product 上报错） */
  readonly forbiddenProductScopes?: readonly ('whole_product' | 'component')[]
  /** 若上下文提供了这类已核验证据或名录凭证，则放行；未填表示无论如何该措辞本身就是错误表述（如 FDA approved） */
  readonly requiredEvidenceKind?: 'test_report' | 'public_directory_listing' | 'brand_supply_authorization'
  readonly action: ClaimViolationAction
  readonly message: LocalizedLabel
}

/** B6-11 询价表单专属字段预设 */
export interface InquiryFieldPreset {
  readonly key: string
  readonly fieldType: 'text' | 'number' | 'select' | 'multiselect'
  readonly required: boolean
  readonly labels: LocalizedLabel
  readonly options?: readonly AttributeEnumOption[]
}

/** B6-10 页面与区块预设 */
export interface IndustryPagePresets {
  readonly categoryLayout: 'grid-filter' | 'spec-table' | 'application-scene'
  readonly productSpecGroupOrder: readonly string[]
  readonly faqSeeds: readonly { readonly question: LocalizedLabel; readonly answerTemplate: LocalizedLabel }[]
}

/** B6-12 行业术语种子 */
export interface GlossarySeed {
  readonly termKey: string
  readonly zhCN: string
  readonly en: string
}

/** B6-13 社媒内容支柱 */
export interface ContentPillar {
  readonly code: string
  readonly labels: LocalizedLabel
}

/** B6-14 种子评估集元数据（14 调试 + 6 终测隔离） */
export interface EvalCaseAllocation {
  readonly caseId: string
  readonly subcategoryCode: string
  readonly country: 'MY' | 'SG' | 'VN'
  readonly sourceLanguage: 'zh-CN' | 'en'
  readonly qualityTier: 'clean' | 'messy' | 'sparse'
  readonly split: 'dev' | 'holdout'
}

/** 单个行业的完整数据包（B6-01 至 B6-15） */
export interface IndustryPack {
  readonly code: string
  readonly version: string
  readonly labels: LocalizedLabel
  readonly subcategories: readonly SubcategoryDef[]
  /** 品类族共用属性 + 各细分品类属性（GLOBAL 通用层由注册表统一合并） */
  readonly attributes: readonly AttributeDef[]
  readonly certMatrix: readonly CertMatrixEntry[]
  readonly claimRules: readonly ClaimRule[]
  readonly inquiryFields: readonly InquiryFieldPreset[]
  readonly pagePresets: IndustryPagePresets
  readonly glossarySeeds: readonly GlossarySeed[]
  readonly contentPillars: readonly ContentPillar[]
  readonly evalAllocations?: readonly EvalCaseAllocation[]
}

export interface ClaimCheckContext {
  readonly productScope?: 'whole_product' | 'component'
  /** 当前条目已绑定且已确认的证据种类 */
  readonly verifiedEvidences?: readonly ('test_report' | 'public_directory_listing' | 'brand_supply_authorization')[]
  /** 额外显式声明的产品高风险特征 */
  readonly extraHighRiskFlags?: readonly HighRiskProductFlag[]
}

export interface ClaimViolation {
  readonly ruleId: string
  readonly code: string
  readonly action: ClaimViolationAction
  readonly matchedText: string
  readonly message: LocalizedLabel
}

/** B6-09 + B6-01~11 开通向导按行业与细分品类生成的动态配置 */
export interface OnboardingPackConfig {
  readonly packCode: string
  readonly packVersion: string
  readonly subcategory: SubcategoryDef
  readonly attributes: readonly AttributeDef[]
  readonly recommendedCertifications: Readonly<Record<TargetMarket, readonly string[]>>
  readonly inquiryFields: readonly InquiryFieldPreset[]
  readonly pagePresets: IndustryPagePresets
  /** B6-09：未经评估的细分品类，社媒默认强制逐条确认 */
  readonly socialDefaultRequiresConfirmation: boolean
  readonly effectiveHighRiskFlags: readonly HighRiskProductFlag[]
}

/** B6-15 行业包版本升级差异 */
export interface PackVersionDiff {
  readonly packCode: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly versionOrder: -1 | 0 | 1
  readonly addedAttributes: readonly string[]
  readonly removedAttributes: readonly string[]
  readonly riskChangedAttributes: readonly { readonly key: string; readonly from: FactRiskLevel; readonly to: FactRiskLevel }[]
  readonly addedSubcategories: readonly string[]
  readonly addedClaimRules: readonly string[]
  readonly removedClaimRules: readonly string[]
}

export interface IndustryPackRegistry {
  register(pack: IndustryPack): void
  get(code: string, version?: string): IndustryPack | null
  list(): readonly IndustryPack[]
  globalAttributes(): readonly AttributeDef[]
}
