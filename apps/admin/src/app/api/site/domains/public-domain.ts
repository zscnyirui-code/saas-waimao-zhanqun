// The repository's fallback when no target is configured (site-domain-rollback.ts)
const UNCONFIGURED_CNAME_TARGET = 'edge.trade-platform.example'

/** Marks the fallback, so the page says the target is not set up instead of offering it for copying */
export function publicDomain<T extends { readonly verification: { readonly cnameTarget: string } }>(domain: T) {
  if (domain.verification.cnameTarget !== UNCONFIGURED_CNAME_TARGET) return domain
  return { ...domain, verification: { ...domain.verification, cnameTargetConfigured: false } }
}
