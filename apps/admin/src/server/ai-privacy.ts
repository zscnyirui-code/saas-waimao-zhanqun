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
// a Han or Kana character is a word of its own (those scripts run on without spaces); else a run of letters and digits
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}\p{N}])+/gu

type Span = readonly [start: number, end: number]

interface Word {
  readonly key: string
  readonly start: number
  readonly end: number
}

/** Case, accents, ß/ss and full or half width do not tell two spellings apart. */
const fold = (word: string) => word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss')

const words = (text: string): Word[] =>
  Array.from(text.matchAll(WORD), (found) => ({ key: fold(found[0]), start: found.index, end: found.index + found[0].length }))

// "Trinidad & Tobago" and "Trinidad and Tobago" are one name
const countryKey = (keys: readonly string[]) => keys.filter((key) => key !== 'and').join(' ')

let countries: Set<string> | undefined

/** Country names of the languages buyers write in; such a name alone says nothing about where somebody lives. */
function isCountry(keys: readonly string[]): boolean {
  if (!countries) {
    const names = ['United States of America', 'Great Britain', "People's Republic of China"]
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'de', 'fr', 'es', 'pt', 'it', 'nl', 'pl', 'ru', 'tr', 'ar', 'ja', 'ko', 'vi', 'id', 'ms', 'th'])
      for (const style of ['long', 'short'] as const) {
        const display = new Intl.DisplayNames([locale], { type: 'region', style, fallback: 'none' })
        for (const first of letters)
          for (const second of letters) {
            const name = display.of(first + second)
            if (name) names.push(name)
          }
      }
    countries = new Set(names.map((name) => countryKey(words(name).map((word) => word.key))))
  }
  return countries.has(countryKey(keys))
}

/** Words of an address that can be taken out of a message on their own: not a single word, not a country. */
const specific = (keys: readonly string[]) => keys.length >= (keys.some((key) => HAN_OR_KANA.test(key)) ? 4 : 2) && !isCountry(keys)

/**
 * The word sequences of an address to look for. The whole of it, in its own order; and, in any order where words are
 * written with spaces, each line or comma-separated part and what follows a Chinese province, city or district (the road
 * and the house).
 */
function addressNeedles(address: string): { whole: string[]; parts: string[][] } {
  const parts = address.split(/[\n\r,;，、；]+/u)
  const roads = parts.flatMap((part) =>
    HAN_OR_KANA.test(part)
      ? Array.from(part.matchAll(/[省市区區县縣镇鎮]/gu), (found) => part.slice(found.index + 1)).filter((road) => /\p{N}/u.test(road))
      : [],
  )
  const keysOf = (part: string) => words(part).map((word) => word.key)
  const needles = [...parts, ...roads].map(keysOf).filter(specific)
  return { whole: keysOf(address), parts: [...new Map(needles.map((keys) => [keys.join(' '), keys])).values()] }
}

/** Where the words stand next to each other, in the order given or (`anyOrder`) in any order. */
function findWords(text: readonly Word[], needle: readonly string[], anyOrder: boolean): Span[] {
  const spans: Span[] = []
  const take = (from: number) => spans.push([(text[from] as Word).start, (text[from + needle.length - 1] as Word).end])
  if (!anyOrder || needle.some((key) => HAN_OR_KANA.test(key))) {
    for (let from = 0; from + needle.length <= text.length; from++) if (needle.every((key, i) => (text[from + i] as Word).key === key)) take(from)
    return spans
  }
  // one window moved along the text, counting how many of each word are still missing from it
  const missing = new Map<string, number>()
  for (const key of needle) missing.set(key, (missing.get(key) ?? 0) + 1)
  let wrong = missing.size
  const count = (key: string | undefined, by: number) => {
    const before = key === undefined ? undefined : missing.get(key)
    if (before === undefined) return
    missing.set(key as string, before - by)
    if (before === 0) wrong++
    else if (before - by === 0) wrong--
  }
  for (let at = 0; at < text.length; at++) {
    count(text[at]?.key, 1)
    if (at >= needle.length) count(text[at - needle.length]?.key, -1)
    // every word of the needle is there the right number of times, so the window holds nothing else
    if (wrong === 0) take(at - needle.length + 1)
  }
  return spans
}

// Best effort beyond spacing, punctuation, case, accents, width and word order: an abbreviated, translated or reworded
// address is not recognised.
function addressSpans(text: string, address: string | null | undefined): Span[] {
  if (!address) return []
  const read = words(text)
  const { whole, parts } = addressNeedles(address)
  return [...(specific(whole) ? findWords(read, whole, false) : []), ...parts.flatMap((part) => findWords(read, part, true))]
}

/** What stands in place of a detail taken out. A text written for the buyer must not show it. */
export const REMOVED = '[removed]'

/** Replaces the spans, those that overlap as one. */
function redact(text: string, spans: readonly Span[]): string {
  let out = ''
  let done = 0
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (start >= done) out += text.slice(done, start) + REMOVED
    done = Math.max(done, end)
  }
  return out + text.slice(done)
}

/** Takes a delivery address out of a text however the buyer spaced, broke or capitalised it. */
export function maskAddress(text: string, address: string | null | undefined): string {
  return redact(text, addressSpans(text, address))
}

/** Where the text holds a contact detail; a label in front of it stays. */
function contactSpans(text: string, contacts: readonly (string | null)[]): Span[] {
  const spans: Span[] = []
  const find = (pattern: RegExp, keep: (found: string) => boolean = () => true) => {
    for (const found of text.matchAll(pattern)) {
      // the first group, where there is one, is the label
      const label = found[1]?.length ?? 0
      if (keep(found[0])) spans.push([found.index + label, found.index + found[0].length])
    }
  }
  for (const value of contacts) if (value?.trim()) find(new RegExp(escapeRegExp(value.trim()), 'gi'))
  for (const pattern of [EMAIL, SPELLED_EMAIL, WORDED_EMAIL, IBAN, CARD, VAT_NUMBER, LABELLED, BANK_CODE]) find(pattern)
  for (const pattern of [PHONE, DOTTED_PHONE]) find(pattern, (found) => !DATE.test(found))
  find(GROUPED_PHONE, (found) => !DATE.test(found) && found.replace(/\D/g, '').length >= 8)
  return spans
}

export function maskPeople(text: string, parties: readonly NamedParty[], contacts: readonly (string | null)[] = [], address?: string | null): string {
  // the address and every contact rule read the text as written, so neither can hide a piece from the other
  let out = redact(text, [...addressSpans(text, address), ...contactSpans(text, contacts)])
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
