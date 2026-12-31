// H1-14: what a buyer's message may carry to the model. Addresses and numbers go first, then people's and the company's
// names become placeholders; the program puts the names back into the answer, the model never sees them.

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

function mask(text: string, mark: string, part: string): string {
  // Han and Kana run on without spaces: there is no letter boundary to ask for
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part)) return text.replaceAll(part, mark)
  const ordinary = ORDINARY.has(part.toLowerCase())
  const written = ordinary
    ? `(?:${escapeRegExp(part[0]?.toUpperCase() + part.slice(1).toLowerCase())}|${escapeRegExp(part.toUpperCase())})`
    : // "Weber Licht" is also written Weber-Licht and WeberLicht
      part
        .split(/[\s-]+/)
        .map(escapeRegExp)
        .join('[\\s-]*')
  return text.replace(new RegExp(`(?<![\\p{L}])${written}(?![\\p{L}])`, ordinary ? 'gu' : 'giu'), mark)
}

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/** A piece of an address that can be taken out of a message on its own: not a bare country or town. */
const specific = (part: string) => (HAN_OR_KANA.test(part) ? [...part].length >= 4 : part.length >= 4 && (/\p{N}/u.test(part) || part.split(/\s+/).length > 1))

/** The address as written, and its lines and comma-separated parts that are specific enough, the longest first. */
function addressParts(address: string): string[] {
  const parts = address.split(/[\n\r,;，、；]+/u).map((part) => part.trim())
  // a Chinese address has no commas: what follows the district is the street and the house
  const streets = parts.flatMap((part) =>
    HAN_OR_KANA.test(part)
      ? [
          part
            .split(/[市区區县縣镇鎮]/u)
            .at(-1)
            ?.trim() ?? '',
        ]
      : [],
  )
  return [address.trim(), ...[...parts, ...streets.filter((street) => /\p{N}/u.test(street))].filter(specific)].sort((a, b) => b.length - a.length)
}

/** Takes a delivery address out of a text however the buyer spaced, broke or capitalised it. */
export function maskAddress(text: string, address: string | null | undefined): string {
  if (!address?.trim()) return text
  return addressParts(address).reduce((out, part) => {
    const tokens = part.match(/[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu) ?? []
    // full stops and commas may be left out or added by the buyer
    const written = tokens.map((token) => (/^[.,，。、]$/u.test(token) ? '[.,，。、]?' : escapeRegExp(token))).join('[\\s.,，。、]*')
    // a Latin part is a whole word: "Unit 5" is not the start of "Unit 50"
    const before = !HAN_OR_KANA.test(part) && /^[\p{L}\p{N}]/u.test(part) ? '(?<![\\p{L}\\p{N}])' : ''
    const after = !HAN_OR_KANA.test(part) && /[\p{L}\p{N}]$/u.test(part) ? '(?![\\p{L}\\p{N}])' : ''
    return written ? out.replace(new RegExp(`${before}${written}${after}`, 'giu'), '[removed]') : out
  }, text)
}

export function maskPeople(text: string, parties: readonly NamedParty[], contacts: readonly (string | null)[] = [], address?: string | null): string {
  // first: an address holds names and numbers that the rules below would break it apart by
  let out = maskAddress(text, address)
  for (const value of contacts) if (value?.trim()) out = out.replace(new RegExp(escapeRegExp(value.trim()), 'gi'), '[removed]')
  for (const pattern of [EMAIL, SPELLED_EMAIL, WORDED_EMAIL, IBAN, CARD, VAT_NUMBER]) out = out.replace(pattern, '[removed]')
  out = out.replace(LABELLED, '$1[removed]').replace(BANK_CODE, '$1[removed]')
  for (const pattern of [PHONE, DOTTED_PHONE]) out = out.replace(pattern, (found) => (DATE.test(found) ? found : '[removed]'))
  out = out.replace(GROUPED_PHONE, (found) => (!DATE.test(found) && found.replace(/\D/g, '').length >= 8 ? '[removed]' : found))
  // longest first, so a company that carries a person's name is taken whole
  const parts = parties
    .flatMap((party) => variants(party).map((part) => ({ mark: party.mark, part: part.trim() })))
    .filter(({ part }) => part.length > 1)
    .sort((a, b) => b.part.length - a.part.length)
  for (const { mark, part } of parts) out = mask(out, mark, part)
  return out
}

export function unmask(text: string, parties: readonly NamedParty[]): string {
  return parties.reduce((out, party) => out.replaceAll(party.mark, party.name), text)
}
