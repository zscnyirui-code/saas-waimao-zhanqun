// Program check on what a model wrote (V4.4 principles 1 and 2; D3-02, B2-13): a figure, certificate, standard, origin,
// price, delivery time or warranty stays only when the given sources back it. The wording rules are the existing claim
// scan and the article evidence rule; this file only decides which sentence goes and reports it.

import { type UsableFact, unsupportedClaims } from './marketing-evidence'
import { unprovenClaimPhrases } from './public-claim-scan'

export type ClaimKind = 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'

export interface RemovedClaim {
  readonly claim: string
  readonly kind: ClaimKind
}

export interface ClaimSources {
  /** confirmed, unexpired facts */
  readonly facts: readonly UsableFact[]
  /** texts that back anything: facts as written for the reader, the issued quote, and for product texts the stored data */
  readonly proven: readonly string[]
  /** texts that back a plain figure or a name only, never a promise (the buyer's own message, model numbers) */
  readonly echo?: readonly string[]
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g

function plain(text: string): string {
  return text.normalize('NFKC').replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf))
}

/** Every number in the text in one spelling: group separators dropped, a decimal comma written as a point. */
export function figuresIn(text: string): string[] {
  const found = plain(text).match(/\d+(?:[.,'  ]\d+)*/g) ?? []
  return found.map((raw) => raw.replace(/[.,'  ](?=\d{3}(?!\d))/g, '').replace(/,/g, '.'))
}

// certificates and standards by name; "CE", "UL" and the like only in capitals
const CERT_RE =
  /(?<![A-Za-z0-9])(?:CE|cUL|UL|ETL|FCC|FDA|CSA|SAA|RCM|CCC|UKCA|SASO|GS|CB|ERP|ErP|BIS|KC|PSE|SIRIM|DLC|SGS|BSCI|ATEX|T[ÜU]V|RoHS|REACH|(?:ISO|IEC|EN|IATF|ANSI|ASTM|DIN|GB)[\s/-]?\d{2,6}(?:-\d+)*|I[PK]\s?\d{2})(?![A-Za-z0-9])/gu
const CERT_WORD_RE = /\bcertifi|\bapproved by\b|认证|認證|\bcertificad|\bzertifi|\bcertifié|شهادة/iu
const ORIGIN_RE =
  /(?:\b(?:made|manufactured|produced|assembled)\s+in\s+(?:the\s+)?\p{Lu}[\p{L}]*)|(?:原产(?:地|于|自)?[:：是为]?\s*[\p{Script=Han}]{2,6})|(?:[\p{Script=Han}]{2}(?:制造|製造))|(?:\b(?:hecho|fabricado) en \p{Lu}\p{L}+)|(?:\bfabriqué en \p{Lu}\p{L}+)|(?:\bhergestellt in \p{Lu}\p{L}+)/gu

const NUMBER_WORD =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|ninety|couple|few|lifetime)\b|[一二两兩三四五六七八九十]+\s*(?=年|天|日|周|週|个|個)|终身|終身|永久/iu
const WARRANTY_RE = /warrant|guarante|质保|質保|保修|保固|garant|gewährleist|ضمان/iu
const DELIVERY_RE =
  /lead[\s-]?time|deliver|dispatch|\bship|\bdays?\b|\bweeks?\b|交期|交货|交貨|发货|發貨|出货|出貨|工作日|\d\s*(?:天|周|週)|lieferzeit|\btage\b|\bwochen\b|délai|\bjours\b|semaines|entrega|plazo|\bdías\b|semanas|تسليم|أيام|أسابيع/iu
const PRICE_RE =
  /[$€£¥]|(?<![A-Za-z])(?:USD|EUR|GBP|CNY|RMB|MYR|SGD|VND|JPY|AED|SAR)(?![A-Za-z])|\bprice|\bdiscount|\bfree\b|单价|單價|价格|價格|折扣|免费|免費|元/iu

const collapse = (text: string) =>
  plain(text)
    .toLowerCase()
    .replace(/[\s-]+/g, '')

function kindOf(sentence: string): ClaimKind {
  if (PRICE_RE.test(sentence)) return 'PRICE'
  if (WARRANTY_RE.test(sentence)) return 'OTHER'
  if (DELIVERY_RE.test(sentence)) return 'LEAD_TIME'
  return 'OTHER'
}

// "1. " and "2) " number a list; they claim nothing
const LIST_MARKER = /^\s*\d{1,2}[.)、](?=\s|$)/

/** the claim stands in the source as whole words: "CE" is not in "price", "5000 hours" not in "25000 hours" */
function says(source: string, claim: string): boolean {
  const pattern = plain(claim)
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[\s-]+/g, '[\\s-]*')
  return new RegExp(`(?<![A-Za-z0-9]|\\d[.,])${pattern}(?![A-Za-z0-9])`, 'i').test(plain(source))
}

function problemsIn(raw: string, sources: ClaimSources): RemovedClaim[] {
  const sentence = raw.replace(LIST_MARKER, '')
  const stated = (claim: string) => sources.proven.some((source) => says(source, claim))
  const promise = WARRANTY_RE.test(sentence) || DELIVERY_RE.test(sentence) || PRICE_RE.test(sentence)
  const echoed = (claim: string) => !promise && (sources.echo ?? []).some((source) => says(source, claim))
  const commitFigures = new Set(sources.proven.flatMap(figuresIn))
  const allFigures = new Set([...commitFigures, ...(sources.echo ?? []).flatMap(figuresIn)])
  const figures = figuresIn(sentence)
  const problems: RemovedClaim[] = []
  const add = (claim: string, kind: ClaimKind) => {
    if (!problems.some((p) => p.claim === claim)) problems.push({ claim: claim.trim(), kind })
  }

  for (const figure of figures) if (!allFigures.has(figure)) add(figure, kindOf(sentence))
  // a promise needs a source of its own: the buyer's numbers never make one
  const word = NUMBER_WORD.exec(plain(sentence))?.[0]
  for (const topic of [WARRANTY_RE, DELIVERY_RE, PRICE_RE]) {
    if (!topic.test(sentence) || (figures.length === 0 && !word)) continue
    const about = sources.proven.filter((source) => topic.test(source))
    const unbacked = figures.filter((figure) => !commitFigures.has(figure))
    const unbackedWord = figures.length === 0 && word && !about.some((source) => collapse(source).includes(collapse(word)))
    // a warranty or a delivery time needs a source that speaks of it, not just any equal number
    const offTopic = topic !== PRICE_RE && about.length === 0
    if (unbacked.length > 0 || unbackedWord || offTopic) add(unbacked[0] ?? word ?? figures[0] ?? sentence, kindOf(sentence))
  }
  for (const match of plain(sentence).matchAll(CERT_RE)) if (!stated(match[0])) add(match[0], 'CERTIFICATION')
  const certWord = CERT_WORD_RE.exec(sentence)?.[0]
  if (certWord && !sources.proven.some((source) => CERT_WORD_RE.test(source) || new RegExp(CERT_RE.source, 'u').test(source))) add(certWord, 'CERTIFICATION')
  for (const match of sentence.matchAll(ORIGIN_RE)) if (!stated(match[0])) add(match[0], 'CERTIFICATION')

  const article = { contentKind: '', locale: '', title: '', summary: '', bodyMarkdown: sentence, gatedDownload: false }
  const facts = [...sources.facts]
  for (const claim of unsupportedClaims(article, facts)) if (!stated(claim) && !echoed(claim)) add(claim, kindOf(sentence))
  for (const phrase of unprovenClaimPhrases(sentence, sources.proven)) add(phrase, 'OTHER')
  return problems
}

/** Sentences and lines, each with the white space that follows it */
const sentences = (text: string) => text.match(/[^\n。！？!?.]*(?:\.(?!\s|$)[^\n。！？!?.]*)*[。！？!?.]?\s*/gu)?.filter(Boolean) ?? []

/** The text without the sentences that claim something the sources do not back, and what was taken out. */
export function screenClaims(text: string, sources: ClaimSources, placeholder = ''): { text: string; removed: RemovedClaim[] } {
  const removed: RemovedClaim[] = []
  const kept = sentences(text).map((sentence) => {
    const problems = problemsIn(sentence, sources)
    if (problems.length === 0) return sentence
    removed.push(...problems.filter((p) => !removed.some((r) => r.claim === p.claim)))
    const space = /\s*$/.exec(sentence)?.[0] ?? ''
    return placeholder ? `${placeholder}${space || ' '}` : space.includes('\n') ? '\n' : ''
  })
  let out = kept.join('')
  if (placeholder) {
    const escaped = placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`${escaped}(?:[ \\t]*${escaped})+`, 'g'), placeholder)
  }
  return { text: out.replace(/\n{3,}/g, '\n\n').trim(), removed }
}

/** What a translation says that its source does not, or leaves out: figures, certificates and standards (C5 acceptance). */
export function translationProblems(source: string, target: string): RemovedClaim[] {
  const count = (list: readonly string[]) => list.reduce((map, v) => map.set(v, (map.get(v) ?? 0) + 1), new Map<string, number>())
  const certs = (text: string) => [...plain(text).matchAll(CERT_RE)].map((m) => collapse(m[0]))
  const problems: RemovedClaim[] = []
  for (const [before, after] of [
    [count(figuresIn(source)), count(figuresIn(target))],
    [count(certs(source)), count(certs(target))],
  ] as const) {
    for (const value of new Set([...before.keys(), ...after.keys()])) if (before.has(value) !== after.has(value)) problems.push({ claim: value, kind: 'OTHER' })
  }
  if (CERT_WORD_RE.test(target) && !CERT_WORD_RE.test(source) && certs(source).length === 0)
    problems.push({ claim: CERT_WORD_RE.exec(target)?.[0] ?? '', kind: 'CERTIFICATION' })
  if (WARRANTY_RE.test(target) && !WARRANTY_RE.test(source)) problems.push({ claim: WARRANTY_RE.exec(target)?.[0] ?? '', kind: 'OTHER' })
  return problems
}
