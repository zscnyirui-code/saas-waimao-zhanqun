// C8-05: name the DNS provider from the zone's NS records. Server only.

import { Resolver } from 'node:dns/promises'
import type { DnsProviderInfo } from './domain-rules'

const NAMESERVERS = [
  ['cloudflare', /\.ns\.cloudflare\.com$/],
  ['godaddy', /\.domaincontrol\.com$/],
  ['namecheap', /\.registrar-servers\.com$/],
  ['alidns', /\.(hichina\.com|alidns\.com)$/],
  ['dnspod', /\.dnspod\.net$/],
  ['route53', /\.awsdns-\d+\./],
  ['squarespace', /\.(squarespacedns\.com|googledomains\.com)$/],
] as const

/** Null when no NS record could be read for the hostname or any parent zone below the top level. Never fails the request. */
export async function findDnsProvider(hostname: string): Promise<DnsProviderInfo | null> {
  try {
    const resolver = new Resolver({ timeout: 2000, tries: 1 })
    const labels = hostname.split('.')
    for (let i = 0; i < labels.length - 1; i += 1) {
      const records = await resolver.resolveNs(labels.slice(i).join('.')).catch(() => [])
      const nameserver = records[0]?.toLowerCase().replace(/\.$/, '')
      if (nameserver) return { id: NAMESERVERS.find(([, pattern]) => pattern.test(nameserver))?.[0] ?? null, nameserver }
    }
  } catch (err) {
    console.error('[site-domains] nameserver lookup failed:', err instanceof Error ? err.message : err)
  }
  return null
}
