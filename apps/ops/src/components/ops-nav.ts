// 平台运营台核心导航（Figma 2:6 · OpsSidebar 88:2037 + O42 平台知识库 2294:1855）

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

export interface OpsNavItem {
  slug: OpsSectionSlug
  href: string
  code: string
}

export const OPS_NAV: readonly OpsNavItem[] = [
  { slug: 'overview', href: '/', code: 'O01' },
  { slug: 'tenants', href: '/tenants', code: 'O02' },
  { slug: 'trust-safety', href: '/trust-safety', code: 'O03' },
  { slug: 'kyb', href: '/kyb', code: 'O04' },
  { slug: 'audit', href: '/audit', code: 'O05' },
  { slug: 'metering', href: '/metering', code: 'O38' },
  { slug: 'model-gateway', href: '/model-gateway', code: 'O29' },
  { slug: 'compliance', href: '/compliance', code: 'O41' },
  { slug: 'knowledge', href: '/knowledge', code: 'O42' },
  { slug: 'observability', href: '/observability', code: 'O44' },
  { slug: 'feature-flags', href: '/feature-flags', code: 'O40' },
  { slug: 'staff', href: '/staff', code: 'O39' },
] as const

export function findOpsSection(slug: string): OpsNavItem | undefined {
  return OPS_NAV.find((item) => item.slug === slug)
}
