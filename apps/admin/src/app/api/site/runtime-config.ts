// SITE-DOMAIN-TLS-ROLLBACK-PG：/api/site/** 路由运行时依赖注入（DNS 探测器、系统库连接、静态产物根目录与故障注入钩子）。

import type { Db } from '@platform/db'
import type { AtomicSiteRollbackInput, SiteDomainDnsResolver } from '@platform/db-repositories/site-domain-rollback'

export interface SiteApiRuntimeDeps {
  readonly dnsResolver?: SiteDomainDnsResolver | null
  readonly systemDb?: Db | null
  readonly staticRootDir?: string | null
  readonly platformSiteRootDomain?: string
  readonly adminControlPlaneDomain?: string
  readonly cnameTarget?: string
  readonly onBeforeRouteSwitch?: AtomicSiteRollbackInput['onBeforeRouteSwitch']
  readonly now?: () => Date
}

const globalForSiteApi = globalThis as unknown as {
  __platformSiteApiDeps?: SiteApiRuntimeDeps | null
}

export function configureSiteApiRuntimeDeps(deps: SiteApiRuntimeDeps | null): void {
  globalForSiteApi.__platformSiteApiDeps = deps
}

export function getSiteApiRuntimeDeps(): SiteApiRuntimeDeps | null {
  return globalForSiteApi.__platformSiteApiDeps ?? null
}
