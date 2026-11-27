// @platform/tenancy 领域服务装配入口

import { createAuthAndOrgHandlers } from './auth-and-org.ts'
import { createKybAndTrustHandlers } from './kyb-and-trust.ts'
import { createTenancyStore } from './store.ts'
import type { TenancyService, TenancyServiceDeps } from './types.ts'

/** 创建 A1/A2/A4/CH-5 纯后端领域服务实例 */
export function createTenancyService(deps: TenancyServiceDeps): TenancyService {
  const store = createTenancyStore(deps)
  return {
    ...createAuthAndOrgHandlers(store),
    ...createKybAndTrustHandlers(store),
  }
}
