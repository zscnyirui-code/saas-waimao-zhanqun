import { createPlatformChaosAndResilienceSuiteImpl } from './drills.ts'
import type { PlatformChaosAndResilienceSuite } from './types.ts'

export * from './types.ts'

export function createPlatformChaosAndResilienceSuite(): PlatformChaosAndResilienceSuite {
  return createPlatformChaosAndResilienceSuiteImpl()
}
