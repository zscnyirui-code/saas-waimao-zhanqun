// @platform/local-server 统一导出入口：零端口全栈多主机 Web Fetch 联调集群。

import { createLocalPlatformClusterImpl } from './cluster.ts'
import type { LocalPlatformCluster, LocalPlatformClusterDeps } from './types.ts'

export * from './types.ts'

export function createLocalPlatformCluster(deps?: LocalPlatformClusterDeps): LocalPlatformCluster {
  return createLocalPlatformClusterImpl(deps)
}
