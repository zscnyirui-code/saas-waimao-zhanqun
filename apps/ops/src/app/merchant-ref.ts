// Tenant and verification references, written the way the merchant's screens write them (apps/admin makeShortCode),
// so that what a merchant reads out is what staff see and search for.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isRefUuid(value: string): boolean {
  return UUID_RE.test(value.trim())
}

export function toMerchantRef(uuid: string, prefix: 'TNT' | 'KYB'): string {
  let hash = 0x811c9dc5
  for (const char of uuid.trim().toLowerCase()) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${prefix}-${(hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)}`
}

/** The merchant reads the same code as TNT- (sign-up) or WSP- / ORG- (settings pages). */
export function asTenantRefQuery(query: string): string {
  return query.trim().replace(/^(?:WSP|WS|ORG)-(?=[A-Z0-9]{6}$)/i, 'TNT-')
}
