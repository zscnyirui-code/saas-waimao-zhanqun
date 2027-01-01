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
    '账号|帳號|账户|帳戶|税号|稅號|电话|電話|手机|手機|微信)(?![\\p{L}])' +
    // white space around these parts matches in one way only, so a long run of it is read once
    '\\s*(?:(?:id|no\\.?|number|nr\\.?)\\s*)?(?:[:：#]\\s*)?)' +
    // the value itself holds a digit or an underscore
    '((?=[\\w+./()-]*[\\d_])[\\w+(][\\w+./()-]{2,}(?:[ \\t/-]+\\d[\\d./-]*)*)',
  'giu',
)
const BANK_CODE = /(?<![A-Za-z])((?:SWIFT|BIC|Swift|Bic)\s*(?:code\s*)?(?:[:：]\s*)?)[A-Z]{6}[A-Z0-9]{2,5}(?![A-Z0-9])/g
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
        // a free dash at either end of a name is not looked for
        .filter(Boolean)
        .map(escapeRegExp)
        .join('[\\s-]*')
  return new RegExp(`(?<![\\p{L}])${written}(?![\\p{L}])`, ordinary ? 'gu' : 'giu')
}

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
// a Han or Kana character is a word of its own (those scripts run on without spaces); else a run of letters and digits
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}\p{N}])+/gu

/** What stands in place of a detail taken out. A text written for the buyer must not show it. */
export const REMOVED = '[removed]'

/** A stretch of a text and what takes its place. */
interface Span {
  readonly start: number
  readonly end: number
  readonly mark: string
}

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

/** A node of the word tree of the needles, read from their last word to their first (Aho-Corasick). */
interface Node {
  readonly next: Map<string, Node>
  readonly depth: number
  fail: Node | undefined
  /** words of the longest needle that starts at the word that led here; 0 for none */
  longest: number
}

const node = (depth: number): Node => ({ next: new Map(), depth, fail: undefined, longest: 0 })

/** Adds a sequence backwards, so that all its endings lie on one path; `wanted` says which of them are looked for. */
function add(root: Node, keys: readonly string[], wanted: (from: number) => boolean): void {
  let at = root
  for (let from = keys.length - 1; from >= 0; from--) {
    const key = keys[from] as string
    let child = at.next.get(key)
    if (!child) {
      child = node(at.depth + 1)
      at.next.set(key, child)
    }
    at = child
    if (wanted(from)) at.longest = at.depth
  }
}

function link(root: Node): void {
  const queue = [root]
  for (const at of queue)
    for (const [key, child] of at.next) {
      let back = at.fail
      while (back && !back.next.has(key)) back = back.fail
      child.fail = back?.next.get(key) ?? root
      child.longest ||= child.fail.longest
      queue.push(child)
    }
}

const ROAD_AFTER = /^[省市区區县縣镇鎮]$/u

/**
 * What to look for. In their own order: the whole address, each Chinese line or comma-separated part, and what follows a
 * province, city or district in it (the road and the house). In any order: each other part, known by a sum of one random
 * number per word, under its number of words.
 */
function addressNeedles(address: string) {
  const root = node(0)
  const weights = new Map<string, number>()
  const anyOrder = new Map<number, Set<number>>()
  const keysOf = (part: string) => words(part).map((word) => word.key)
  const whole = keysOf(address)
  if (specific(whole)) add(root, whole, (from) => from === 0)
  for (const part of address.split(/[\n\r,;，、；]+/u)) {
    const keys = keysOf(part)
    if (keys.some((key) => HAN_OR_KANA.test(key))) {
      // the position of the last word holding a digit: an ending that starts behind it names no house
      const house = keys.findLastIndex((key) => /\p{N}/u.test(key))
      const whole = specific(keys)
      add(root, keys, (from) => (from === 0 ? whole : from <= house && ROAD_AFTER.test(keys[from - 1] as string) && specific(keys.slice(from))))
    } else if (specific(keys)) {
      let sum = 0
      for (const key of keys) {
        let weight = weights.get(key)
        if (weight === undefined) {
          weight = 1 + Math.floor(Math.random() * 0xffffffff)
          weights.set(key, weight)
        }
        sum += weight
      }
      const sums = anyOrder.get(keys.length) ?? new Set<number>()
      anyOrder.set(keys.length, sums.add(sum))
    }
  }
  link(root)
  return { root, weights, anyOrder }
}

// One pass over the message for the sequences in order, and one for each number of words of those in any order (an address
// of 512 characters allows about twenty), so the time grows with the length of the message and of the address, not their
// product. Best effort beyond spacing, punctuation, case, accents, width and word order: an abbreviated, translated or
// reworded address is not recognised.
function addressSpans(text: string, address: string | null | undefined): Span[] {
  if (!address) return []
  const read = words(text)
  const { root, weights, anyOrder } = addressNeedles(address)
  /** the last word of the longest find that starts at each word */
  const reach = read.map(() => -1)
  const found = (from: number, length: number) => {
    reach[from] = Math.max(reach[from] as number, from + length - 1)
  }

  let state = root
  for (let at = read.length - 1; at >= 0; at--) {
    const { key } = read[at] as Word
    while (state !== root && !state.next.has(key)) state = state.fail as Node
    state = state.next.get(key) ?? root
    if (state.longest) found(at, state.longest)
  }

  const weighed = read.map((word) => weights.get(word.key) ?? 0)
  for (const [length, sums] of anyOrder) {
    let sum = 0
    // words in a row, up to here, that stand in some part; the window must hold no other
    let known = 0
    for (let at = 0; at < read.length; at++) {
      const weight = weighed[at] as number
      known = weight ? known + 1 : 0
      sum += weight - (at >= length ? (weighed[at - length] as number) : 0)
      if (known >= length && sums.has(sum)) found(at - length + 1, length)
    }
  }
  return reach.flatMap((last, at) => (last < 0 ? [] : [{ start: (read[at] as Word).start, end: (read[last] as Word).end, mark: REMOVED }]))
}

/** Replaces the spans, those that overlap as one; where one of them is a detail taken out, so is all of it. */
function redact(text: string, spans: Span[]): string {
  let out = ''
  let done = 0
  spans.sort((a, b) => a.start - b.start)
  for (let i = 0; i < spans.length; ) {
    let { start, end, mark } = spans[i] as Span
    for (i++; i < spans.length && (spans[i] as Span).start < end; i++) {
      end = Math.max(end, (spans[i] as Span).end)
      if ((spans[i] as Span).mark === REMOVED) mark = REMOVED
    }
    out += text.slice(done, start) + mark
    done = end
  }
  return out + text.slice(done)
}

/** Takes a delivery address out of a text however the buyer spaced, broke or capitalised it. */
export function maskAddress(text: string, address: string | null | undefined): string {
  return redact(text, addressSpans(text, address))
}

/**
 * What `shown.matchAll(pattern)` finds for one of the e-mail rules, in linear time. Each begins with a run of the characters
 * of a local part, and none of these may follow that run: every start inside it reaches the same place, so after a failed
 * try the next one is behind the run. A find may end inside a run; the walk goes on there.
 */
function* emailsIn(text: string, pattern: RegExp): Generator<RegExpExecArray> {
  // the same flags: under `i` a few more characters count as letters
  const run = new RegExp('[\\p{L}\\p{N}._%+-]+', pattern.flags)
  const here = new RegExp(pattern.source, pattern.flags.replace('g', 'y'))
  for (let next = run.exec(text); next; next = run.exec(text)) {
    here.lastIndex = next.index
    const found = here.exec(text)
    if (!found) continue
    yield found
    run.lastIndex = here.lastIndex
  }
}

export function maskPeople(text: string, parties: readonly NamedParty[], contacts: readonly (string | null)[] = [], address?: string | null): string {
  // the address is looked for in the text as written, so neither it nor a contact rule can hide a piece from the other
  const spans = addressSpans(text, address)
  // what the next rule reads: earlier finds blanked, at the same length, by a character no rule takes for part of a detail
  let shown = text
  const take = (found: Iterable<RegExpExecArray>, mark: string, takes: (found: string) => boolean = () => true, labelled = false) => {
    let next = ''
    let done = 0
    for (const match of found) {
      if (!takes(match[0])) continue
      // the first group of a labelled rule is the label, which stays
      const start = match.index + (labelled ? (match[1] ?? '').length : 0)
      const end = match.index + match[0].length
      spans.push({ start, end, mark })
      next += shown.slice(done, start) + '\u0000'.repeat(end - start)
      done = end
    }
    shown = next + shown.slice(done)
  }
  for (const value of contacts) if (value?.trim()) take(shown.matchAll(new RegExp(escapeRegExp(value.trim()), 'gi')), REMOVED)
  for (const pattern of [EMAIL, SPELLED_EMAIL, WORDED_EMAIL]) take(emailsIn(shown, pattern), REMOVED)
  for (const pattern of [IBAN, CARD, VAT_NUMBER]) take(shown.matchAll(pattern), REMOVED)
  for (const pattern of [LABELLED, BANK_CODE]) take(shown.matchAll(pattern), REMOVED, undefined, true)
  for (const pattern of [PHONE, DOTTED_PHONE]) take(shown.matchAll(pattern), REMOVED, (found) => !DATE.test(found))
  take(shown.matchAll(GROUPED_PHONE), REMOVED, (found) => !DATE.test(found) && found.replace(/\D/g, '').length >= 8)
  // longest first, so a company that carries a person's name is taken whole
  const parts = parties
    .flatMap((party) => variants(party).map((part) => ({ mark: party.mark, part: part.trim() })))
    // a piece without a letter or a digit names nobody
    .filter(({ part }) => part.length > 1 && /[\p{L}\p{N}]/u.test(part))
    .sort((a, b) => b.part.length - a.part.length)
  for (const { mark, part } of parts) take(shown.matchAll(nameRule(part)), mark)
  return redact(text, spans)
}

export function unmask(text: string, parties: readonly NamedParty[]): string {
  return parties.reduce((out, party) => out.replaceAll(party.mark, party.name), text)
}
