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

const MARKED_RE = /<(tr|li|div|span|button|article|section|h2|a)(?=[\s>])[^>]*?\sdata-cert="([^"]*)"[^>]*>/g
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

type States = ReadonlyMap<string, CertificateState> | null

/** Whether none of these marks holds any more. */
function lapsed(today: string, states: States): (marks: string) => boolean {
  const holds = (entry: string) => {
    const [ref = '', until = '', said = ''] = entry.split(':')
    const inDate = !until || until > today
    if (!states) return inDate
    const state = states.get(ref)
    if (!state || (said === 'o' && !state.own)) return false
    return state.passed || inDate
  }
  return (marks) => !marks.split(' ').filter(Boolean).some(holds)
}

// a generated page with nothing on it but certificates says so in its head
const CERT_PAGE_RE = /<meta name="cert-page" content="([^"]*)">/
const MENU_RE = /<(nav|footer)\b[\s\S]*?<\/\1>/g
const SITEMAP_ENTRY_RE = / *<url><!-- data-cert="([^"]*)" -->[\s\S]*?<\/url>\n?/g

/** At publish: ties the menu, footer and sitemap entries of such a page to its certificates. */
export function markCertificateOnlyPages(
  files: Record<string, { readonly content: string | Uint8Array; readonly contentType: string }>,
  baseUrl: string,
): void {
  const marked = Object.entries(files).flatMap(([file, { content }]) => {
    const marks = file.endsWith('/index.html') && typeof content === 'string' ? CERT_PAGE_RE.exec(content)?.[1] : undefined
    return marks ? [{ route: `/${file.slice(0, -'/index.html'.length)}`, marks }] : []
  })
  if (!marked.length) return
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [file, entry] of Object.entries(files)) {
    if (typeof entry.content !== 'string') continue
    let content = entry.content
    for (const { route, marks } of marked) {
      if (file.endsWith('.html')) {
        const link = `<a(?=[\\s>])[^>]*?\\shref="(?:${literal(baseUrl)})?${literal(route)}/?"`
        content = content.replace(MENU_RE, (menu) =>
          menu.replace(new RegExp(`<li(?=[\\s>])([^>]*)>(\\s*${link})|(${link})`, 'g'), (_all, attrs: string | undefined, rest: string, bare: string) =>
            bare ? `${bare} data-cert="${marks}"` : `<li${attrs} data-cert="${marks}">${rest}`,
          ),
        )
      } else if (file === 'sitemap.xml') {
        content = content.replace(new RegExp(`<url>(?=\\s*<loc>${literal(baseUrl + route)}</loc>)`), `<url><!-- data-cert="${marks}" -->`)
      }
    }
    if (content !== entry.content) files[file] = { ...entry, content }
  }
}

/** Such a page once its certificates are over: there is no page any more. */
export function certificatePageGone(html: string, today: string, states: States): boolean {
  const marks = CERT_PAGE_RE.exec(html)?.[1]
  return marks !== undefined && lapsed(today, states)(marks)
}

export function withoutLapsedSitemapEntries(xml: string, today: string, states: States): string {
  const over = lapsed(today, states)
  return xml.replace(SITEMAP_ENTRY_RE, (entry, marks: string) => (over(marks) ? '' : entry))
}

/**
 * Removes what names a certificate that is over. `today` is a UTC date. `states` is what the database says; null when it
 * cannot be asked: the date in the page then decides alone (a certificate is over from that date).
 */
export function withoutLapsedCertificates(html: string, today: string, states: ReadonlyMap<string, CertificateState> | null): string {
  if (!html.includes('data-cert')) return html
  const over = lapsed(today, states)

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
