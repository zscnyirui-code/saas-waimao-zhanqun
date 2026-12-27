import { existsSync } from 'node:fs'

// The repository's fallback when no target is configured (site-domain-rollback.ts)
const UNCONFIGURED_CNAME_TARGET = 'edge.trade-platform.example'

/** Marks the fallback, so the page says the target is not set up instead of offering it for copying */
export function publicDomain<T extends { readonly verification: { readonly cnameTarget: string } }>(domain: T) {
  if (domain.verification.cnameTarget !== UNCONFIGURED_CNAME_TARGET) return domain
  return { ...domain, verification: { ...domain.verification, cnameTargetConfigured: false } }
}

/** For texts that are not about one domain: is there a target a new domain could point at? */
export function hasCnameTarget(explicit?: string): boolean {
  return Boolean((explicit ?? process.env.PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET)?.trim() || process.env.PLATFORM_SITE_ROOT_DOMAIN?.trim())
}

/** The same condition the certificate run uses: it does nothing until the server's helper is installed. */
export function certificateServiceConnected(): boolean {
  return existsSync(process.env.SITE_CERT_HELPER?.trim() || '/usr/local/sbin/waimao-cert')
}
