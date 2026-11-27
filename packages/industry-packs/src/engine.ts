// B6 纯数据驱动行业包引擎（R-024）：不包含任何特定行业硬编码，任何符合 IndustryPack 契约的新行业均可完整跑通。

import { AppError } from '@platform/core'
import { GLOBAL_ATTRIBUTES } from './global-attributes.ts'
import type {
  AttributeDef,
  ClaimCheckContext,
  ClaimViolation,
  HighRiskProductFlag,
  IndustryPack,
  IndustryPackRegistry,
  OnboardingPackConfig,
  PackVersionDiff,
  SubcategoryDef,
  TargetMarket,
  TenantCustomAttributeInput,
} from './types.ts'
import { TARGET_MARKETS } from './types.ts'

/** 语义化版本号解析与比较（B6-15） */
function parseSemver(version: string): readonly [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0] ?? ''
  const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10))
  const major = parts[0]
  const minor = parts[1]
  const patch = parts[2]
  if (
    parts.length !== 3 ||
    major === undefined ||
    minor === undefined ||
    patch === undefined ||
    Number.isNaN(major) ||
    Number.isNaN(minor) ||
    Number.isNaN(patch)
  ) {
    throw new AppError('invalid_input', `Invalid semver version: ${version}`)
  }
  return [major, minor, patch]
}

function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const [aMaj, aMin, aPat] = parseSemver(a)
  const [bMaj, bMin, bPat] = parseSemver(b)
  if (aMaj !== bMaj) return aMaj < bMaj ? -1 : 1
  if (aMin !== bMin) return aMin < bMin ? -1 : 1
  if (aPat !== bPat) return aPat < bPat ? -1 : 1
  return 0
}

/** 校验并查找行业包与细分品类 */
function requirePackAndSubcategory(
  registry: IndustryPackRegistry,
  packCode: string,
  subcategoryCode: string,
): { readonly pack: IndustryPack; readonly subcategory: SubcategoryDef } {
  const pack = registry.get(packCode)
  if (!pack) {
    throw new AppError('not_found', `Industry pack not found: ${packCode}`)
  }
  const subcategory = pack.subcategories.find((s) => s.code === subcategoryCode)
  if (!subcategory) {
    throw new AppError('not_found', `Subcategory ${subcategoryCode} not found in pack ${packCode}`)
  }
  return { pack, subcategory }
}

/** B6-01 / B6-15 创建纯数据驱动行业包注册表，支持多版本共存与最新语义化版本检索 */
export function createIndustryPackRegistry(packs?: readonly IndustryPack[]): IndustryPackRegistry {
  const store = new Map<string, Map<string, IndustryPack>>()

  const register = (pack: IndustryPack): void => {
    const code = pack.code.trim()
    const version = pack.version.trim()
    if (!code || !version) {
      throw new AppError('invalid_input', 'Industry pack code and version are required')
    }
    parseSemver(version)
    let versionMap = store.get(code)
    if (!versionMap) {
      versionMap = new Map<string, IndustryPack>()
      store.set(code, versionMap)
    }
    versionMap.set(version, pack)
  }

  const get = (code: string, version?: string): IndustryPack | null => {
    const versionMap = store.get(code)
    if (!versionMap || versionMap.size === 0) return null
    if (version !== undefined) {
      return versionMap.get(version) ?? null
    }
    let latest: IndustryPack | null = null
    for (const candidate of versionMap.values()) {
      if (!latest || compareSemver(latest.version, candidate.version) < 0) {
        latest = candidate
      }
    }
    return latest
  }

  const list = (): readonly IndustryPack[] => {
    const result: IndustryPack[] = []
    for (const code of store.keys()) {
      const latest = get(code)
      if (latest) result.push(latest)
    }
    return result
  }

  const globalAttributes = (): readonly AttributeDef[] => [...GLOBAL_ATTRIBUTES]

  if (packs) {
    for (const pack of packs) {
      register(pack)
    }
  }

  return { register, get, list, globalAttributes }
}

/** B6-07 租户自定义属性防绕过规范化：未传或传入 LOW 时强制提升至 MEDIUM，传入 HIGH 保留 HIGH */
export function normalizeTenantCustomAttribute(input: TenantCustomAttributeInput): AttributeDef {
  const key = input.key.trim()
  if (!key) {
    throw new AppError('invalid_input', 'Custom attribute key must not be empty')
  }
  const normalizedRisk = input.riskLevel === 'HIGH' ? 'HIGH' : 'MEDIUM'
  return {
    key,
    layer: 'TENANT_CUSTOM',
    valueType: input.valueType,
    ...(input.unit !== undefined ? { unit: input.unit } : {}),
    required: input.required ?? false,
    riskLevel: normalizedRisk,
    labels: { 'zh-CN': input.nameZh, en: input.nameEn },
  }
}

/** B6-01 / B6-07 按 GLOBAL → FAMILY → SUBCATEGORY → TENANT_CUSTOM 四层顺序合并属性字典 */
export function resolveAttributesForCategory(
  registry: IndustryPackRegistry,
  packCode: string,
  subcategoryCode: string,
  customAttrs?: readonly TenantCustomAttributeInput[],
): AttributeDef[] {
  const { pack } = requirePackAndSubcategory(registry, packCode, subcategoryCode)

  const byKey = new Map<string, AttributeDef>()
  const appendAttrs = (attrs: readonly AttributeDef[]): void => {
    for (const attr of attrs) {
      byKey.set(attr.key, attr)
    }
  }

  appendAttrs(registry.globalAttributes())
  appendAttrs(pack.attributes.filter((a) => a.layer === 'FAMILY'))
  appendAttrs(pack.attributes.filter((a) => a.layer === 'SUBCATEGORY' && a.subcategoryCode === subcategoryCode))
  if (customAttrs && customAttrs.length > 0) {
    appendAttrs(customAttrs.map(normalizeTenantCustomAttribute))
  }

  return Array.from(byKey.values())
}

/** B6-05 / B6-06 声明措辞与高风险事实规则扫描 */
export function evaluateIndustryClaims(
  registry: IndustryPackRegistry,
  packCode: string,
  subcategoryCode: string,
  text: string,
  context?: ClaimCheckContext,
): ClaimViolation[] {
  const { pack } = requirePackAndSubcategory(registry, packCode, subcategoryCode)
  const verifiedSet = new Set(context?.verifiedEvidences ?? [])
  const violations: ClaimViolation[] = []

  for (const rule of pack.claimRules) {
    if (rule.subcategoryCodes && rule.subcategoryCodes.length > 0 && !rule.subcategoryCodes.includes(subcategoryCode)) {
      continue
    }
    if (rule.forbiddenProductScopes && rule.forbiddenProductScopes.length > 0) {
      if (!context?.productScope || !rule.forbiddenProductScopes.includes(context.productScope)) {
        continue
      }
    }
    if (rule.requiredEvidenceKind && verifiedSet.has(rule.requiredEvidenceKind)) {
      continue
    }

    const flags = (rule.flags ?? 'i').replace(/g/g, '')
    const regex = new RegExp(rule.pattern, flags)
    const match = regex.exec(text)
    if (!match) continue

    violations.push({
      ruleId: rule.id,
      code: rule.code,
      action: rule.action,
      matchedText: match[0],
      message: rule.message,
    })
  }

  return violations
}

/** B6-09 / B6-01~11 按行业与细分品类生成开通向导动态配置 */
export function generateOnboardingConfig(
  registry: IndustryPackRegistry,
  packCode: string,
  subcategoryCode: string,
  customAttrs?: readonly TenantCustomAttributeInput[],
): OnboardingPackConfig {
  const { pack, subcategory } = requirePackAndSubcategory(registry, packCode, subcategoryCode)
  const attributes = resolveAttributesForCategory(registry, packCode, subcategoryCode, customAttrs)

  const certMap: Record<TargetMarket, string[]> = {
    EU: [],
    US: [],
    UK: [],
    AU: [],
    JP: [],
    ASEAN: [],
    GLOBAL: [],
  }

  for (const market of TARGET_MARKETS) {
    const seen = new Set<string>()
    for (const entry of pack.certMatrix) {
      if (entry.market !== market) continue
      if (entry.subcategoryCodes && entry.subcategoryCodes.length > 0 && !entry.subcategoryCodes.includes(subcategoryCode)) {
        continue
      }
      for (const cert of entry.certifications) {
        if (!seen.has(cert)) {
          seen.add(cert)
          certMap[market].push(cert)
        }
      }
    }
  }

  const highRiskFlags: HighRiskProductFlag[] = Array.from(new Set(subcategory.highRiskFlags))

  return {
    packCode: pack.code,
    packVersion: pack.version,
    subcategory,
    attributes,
    recommendedCertifications: certMap,
    inquiryFields: [...pack.inquiryFields],
    pagePresets: pack.pagePresets,
    socialDefaultRequiresConfirmation: !subcategory.evaluated,
    effectiveHighRiskFlags: highRiskFlags,
  }
}

/** B6-15 行业包版本对比与升级差异计算 */
export function diffPackVersions(older: IndustryPack, newer: IndustryPack): PackVersionDiff {
  if (older.code !== newer.code) {
    throw new AppError('invalid_input', `Cannot diff different industry packs: ${older.code} vs ${newer.code}`)
  }

  const versionOrder = compareSemver(newer.version, older.version)

  const olderAttrMap = new Map(older.attributes.map((a) => [a.key, a]))
  const newerAttrMap = new Map(newer.attributes.map((a) => [a.key, a]))

  const addedAttributes: string[] = []
  const removedAttributes: string[] = []
  const riskChangedAttributes: { readonly key: string; readonly from: AttributeDef['riskLevel']; readonly to: AttributeDef['riskLevel'] }[] = []

  for (const [key, newAttr] of newerAttrMap.entries()) {
    const oldAttr = olderAttrMap.get(key)
    if (!oldAttr) {
      addedAttributes.push(key)
    } else if (oldAttr.riskLevel !== newAttr.riskLevel) {
      riskChangedAttributes.push({ key, from: oldAttr.riskLevel, to: newAttr.riskLevel })
    }
  }

  for (const key of olderAttrMap.keys()) {
    if (!newerAttrMap.has(key)) {
      removedAttributes.push(key)
    }
  }

  const olderSubCodes = new Set(older.subcategories.map((s) => s.code))
  const addedSubcategories = newer.subcategories.filter((s) => !olderSubCodes.has(s.code)).map((s) => s.code)

  const olderRuleIds = new Set(older.claimRules.map((r) => r.id))
  const newerRuleIds = new Set(newer.claimRules.map((r) => r.id))
  const addedClaimRules = newer.claimRules.filter((r) => !olderRuleIds.has(r.id)).map((r) => r.id)
  const removedClaimRules = older.claimRules.filter((r) => !newerRuleIds.has(r.id)).map((r) => r.id)

  return {
    packCode: older.code,
    fromVersion: older.version,
    toVersion: newer.version,
    versionOrder,
    addedAttributes,
    removedAttributes,
    riskChangedAttributes,
    addedSubcategories,
    addedClaimRules,
    removedClaimRules,
  }
}
