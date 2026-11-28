// @platform/catalog-facts 领域服务装配入口（B2 事实账本、B3 企业档案、B4 产品 PIM、B5 素材库、B7 术语与翻译记忆）

import { createCertificateHandlers } from './certificates.ts'
import { createFactLedgerHandlers } from './fact-ledger.ts'
import { createGlossaryHandlers } from './glossary.ts'
import { createPimAndAssetsHandlers } from './pim-and-assets.ts'
import { createCatalogFactsStore, registerCatalogServiceStore } from './store.ts'
import type { CatalogFactsDeps, CatalogFactsService } from './types.ts'

export * from './brand-catalog-studio.ts'
export * from './types.ts'

/** 创建 B2/B3/B4/B5/B7 事实账本、证书管理、PIM 产品、素材与术语记忆服务实例 */
export function createCatalogFactsService(deps: CatalogFactsDeps): CatalogFactsService {
  const store = createCatalogFactsStore(deps.audit)
  const service: CatalogFactsService = {
    ...createFactLedgerHandlers(store),
    ...createCertificateHandlers(store),
    ...createPimAndAssetsHandlers(store),
    ...createGlossaryHandlers(store),
  }
  registerCatalogServiceStore(service, store)
  return service
}
