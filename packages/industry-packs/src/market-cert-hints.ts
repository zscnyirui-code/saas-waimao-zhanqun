// B4-11 产品目标市场认证提示只读查询：
// 严格只读取行业包 certMatrix 中已有的常见认证参考提示，返回深冻结只读对象，
// 明确标记为“行业常见参考提示 / 未核实认证状态”，绝不声称商户或产品已取得任何认证。

import type { IndustryPackRegistry, LocalizedLabel, TargetMarket } from './types.ts'

export type MarketCertHintClaimStatus = 'unverified_reference_only'

export const MARKET_CERT_HINTS_DISCLAIMER: LocalizedLabel = Object.freeze({
  'zh-CN':
    '以下内容仅为目标市场常见认证参考提示，来源为行业包预置矩阵，不代表该产品或商户已取得或核实任何认证。实际出口合规须以商户持有的有效证书及检测报告为准。',
  en: 'Reference hints only from the industry pack matrix. This does not state or verify that the product or merchant holds any certification. Actual compliance must be confirmed against valid certificates and test reports held by the merchant.',
})

export interface MarketCertHintItem {
  readonly market: TargetMarket
  /** null 表示该条提示适用于该行业全品类 */
  readonly subcategoryCodes: readonly string[] | null
  readonly certifications: readonly string[]
  readonly note: LocalizedLabel
  readonly claimStatus: MarketCertHintClaimStatus
  readonly isProductCertified: false
  readonly source: 'industry_pack_cert_matrix'
}

export interface MarketCertHintsQuery {
  readonly packCode: string
  readonly version?: string
  readonly targetMarkets?: readonly TargetMarket[]
  readonly subcategoryCode?: string
}

export interface MarketCertHintsResult {
  readonly ok: true
  readonly packCode: string
  readonly packVersion: string
  readonly targetMarkets: readonly TargetMarket[]
  readonly subcategoryCode: string | null
  readonly hints: readonly MarketCertHintItem[]
  readonly claimStatus: MarketCertHintClaimStatus
  readonly isProductCertified: false
  readonly disclaimer: LocalizedLabel
}

export type MarketCertHintsErrorCode = 'INVALID_INPUT' | 'UNKNOWN_INDUSTRY_PACK'

export interface MarketCertHintsError {
  readonly ok: false
  readonly errorCode: MarketCertHintsErrorCode
  readonly packCode: string
  readonly message: LocalizedLabel
}

export type MarketCertHintsResponse = MarketCertHintsResult | MarketCertHintsError

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value)
  }
  for (const key of Reflect.ownKeys(value)) {
    const prop = (value as Record<PropertyKey, unknown>)[key]
    if (prop !== null && typeof prop === 'object' && !Object.isFrozen(prop)) {
      deepFreeze(prop)
    }
  }
  return value
}

/**
 * B4-11 按行业包与可选目标市场/细分品类只读查询认证参考提示。
 * - 只读访问行业包内置 `certMatrix`，克隆并深冻结返回结果，杜绝调用方污染行业包定义。
 * - 始终标记 `claimStatus: 'unverified_reference_only'` 与 `isProductCertified: false`。
 * - 未知行业包或非法输入返回明确错误码；目标市场无匹配条目时确定性返回空数组。
 */
export function queryMarketCertHintsFromRegistry(registry: IndustryPackRegistry, query: MarketCertHintsQuery): MarketCertHintsResponse {
  const packCode = typeof query?.packCode === 'string' ? query.packCode.trim() : ''
  if (!packCode) {
    return deepFreeze({
      ok: false,
      errorCode: 'INVALID_INPUT',
      packCode: '',
      message: {
        'zh-CN': '必须提供有效的行业包编码（packCode）',
        en: 'A non-empty industry pack code (packCode) is required',
      },
    })
  }

  const version = typeof query.version === 'string' && query.version.trim() ? query.version.trim() : undefined
  const pack = registry.get(packCode, version)
  if (!pack) {
    return deepFreeze({
      ok: false,
      errorCode: 'UNKNOWN_INDUSTRY_PACK',
      packCode,
      message: {
        'zh-CN': version ? `未找到行业包：${packCode}@${version}` : `未找到行业包：${packCode}`,
        en: version ? `Unknown industry pack: ${packCode}@${version}` : `Unknown industry pack: ${packCode}`,
      },
    })
  }

  const normalizedMarkets: TargetMarket[] = query.targetMarkets && query.targetMarkets.length > 0 ? Array.from(new Set(query.targetMarkets)) : []
  const marketFilter = normalizedMarkets.length > 0 ? new Set<TargetMarket>(normalizedMarkets) : null
  const subcategoryCode = typeof query.subcategoryCode === 'string' && query.subcategoryCode.trim() ? query.subcategoryCode.trim() : null

  const hints: MarketCertHintItem[] = []
  for (const entry of pack.certMatrix) {
    if (marketFilter && !marketFilter.has(entry.market)) {
      continue
    }
    if (subcategoryCode && entry.subcategoryCodes && entry.subcategoryCodes.length > 0 && !entry.subcategoryCodes.includes(subcategoryCode)) {
      continue
    }

    hints.push({
      market: entry.market,
      subcategoryCodes: entry.subcategoryCodes && entry.subcategoryCodes.length > 0 ? [...entry.subcategoryCodes] : null,
      certifications: [...entry.certifications],
      note: {
        'zh-CN': entry.note['zh-CN'],
        en: entry.note.en,
      },
      claimStatus: 'unverified_reference_only',
      isProductCertified: false,
      source: 'industry_pack_cert_matrix',
    })
  }

  return deepFreeze({
    ok: true,
    packCode: pack.code,
    packVersion: pack.version,
    targetMarkets: normalizedMarkets,
    subcategoryCode,
    hints,
    claimStatus: 'unverified_reference_only',
    isProductCertified: false,
    disclaimer: {
      'zh-CN': MARKET_CERT_HINTS_DISCLAIMER['zh-CN'],
      en: MARKET_CERT_HINTS_DISCLAIMER.en,
    },
  })
}
