// @platform/orchestration 临时骨架入口（待 J2-03 TDD 锁定测试后填充实现）

import type { PlatformBackendRuntime } from './types.ts'

export * from './types.ts'

export function createPlatformBackendRuntime(_opts?: { now?: () => Date }): PlatformBackendRuntime {
  throw new Error('NOT_IMPLEMENTED_YET')
}
