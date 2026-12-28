// H1-14: what a buyer's message may carry to the model. Addresses and numbers go first, then people's and the company's
// names become placeholders; the program puts the names back into the answer, the model never sees them.

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu
const PHONE = /(?<![\p{L}\p{N}])(?:(?:\+|00)\d[\d\s().-]{5,}\d|\(?\d{2,4}\)?[\s-]\d{3,4}[\s-]\d{3,4}|1[3-9]\d{9})(?![\p{L}\p{N}])/gu

// name parts that are also everyday words: masked only when written as a name
const ORDINARY = new Set(
  'will may mark bill grace hope art rose sun young long more best price day april june august king white black brown green lee long max love'.split(' '),
)
const COMPANY_SUFFIX = /[\s,]+(?:gmbh(?: & co\.? kg)?|ltd\.?|limited|inc\.?|llc|co\.?|corp\.?|s\.?a\.?|s\.?r\.?l\.?|b\.?v\.?|sdn\.? bhd\.?|pte\.?|ag)\.?$/i
const HAN_SUFFIX = /(?:股份)?有限(?:责任)?公司$|股份公司$|公司$/u

export interface NamedParty {
  /** the placeholder, e.g. [[BUYER]] */
  readonly token: string
  readonly name: string
  /** a person's name: its single parts are masked too */
  readonly person?: boolean
}

function variants({ name, person }: NamedParty): string[] {
  const full = name.trim()
  if (person) return [full, ...full.split(/\s+/)]
  return [full, full.replace(COMPANY_SUFFIX, ''), full.replace(HAN_SUFFIX, '')]
}

function mask(text: string, token: string, part: string): string {
  // Han and Kana run on without spaces: there is no letter boundary to ask for
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part)) return text.replaceAll(part, token)
  const ordinary = ORDINARY.has(part.toLowerCase())
  const written = ordinary
    ? `(?:${escapeRegExp(part[0]?.toUpperCase() + part.slice(1).toLowerCase())}|${escapeRegExp(part.toUpperCase())})`
    : escapeRegExp(part)
  return text.replace(new RegExp(`(?<![\\p{L}])${written}(?![\\p{L}])`, ordinary ? 'gu' : 'giu'), token)
}

export function maskPeople(text: string, parties: readonly NamedParty[], contacts: readonly (string | null)[] = []): string {
  let out = text
  for (const value of contacts) if (value?.trim()) out = out.replace(new RegExp(escapeRegExp(value.trim()), 'gi'), '[removed]')
  out = out.replace(EMAIL, '[removed]').replace(PHONE, '[removed]')
  // longest first, so a company that carries a person's name is taken whole
  const parts = parties
    .flatMap((party) => variants(party).map((part) => ({ token: party.token, part: part.trim() })))
    .filter(({ part }) => part.length > 1)
    .sort((a, b) => b.part.length - a.part.length)
  for (const { token, part } of parts) out = mask(out, token, part)
  return out
}

export function unmask(text: string, parties: readonly NamedParty[]): string {
  return parties.reduce((out, party) => out.replaceAll(party.token, party.name), text)
}
