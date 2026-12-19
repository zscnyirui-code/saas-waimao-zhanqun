// 平台运营台导航与模块状态矩阵（Figma 2:6 · OpsSidebar 88:2037 / OpsTopbar 88:2045 / O00 237:29910）

export type OpsSectionSlug =
  | 'overview'
  | 'tenants'
  | 'trust-safety'
  | 'kyb'
  | 'audit'
  | 'metering'
  | 'model-gateway'
  | 'compliance'
  | 'knowledge'
  | 'observability'
  | 'feature-flags'
  | 'staff'

export type OpsExtendedSectionSlug = 'appeals' | 'chargebacks' | 'dsar' | 'offboarding' | 'notices'

export type OpsModuleIntegrationStatus = 'LIVE_ENDPOINT' | 'LOCAL_AUTH_ONLY' | 'READONLY_PLACEHOLDER' | 'PLACEHOLDER_ROUTE'

export interface OpsNavItem {
  readonly slug: OpsSectionSlug
  readonly href: string
  readonly code: string
  readonly figmaNodeId: string
}

export interface OpsExtendedSectionItem {
  readonly slug: OpsExtendedSectionSlug
  readonly href: string
  readonly code: string
  readonly figmaNodeId: string
}

export interface OpsModuleStatusEntry {
  readonly slug: string
  readonly href: string
  readonly code: string
  readonly figmaNodeId: string
  readonly status: OpsModuleIntegrationStatus
}

/** 左侧主导航 12 屏（按 Figma 05 平台运营台权威 O 编号对齐） */
export const OPS_NAV: readonly OpsNavItem[] = [
  { slug: 'overview', href: '/', code: 'O01', figmaNodeId: '16:2' },
  { slug: 'tenants', href: '/tenants', code: 'O02', figmaNodeId: '16:184' },
  { slug: 'trust-safety', href: '/trust-safety', code: 'O03', figmaNodeId: '16:391' },
  { slug: 'kyb', href: '/kyb', code: 'O06', figmaNodeId: '50:343' },
  { slug: 'audit', href: '/audit', code: 'O12', figmaNodeId: '237:30542' },
  { slug: 'metering', href: '/metering', code: 'O38', figmaNodeId: '312:186115' },
  { slug: 'model-gateway', href: '/model-gateway', code: 'O04', figmaNodeId: '16:532' },
  { slug: 'compliance', href: '/compliance', code: 'O41', figmaNodeId: '415:164982' },
  { slug: 'knowledge', href: '/knowledge', code: 'O42', figmaNodeId: '2294:1855' },
  { slug: 'observability', href: '/observability', code: 'O44', figmaNodeId: '415:185877' },
  { slug: 'feature-flags', href: '/feature-flags', code: 'O40', figmaNodeId: '415:143780' },
  { slug: 'staff', href: '/staff', code: 'O14', figmaNodeId: '237:31527' },
] as const

/** Figma 扩展模块路由（先落空态占位页，待后续波次接入对应仓储与工作台） */
export const OPS_EXTENDED_SECTIONS: readonly OpsExtendedSectionItem[] = [
  { slug: 'appeals', href: '/appeals', code: 'O31', figmaNodeId: '312:110783' },
  { slug: 'chargebacks', href: '/chargebacks', code: 'O32', figmaNodeId: '312:119956' },
  { slug: 'dsar', href: '/dsar', code: 'O36', figmaNodeId: '312:177216' },
  { slug: 'offboarding', href: '/offboarding', code: 'O17', figmaNodeId: '237:32751' },
  { slug: 'notices', href: '/notices', code: 'O35', figmaNodeId: '312:137356' },
] as const

const LIVE_CORE_SLUGS: ReadonlySet<OpsSectionSlug> = new Set(['overview', 'tenants', 'trust-safety', 'audit', 'staff'])

/** O00 研发验收状态矩阵：诚实登记每个路由当前为真实接口、本机鉴权还是只读/空态占位 */
export const OPS_MODULE_STATUS_MATRIX: readonly OpsModuleStatusEntry[] = [
  ...OPS_NAV.map((item) => ({
    slug: item.slug,
    href: item.href,
    code: item.code,
    figmaNodeId: item.figmaNodeId,
    status: LIVE_CORE_SLUGS.has(item.slug) ? ('LIVE_ENDPOINT' as const) : ('READONLY_PLACEHOLDER' as const),
  })),
  ...OPS_EXTENDED_SECTIONS.map((item) => ({
    slug: item.slug,
    href: item.href,
    code: item.code,
    figmaNodeId: item.figmaNodeId,
    status: 'PLACEHOLDER_ROUTE' as const,
  })),
  { slug: 'tenant-detail', href: '/tenants/tnt-audit-01', code: 'O05', figmaNodeId: '50:278', status: 'LIVE_ENDPOINT' },
  { slug: 'ticket-detail', href: '/tickets/tkt-audit-43', code: 'O43', figmaNodeId: '415:185080', status: 'READONLY_PLACEHOLDER' },
  { slug: 'login', href: '/login', code: 'O14', figmaNodeId: '237:31527', status: 'LIVE_ENDPOINT' },
  { slug: 'api-health', href: '/api/health', code: 'O00', figmaNodeId: '237:29910', status: 'LIVE_ENDPOINT' },
] as const

export function findOpsSection(slug: string): OpsNavItem | undefined {
  return OPS_NAV.find((item) => item.slug === slug)
}

export function findOpsExtendedSection(slug: string): OpsExtendedSectionItem | undefined {
  return OPS_EXTENDED_SECTIONS.find((item) => item.slug === slug)
}

/** O00 研发验收页严格门禁：仅显式配置 APP_PROFILE=local 时开放，非 local 档位一律返回 false（路由返回 404） */
export function isOpsDevStatusEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.APP_PROFILE?.trim().toLowerCase() === 'local'
}
