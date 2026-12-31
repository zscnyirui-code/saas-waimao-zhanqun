// The masking of contacts and names as it stood on main (origin/main d23fbc3ffdcf) before #2296, frozen as the measure for the K1 and K2 tests:
// what these rules hide must stay hidden. The patterns are copied; only the replacing also notes which characters of the
// text were taken out. Never adapt this file to the code under test.

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu
// "peter (at) example.de", "peter [at] example dot de"
const SPELLED_EMAIL =
  /[\p{L}\p{N}._%+-]+\s*(?:\(\s*at\s*\)|\[\s*at\s*\]|\{\s*at\s*\})\s*[\p{L}\p{N}-]+(?:\s*(?:\.|\(\s*dot\s*\)|\[\s*dot\s*\]|\sdot\s)\s*[\p{L}\p{N}-]+)+/giu
const IBAN = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,3})?(?![A-Z0-9])/g
const CARD = /(?<![\p{N}])(?:\d[ -]?){12,18}\d(?![\p{N}])/gu
// written with dots; a date or a thousands figure does not start this way
const DOTTED_PHONE = /(?<![\p{L}\p{N}.])(?:0\d{1,4}(?:\.\d{2,9}){1,4}|\d{3}\.\d{3}\.\d{4})(?![\p{L}\p{N}])/gu

// "peter at weber dot test"
const WORDED_EMAIL = /[\p{L}\p{N}._%+-]+\s+at\s+[\p{L}\p{N}-]+(?:\s+dot\s+[\p{L}\p{N}-]+)+/giu
// what stands behind a label: an account, a bank code, a VAT number, a messenger id or a telephone number
const LABELLED = new RegExp(
  '((?<![\\p{L}])(?:account|acct|a/c|konto(?:nummer)?|kto\\.?|blz|bankleitzahl|sort code|routing|vat|ust-?idnr\\.?|uid|tax (?:id|number)|' +
    'tel\\.?|telephone|phone|mobile|cell ?phone|fax|handy|telefon|tel[eé]fono|whats ?app|we ?chat|weixin|skype|telegram|line id|' +
    '账号|帳號|账户|帳戶|税号|稅號|电话|電話|手机|手機|微信)(?![\\p{L}])\\s*(?:id|no\\.?|number|nr\\.?)?\\s*[:：#]?\\s*)' +
    // the value itself holds a digit or an underscore
    '((?=[\\w+./()-]*[\\d_])[\\w+(][\\w+./()-]{2,}(?:[ \\t/-]+\\d[\\d./-]*)*)',
  'giu',
)
const BANK_CODE = /(?<![A-Za-z])((?:SWIFT|BIC|Swift|Bic)(?:\s*code)?\s*[:：]?\s*)[A-Z]{6}[A-Z0-9]{2,5}(?![A-Z0-9])/g
const VAT_NUMBER = /(?<![A-Z0-9])(?:ATU|DE|FR|GB|NL|IT|ES|PL|BE)\s?\d{8,12}(?![A-Z0-9])/g
// telephone numbers written in groups after a leading 0: "01 23 45 67 89", "0151/23456789"
const GROUPED_PHONE = /(?<![\p{L}\p{N}.])0\d{0,4}(?:[ ./-]\d{2,9}){1,6}(?![\p{L}\p{N}])/gu
const DATE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/

const PHONE = /(?<![\p{L}\p{N}])(?:(?:\+|00)\d[\d\s().-]{5,}\d|\(?\d{2,4}\)?[\s-]\d{3,4}[\s-]\d{3,4}|1[3-9]\d{9})(?![\p{L}\p{N}])/gu

// name parts that are also everyday words: masked only when written as a name
const ORDINARY = new Set(
  'will may mark bill grace hope art rose sun young long more best price day april june august king white black brown green lee long max love'.split(' '),
)
const COMPANY_SUFFIX = /[\s,]+(?:gmbh(?: & co\.? kg)?|ltd\.?|limited|inc\.?|llc|co\.?|corp\.?|s\.?a\.?|s\.?r\.?l\.?|b\.?v\.?|sdn\.? bhd\.?|pte\.?|ag)\.?$/i
const HAN_SUFFIX = /(?:股份)?有限(?:责任)?公司$|股份公司$|公司$/u

export interface NamedParty {
  /** the placeholder, e.g. [[BUYER]] */
  readonly mark: string
  readonly name: string
  /** a person's name: its single parts are masked too */
  readonly person?: boolean
}

function variants({ name, person }: NamedParty): string[] {
  const full = name.trim()
  if (person) return [full, ...full.split(/\s+/)]
  return [full, full.replace(COMPANY_SUFFIX, ''), full.replace(HAN_SUFFIX, '')]
}

function nameRule(part: string): RegExp {
  // Han and Kana run on without spaces: there is no letter boundary to ask for
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part)) return new RegExp(escapeRegExp(part), 'gu')
  const ordinary = ORDINARY.has(part.toLowerCase())
  const written = ordinary
    ? `(?:${escapeRegExp(part[0]?.toUpperCase() + part.slice(1).toLowerCase())}|${escapeRegExp(part.toUpperCase())})`
    : // "Weber Licht" is also written Weber-Licht and WeberLicht
      part
        .split(/[\s-]+/)
        .map(escapeRegExp)
        .join('[\\s-]*')
  return new RegExp(`(?<![\\p{L}])${written}(?![\\p{L}])`, ordinary ? 'gu' : 'giu')
}

/** Main's text, and for every character of the input whether main took it out. */
export function mainMask(
  text: string,
  parties: readonly NamedParty[],
  contacts: readonly (string | null)[] = [],
): { readonly out: string; readonly hidden: readonly boolean[] } {
  const hidden = new Array<boolean>(text.length).fill(false)
  let out = text
  // where each character of `out` stands in the input; -1 for a character of a mark
  let from = Array.from({ length: text.length }, (_, i) => i)
  const replace = (pattern: RegExp, mark: string, takes: (found: string) => boolean = () => true, labelled = false) => {
    let next = ''
    const origins: number[] = []
    let done = 0
    const copy = (end: number) => {
      next += out.slice(done, end)
      for (let i = done; i < end; i++) origins.push(from[i] as number)
    }
    for (const found of out.matchAll(pattern)) {
      if (!takes(found[0])) continue
      const start = found.index + (labelled ? (found[1] ?? '').length : 0)
      const end = found.index + found[0].length
      copy(start)
      for (let i = start; i < end; i++) if ((from[i] as number) >= 0) hidden[from[i] as number] = true
      next += mark
      for (let i = 0; i < mark.length; i++) origins.push(-1)
      done = end
    }
    copy(out.length)
    out = next
    from = origins
  }
  const REMOVED = '[removed]'
  for (const value of contacts) if (value?.trim()) replace(new RegExp(escapeRegExp(value.trim()), 'gi'), REMOVED)
  for (const pattern of [EMAIL, SPELLED_EMAIL, WORDED_EMAIL, IBAN, CARD, VAT_NUMBER]) replace(pattern, REMOVED)
  replace(LABELLED, REMOVED, undefined, true)
  replace(BANK_CODE, REMOVED, undefined, true)
  for (const pattern of [PHONE, DOTTED_PHONE]) replace(pattern, REMOVED, (found) => !DATE.test(found))
  replace(GROUPED_PHONE, REMOVED, (found) => !DATE.test(found) && found.replace(/\D/g, '').length >= 8)
  const parts = parties
    .flatMap((party) => variants(party).map((part) => ({ mark: party.mark, part: part.trim() })))
    .filter(({ part }) => part.length > 1)
    .sort((a, b) => b.part.length - a.part.length)
  for (const { mark, part } of parts) replace(nameRule(part), mark)
  return { out, hidden }
}
