// @platform/perf-and-chaos 统一导出入口（实现待 TDD 锁定测试后补齐）。

import type { PlatformChaosAndResilienceSuite } from './types.ts'

export * from './types.ts'

export function createPlatformChaosAndResilienceSuite(): PlatformChaosAndResilienceSuite {
  throw new Error('not_implemented: createPlatformChaosAndResilienceSuite')
}
