// @platform/site-engine 入口：装配 C2/C4/C5/C7/C8/C9/C10 纯后端网站引擎。

import { createDomainHandlers } from './domains.ts'
import { createEdgeServingHandlers } from './edge-serving.ts'
import { createPatchAndSeoHandlers } from './patch-and-seo.ts'
import { createSiteEngineState } from './shared.ts'
import type { SiteEngine, SiteEngineDeps } from './types.ts'

export * from './domain-health-and-batch-patch.ts'
export * from './release-and-ai-builder.ts'
export * from './types.ts'

export function createSiteEngine(deps: SiteEngineDeps): SiteEngine {
  const state = createSiteEngineState()
  return {
    ...createDomainHandlers(deps, state),
    ...createPatchAndSeoHandlers(deps),
    ...createEdgeServingHandlers(deps, state),
  }
}
