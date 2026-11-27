// B6 行业包模块统一出口：暴露类型契约、通用属性、预置行业包与纯数据驱动引擎。

import { APPLIANCE_PACK } from './appliance-pack.ts'
import { createIndustryPackRegistry } from './engine.ts'
import { LIGHTING_PACK } from './lighting-pack.ts'
import type { IndustryPackRegistry } from './types.ts'

export { APPLIANCE_PACK } from './appliance-pack.ts'
export {
  createIndustryPackRegistry,
  diffPackVersions,
  evaluateIndustryClaims,
  generateOnboardingConfig,
  normalizeTenantCustomAttribute,
  resolveAttributesForCategory,
} from './engine.ts'
export { GLOBAL_ATTRIBUTES } from './global-attributes.ts'
export { LIGHTING_PACK } from './lighting-pack.ts'
export * from './types.ts'

/** 构建预装灯饰与小家电两个首批行业的默认注册表（B6-01~03） */
export function createDefaultIndustryRegistry(): IndustryPackRegistry {
  return createIndustryPackRegistry([LIGHTING_PACK, APPLIANCE_PACK])
}
