// B2-09: a published page must stop naming a certificate by itself. Whatever shows one carries
// data-cert="<certificate>:<valid until> …"; the storefront leaves the element out once every certificate listed has
// expired or is no longer checked, without publishing anything again.

/** "id:2027-01-31 id:" (no date: the certificate does not expire). */
export type CertificateMark = string

export const certificateAttr = (mark: unknown): string => (typeof mark === 'string' && /^[\w:\- ]+$/.test(mark) ? ` data-cert="${mark}"` : '')

const MARKED_RE = /<(tr|li|div|span|button|article)(?=[\s>])[^>]*?\sdata-cert="([^"]*)"[^>]*>/g

/** Where the element opened before `from` ends: the index after its closing tag. */
function endOf(html: string, tag: string, from: number): number {
  const tags = new RegExp(`<(/?)${tag}(?=[\\s/>])`, 'g')
  tags.lastIndex = from
  let depth = 1
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return html.indexOf('>', match.index) + 1
  }
  return -1
}

/**
 * Removes what names a certificate that is over. `today` is a UTC date: a certificate is over from its expiry date.
 * `inForce` lists the certificates that still hold a passed check; null when that cannot be asked (dates still apply).
 */
export function withoutLapsedCertificates(html: string, today: string, inForce: ReadonlySet<string> | null): string {
  if (!html.includes('data-cert="')) return html
  const holds = (entry: string) => {
    const [ref = '', until = ''] = entry.split(':')
    return (!until || until > today) && (!inForce || inForce.has(ref))
  }
  let out = ''
  let done = 0
  for (const match of html.matchAll(MARKED_RE)) {
    const start = match.index
    if (start < done || (match[2] as string).split(' ').filter(Boolean).some(holds)) continue
    const end = endOf(html, match[1] as string, start + match[0].length)
    if (end <= 0) continue
    out += html.slice(done, start)
    done = end
  }
  return out + html.slice(done)
}
