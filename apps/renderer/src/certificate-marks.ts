// B2-09: a published page must stop naming a certificate by itself. Whatever shows one carries
// data-cert="<certificate>:<date>:<o|p> …", and a block of several carries all of theirs; the storefront leaves the
// element out once none of them holds, without publishing anything again.

/** "id:2027-01-31:o": the published valid-until (empty: none), shown as the merchant's own (o) or as a partner's (p). */
export type CertificateMark = string

/** What the database says about a certificate that may still be shown. One it does not list is over. */
export interface CertificateState {
  /** checked and in force: shown whatever date the page carries; otherwise the check is waiting and that date decides */
  readonly passed: boolean
  /** may still be said as the merchant's own */
  readonly own: boolean
}

export const certificateAttr = (mark: unknown): string => (typeof mark === 'string' && /^[\w:\- ]+$/.test(mark) ? ` data-cert="${mark}"` : '')

/** For a block that is empty without its certificates: only when every one of its entries carries a mark. */
export const certificateBlockAttr = (marks: readonly unknown[]): string =>
  marks.length > 0 && marks.every((mark) => typeof mark === 'string' && mark) ? certificateAttr([...new Set(marks)].join(' ')) : ''

const MARKED_RE = /<(tr|li|div|span|button|article|section|h2)(?=[\s>])[^>]*?\sdata-cert="([^"]*)"[^>]*>/g
// a page title that promises certificates, and what it says without them
const TITLE_RE = /<meta name="cert-title" content="([^"]*)" data-plain="([^"]*)" data-cert-list="([^"]*)">\n?/
const CARD_RE = /(<article [^>]*?data-search-text=")([^"]*)("[^>]*?data-certs=")([^"]*)("[^>]*?) data-cert-words="([^"]*)"/g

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
 * Removes what names a certificate that is over. `today` is a UTC date. `states` is what the database says; null when it
 * cannot be asked: the date in the page then decides alone (a certificate is over from that date).
 */
export function withoutLapsedCertificates(html: string, today: string, states: ReadonlyMap<string, CertificateState> | null): string {
  if (!html.includes('data-cert')) return html
  const holds = (entry: string) => {
    const [ref = '', until = '', said = ''] = entry.split(':')
    const inDate = !until || until > today
    if (!states) return inDate
    const state = states.get(ref)
    if (!state || (said === 'o' && !state.own)) return false
    return state.passed || inDate
  }
  const over = (marks: string) => !marks.split(' ').filter(Boolean).some(holds)

  let shown = html.replace(CARD_RE, (_all, open: string, text: string, middle: string, certs: string, rest: string, words: string) => {
    let search = text
    const kept = certs.split('|').filter(Boolean)
    for (const word of words.split('|')) {
      const [name, mark] = [word.slice(0, word.lastIndexOf('=')), word.slice(word.lastIndexOf('=') + 1)]
      if (!mark || !over(mark)) continue
      const at = kept.indexOf(name)
      if (at >= 0) kept.splice(at, 1)
      const said = search.lastIndexOf(` ${name}`)
      if (said >= 0) search = search.slice(0, said) + search.slice(said + name.length + 1)
    }
    return `${open}${search}${middle}${kept.join('|')}${rest}`
  })
  const title = TITLE_RE.exec(shown)
  if (title && over(title[3] as string)) shown = shown.replace(TITLE_RE, '').replaceAll(title[1] as string, title[2] as string)

  let out = ''
  let done = 0
  for (const match of shown.matchAll(MARKED_RE)) {
    const start = match.index
    if (start < done || !over(match[2] as string)) continue
    const end = endOf(shown, match[1] as string, start + match[0].length)
    if (end <= 0) continue
    out += shown.slice(done, start)
    done = end
  }
  return out + shown.slice(done)
}
