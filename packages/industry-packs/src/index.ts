// B6 行业包模块统一出口：暴露类型契约、通用属性、预置行业包与纯数据驱动引擎。

import { APPLIANCE_PACK } from './appliance-pack.ts'
import { AUTO_PARTS_PACK } from './auto-parts-pack.ts'
import { BEAUTY_PERSONAL_CARE_PACK } from './beauty-personal-care-pack.ts'
import { BUILDING_MATERIALS_PACK } from './building-materials-pack.ts'
import { ELECTRONICS_PACK } from './electronics-pack.ts'
import { createIndustryPackRegistry } from './engine.ts'
import { FURNITURE_PACK } from './furniture-pack.ts'
import { LIGHTING_PACK } from './lighting-pack.ts'
import { MACHINERY_PACK } from './machinery-pack.ts'
import { type MarketCertHintsQuery, type MarketCertHintsResponse, queryMarketCertHintsFromRegistry } from './market-cert-hints.ts'
import { PACKAGING_PACK } from './packaging-pack.ts'
import { TEXTILES_PACK } from './textiles-pack.ts'
import type { IndustryPack, IndustryPackRegistry } from './types.ts'

export { APPLIANCE_PACK } from './appliance-pack.ts'
export { AUTO_PARTS_PACK } from './auto-parts-pack.ts'
export { BEAUTY_PERSONAL_CARE_PACK } from './beauty-personal-care-pack.ts'
export { BUILDING_MATERIALS_PACK } from './building-materials-pack.ts'
export { ELECTRONICS_PACK } from './electronics-pack.ts'
export {
  createIndustryPackRegistry,
  diffPackVersions,
  evaluateIndustryClaims,
  generateOnboardingConfig,
  normalizeTenantCustomAttribute,
  resolveAttributesForCategory,
} from './engine.ts'
export { FURNITURE_PACK } from './furniture-pack.ts'
export { GLOBAL_ATTRIBUTES } from './global-attributes.ts'
export { LIGHTING_PACK } from './lighting-pack.ts'
export { MACHINERY_PACK } from './machinery-pack.ts'
export {
  MARKET_CERT_HINTS_DISCLAIMER,
  type MarketCertHintClaimStatus,
  type MarketCertHintItem,
  type MarketCertHintsError,
  type MarketCertHintsErrorCode,
  type MarketCertHintsQuery,
  type MarketCertHintsResponse,
  type MarketCertHintsResult,
  queryMarketCertHintsFromRegistry,
} from './market-cert-hints.ts'
export { PACKAGING_PACK } from './packaging-pack.ts'
export { TEXTILES_PACK } from './textiles-pack.ts'
export * from './types.ts'

export const DEFAULT_INDUSTRY_PACKS: readonly IndustryPack[] = [
  LIGHTING_PACK,
  APPLIANCE_PACK,
  MACHINERY_PACK,
  FURNITURE_PACK,
  TEXTILES_PACK,
  AUTO_PARTS_PACK,
  PACKAGING_PACK,
  ELECTRONICS_PACK,
  BUILDING_MATERIALS_PACK,
  BEAUTY_PERSONAL_CARE_PACK,
]

/** 构建预装全部 10 个行业的默认注册表（灯饰、小家电及 8 个扩展外贸行业） */
export function createDefaultIndustryRegistry(): IndustryPackRegistry {
  return createIndustryPackRegistry(DEFAULT_INDUSTRY_PACKS)
}

/** B4-11 使用默认行业包注册表只读查询产品目标市场常见认证参考提示（不声称产品已取得认证） */
export function queryMarketCertHints(query: MarketCertHintsQuery): MarketCertHintsResponse {
  return queryMarketCertHintsFromRegistry(createDefaultIndustryRegistry(), query)
}
