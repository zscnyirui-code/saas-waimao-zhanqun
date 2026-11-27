// H1-09、H1-10、H1-13、H1-15、H1-22、H1-23、R-012、R-079 模型网关纯函数路由与五条硬规则守卫。

import { AppError, forbidsThirdPartyModel, isDataLevel, requiresCnConsent, requiresRedaction as requiresRedactionForLevel } from '@platform/core'
import type {
  CnProcessingConsentSnapshot,
  ModelEndpointDef,
  ProviderPolicyDef,
  RouteDecision,
  RouteDecisionInput,
  SpendProtectionSnapshot,
  TenantGatewayKeys,
  TenantProviderEligibility,
} from './types.ts'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** H1-15、R-079 校验保护性花费上限（查不到即失败关闭） */
export function assertSpendProtection(spendProtection: SpendProtectionSnapshot | null): void {
  if (spendProtection === null) {
    throw new AppError('budget_exceeded', 'spend protection snapshot is unavailable')
  }
  if (
    !Number.isSafeInteger(spendProtection.tenantDailyCapMicrosUsd) ||
    !Number.isSafeInteger(spendProtection.tenantSpentTodayMicrosUsd) ||
    spendProtection.tenantSpentTodayMicrosUsd >= spendProtection.tenantDailyCapMicrosUsd
  ) {
    throw new AppError('budget_exceeded', 'tenant daily model spend cap exceeded')
  }
  if (
    !Number.isSafeInteger(spendProtection.platformDailyCapMicrosUsd) ||
    !Number.isSafeInteger(spendProtection.platformSpentTodayMicrosUsd) ||
    spendProtection.platformSpentTodayMicrosUsd >= spendProtection.platformDailyCapMicrosUsd
  ) {
    throw new AppError('budget_exceeded', 'platform daily model spend cap exceeded')
  }
  if (spendProtection.taskDailyCapMicrosUsd !== undefined) {
    const taskSpent = spendProtection.taskSpentTodayMicrosUsd ?? 0
    if (
      !Number.isSafeInteger(spendProtection.taskDailyCapMicrosUsd) ||
      !Number.isSafeInteger(taskSpent) ||
      taskSpent >= spendProtection.taskDailyCapMicrosUsd
    ) {
      throw new AppError('budget_exceeded', 'task daily model spend cap exceeded')
    }
  }
}

/** H1-22 校验 CN_DIRECT 端点非公开数据的境内处理同意书 */
function hasValidCnConsent(endpoint: ModelEndpointDef, cnConsent: CnProcessingConsentSnapshot | null): boolean {
  if (cnConsent === null || cnConsent.active !== true) return false
  const providerLower = endpoint.provider.toLowerCase()
  const keyLower = endpoint.key.toLowerCase()
  return cnConsent.providers.some((p) => {
    const normalized = p.trim().toLowerCase()
    return normalized === providerLower || normalized === keyLower
  })
}

function findEligibility(eligibilities: ReadonlyMap<string, TenantProviderEligibility>, provider: string): TenantProviderEligibility | undefined {
  const direct = eligibilities.get(provider)
  if (direct !== undefined) return direct
  const target = provider.toLowerCase()
  for (const [key, entry] of eligibilities.entries()) {
    if (key.toLowerCase() === target || entry.provider.toLowerCase() === target) {
      return entry
    }
  }
  return undefined
}

function findProviderPolicy(providerPolicies: ReadonlyMap<string, ProviderPolicyDef>, provider: string): ProviderPolicyDef | undefined {
  const direct = providerPolicies.get(provider)
  if (direct !== undefined) return direct
  const target = provider.toLowerCase()
  for (const [key, entry] of providerPolicies.entries()) {
    if (key.toLowerCase() === target || entry.provider.toLowerCase() === target) {
      return entry
    }
  }
  return undefined
}

/** H1-05、H1-08 校验受限供应商商户资格；复核到期日当天及之后（today >= reviewDueDate）视同回到 UNKNOWN */
function isEligibilityValid(today: string, eligibility: TenantProviderEligibility | undefined): boolean {
  if (eligibility === undefined || eligibility.status !== 'ELIGIBLE') return false
  if (eligibility.reviewDueDate === null) return true
  if (!ISO_DATE_RE.test(today) || !ISO_DATE_RE.test(eligibility.reviewDueDate)) return false
  return today < eligibility.reviewDueDate
}

/** H1-10 第四条、H1-26 校验发起者所在国家是否在受限供应商支持名单内 */
function isInitiatorCountrySupported(
  endpoint: ModelEndpointDef,
  initiator: RouteDecisionInput['request']['initiator'],
  providerPolicies: ReadonlyMap<string, ProviderPolicyDef>,
): boolean {
  if (endpoint.category !== 'RESTRICTED') return true
  if (initiator.kind !== 'MEMBER' && initiator.kind !== 'BUYER') return true
  if (initiator.country === null) return false

  const country = initiator.country.trim().toUpperCase()
  if (country.length === 0) return false

  const policy = findProviderPolicy(providerPolicies, endpoint.provider)
  if (policy === undefined) return false

  return policy.supportedCountries.some((c) => c.trim().toUpperCase() === country)
}

/** H1-23 解析并校验虚拟网关密钥白名单 */
export function resolveVirtualKeyId(endpoint: ModelEndpointDef, gatewayKeys: TenantGatewayKeys | undefined): string | null {
  if (gatewayKeys === undefined) return null
  if (endpoint.category === 'CN_DIRECT') {
    if (!gatewayKeys.cnAllowedEndpoints.has(endpoint.key) || gatewayKeys.cnKeyId.trim().length === 0) {
      throw new AppError('forbidden', `endpoint ${endpoint.key} is not allowed on cn virtual gateway key`)
    }
    return gatewayKeys.cnKeyId
  }
  if (!gatewayKeys.offshoreAllowedEndpoints.has(endpoint.key) || gatewayKeys.offshoreKeyId.trim().length === 0) {
    throw new AppError('forbidden', `endpoint ${endpoint.key} is not allowed on offshore virtual gateway key`)
  }
  return gatewayKeys.offshoreKeyId
}

/** 校验单个候选端点的能力、状态、硬规则（同意书与资格）、评估门槛与虚拟密钥白名单 */
function validateEndpointCore(endpointKey: string, input: RouteDecisionInput): { endpoint: ModelEndpointDef; virtualKeyId: string | null } {
  const endpoint = input.endpoints.get(endpointKey)
  if (endpoint === undefined) {
    throw new AppError('not_found', `model endpoint not found: ${endpointKey}`)
  }
  if (!endpoint.enabled) {
    throw new AppError('precondition_failed', `model endpoint is disabled: ${endpoint.key}`)
  }
  if (!endpoint.modalities.includes(input.request.modality)) {
    throw new AppError('precondition_failed', `endpoint ${endpoint.key} does not support modality ${input.request.modality}`)
  }
  if (input.request.outputSchema !== undefined && !endpoint.supportsStructuredOutput) {
    throw new AppError('precondition_failed', `endpoint ${endpoint.key} does not support structured output`)
  }

  // H1-10 第三条、H1-22：非公开数据进入境内端点必须有有效同意书且覆盖该供应商
  if (endpoint.category === 'CN_DIRECT' && requiresCnConsent(input.request.dataLevel)) {
    if (!hasValidCnConsent(endpoint, input.cnConsent)) {
      throw new AppError('consent_required', `active CN processing consent is required for ${endpoint.provider}`)
    }
  }

  // H1-05、H1-08、H1-10 第四条：受限类只给核验合资格且复核未到期的商户
  if (endpoint.category === 'RESTRICTED') {
    const eligibility = findEligibility(input.eligibilities, endpoint.provider)
    if (!isEligibilityValid(input.today, eligibility)) {
      throw new AppError('eligibility_required', `tenant is not eligible for restricted provider ${endpoint.provider}`)
    }
  }

  // H1-13 检查类任务最低评估分门槛
  if (input.choice.minEvalScore !== undefined) {
    const score = endpoint.evalScores?.[input.request.taskKey]
    if (typeof score !== 'number' || !Number.isFinite(score) || score < input.choice.minEvalScore) {
      throw new AppError('precondition_failed', `endpoint ${endpoint.key} does not meet eval score threshold for ${input.request.taskKey}`)
    }
  }

  // H1-23 第二道防线：虚拟网关密钥白名单
  const virtualKeyId = resolveVirtualKeyId(endpoint, input.gatewayKeys)
  return { endpoint, virtualKeyId }
}

/** 校验候选端点及发起者地区政策（用于主端点地区回退及备用端点准入判断） */
function validateEndpointWithRegion(endpointKey: string, input: RouteDecisionInput): { endpoint: ModelEndpointDef; virtualKeyId: string | null } {
  const validated = validateEndpointCore(endpointKey, input)
  if (!isInitiatorCountrySupported(validated.endpoint, input.request.initiator, input.providerPolicies)) {
    throw new AppError('eligibility_required', `initiator country is not supported by restricted provider ${validated.endpoint.provider}`)
  }
  return validated
}

/**
 * H1-09 纯函数路由决策：
 * 1) R-012 / H1-10 一：非法级别或 RESTRICTED 立即拒绝；
 * 2) H1-15 / R-079：保护性花费上限失败关闭；
 * 3) H1-10 二~五、H1-13、H1-22、H1-23：主备端点对称校验硬规则、能力、评估分与密钥白名单。
 */
export function selectModelEndpoint(input: RouteDecisionInput): RouteDecision {
  // 规则 1（R-012 / H1-10 一）：RESTRICTED 或损坏的数据级别一律禁入任何第三方模型
  if (!isDataLevel(input.request.dataLevel) || forbidsThirdPartyModel(input.request.dataLevel)) {
    throw new AppError('data_level_forbidden', 'restricted or invalid data level cannot be sent to third-party models')
  }

  // H1-15 / R-079：保护性花费上限（查不到或达上限即拒绝）
  assertSpendProtection(input.spendProtection)

  const needsRedaction = requiresRedactionForLevel(input.request.dataLevel)

  // 主端点基础能力、同意书、资格、评估门槛与白名单校验（不支持地区暂不在此直接报错，留给规则 4 判定是否回退）
  const primary = validateEndpointCore(input.choice.primaryEndpointKey, input)
  const fallbackKey = input.choice.fallbackEndpointKey ?? null

  // 规则 4（H1-10 第四条）：受限端点对成员/买家所在地区不支持时，必须切换合法备用端点或拒绝
  if (!isInitiatorCountrySupported(primary.endpoint, input.request.initiator, input.providerPolicies)) {
    if (fallbackKey === null || fallbackKey === primary.endpoint.key) {
      throw new AppError('eligibility_required', `initiator country is not supported by restricted provider ${primary.endpoint.provider}`)
    }
    // 规则 5（H1-10 第五条）：备用端点同样接受全部硬规则、能力、评估分、白名单与地区校验
    const fallback = validateEndpointWithRegion(fallbackKey, input)
    return {
      selectedEndpoint: fallback.endpoint,
      backupEndpoint: null,
      usedFallbackInRouting: true,
      fallbackReason: 'initiator_unsupported_country',
      requiresRedaction: needsRedaction,
      virtualKeyId: fallback.virtualKeyId,
    }
  }

  // 规则 5（H1-10 第五条）：主端点合规时，仅当备用端点也通过全部硬规则与能力校验才允许挂为 backupEndpoint
  let backupEndpoint: ModelEndpointDef | null = null
  if (fallbackKey !== null && fallbackKey !== primary.endpoint.key) {
    try {
      const backup = validateEndpointWithRegion(fallbackKey, input)
      backupEndpoint = backup.endpoint
    } catch {
      backupEndpoint = null
    }
  }

  return {
    selectedEndpoint: primary.endpoint,
    backupEndpoint,
    usedFallbackInRouting: false,
    requiresRedaction: needsRedaction,
    virtualKeyId: primary.virtualKeyId,
  }
}
