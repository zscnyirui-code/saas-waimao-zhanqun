// Program check on what a model wrote (V4.4 principles 1 and 2; D3-02, B2-13). The model does not write values: it points
// to stored ones ({{f1}}) and the program puts them in. What it writes itself may hold no figure, money, certificate name
// or foreign link, and a sentence about price, delivery, warranty and the like needs a reference of that subject.
// The subject word lists cannot be complete; that is why a member must also confirm every model-written text.

import type { ClaimKind, RemovedClaim } from '@/lib/ai-types'
import { classifyHighRiskCategory, namesClaimScheme } from '@/lib/fact-evidence-rule'
import { unprovenClaimPhrases } from './public-claim-scan'

export type { ClaimKind, RemovedClaim }

export type Topic =
  | 'price'
  | 'delivery'
  | 'warranty'
  | 'certificate'
  | 'origin'
  | 'moq'
  | 'stock'
  | 'sample'
  | 'shipping'
  | 'exclusivity'
  | 'reference'
  | 'figure'

/** A stored value the model may point to. `asked` marks what the buyer wrote: it restates the request and promises nothing. */
export interface ValueRef {
  readonly id: string
  readonly topic: Topic
  readonly label: string
  readonly value: string
  readonly asked?: boolean
  /** for a product's fact: the names that product goes by */
  readonly aliases?: readonly string[]
}

export interface ScreenRules {
  readonly values: readonly ValueRef[]
  /** product names, model numbers and the seller's own name: their digits are not claims */
  readonly names: readonly string[]
  /** links and addresses in the model's text that leave the merchant's own sites */
  readonly foreign: readonly string[]
  /** the model numbers of the merchant's products: a value may not be put to another product's name */
  readonly models?: readonly string[]
  /** wrap each confirmed value put in, so that `takeMarks` can say where it stands */
  readonly mark?: boolean
}

const OPEN = 't\\.?b\\.?[dc]\\.?|to be confirmed|to be determined|待定|待确认|待確認|待填|待补充|待補充|待补|待補'
const PENDING_MARK = new RegExp(
  `\\[\\s*(?:${OPEN})\\s*\\]|【\\s*(?:${OPEN})\\s*】|（\\s*(?:${OPEN})\\s*）|\\(\\s*(?:${OPEN})\\s*\\)|(?<![A-Za-z])TBD(?![A-Za-z])|待定`,
  'gi',
)

/** "[tbd]", "TBD" and "[To be confirmed]" are all the same open item */
export const withPendingMarks = (text: string) => text.replace(PENDING_MARK, '[TBD]')
export const hasPendingMark = (text: string) => withPendingMarks(text).includes('[TBD]')

// ---------------------------------------------------------------- what the model may not write itself

const CERT_NAMES =
  /(?<![A-Za-z0-9])(?:CE|cUL|UL|ETL|FCC|FDA|CSA|SAA|RCM|CCC|UKCA|SASO|GS|CB|ERP|ErP|BIS|KC|PSE|SIRIM|DLC|SGS|BSCI|ATEX|VDE|ENEC|EAC|NOM|INMETRO|T[ÜU]V|RoHS|REACH|(?:ISO|IEC|EN|IATF|ANSI|ASTM|DIN|GB)[\s/-]?\d{2,6}(?:-\d+)*)(?![A-Za-z0-9])/u

const MONEY =
  /[$€£¥₹₩₫฿]|(?<![A-Za-z])(?:USD|EUR|GBP|CNY|RMB|MYR|SGD|VND|JPY|AED|SAR)(?![A-Za-z])|\bdollars?\b|\beuros?\b|美元|美金|欧元|歐元|人民币|人民幣|英镑|日元|دولار|يورو/iu

export const LINK_TOKENS =
  /(?:https?:\/\/|www\.)[^\s<>"'，。；）)\]]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}|(?<![\p{L}\p{N}@./-])(?:[a-z0-9-]+\.)+(?:com|net|org|cn|io|co|de|fr|es|ru|info|biz|top|xyz|shop|site|online|app|ai|me|link|ly|gg|cc|tv|us|uk|it|nl|pl|jp|kr|sg|hk|tw|au|ca|br|mx|tr|sa|ae|eu|ch|be|se|dk|pt|pro|live|club|vip|tech|cloud|page|dev|store)(?![\p{L}\p{N}-])(?:\/[^\s<>"'，。；）)\]]*[^\s<>"'，。；）)\].,;:!?])?/giu

// English, simplified and traditional Chinese, Spanish, German, French, Arabic: the languages the reply box offers
const TOPICS: readonly (readonly [Topic, RegExp])[] = [
  [
    'price',
    /\bpric|\bdiscount|\bcheap|\bquot(?:e|ation)\b|\bdeposit|\bpayment|单价|單價|价格|價格|报价|報價|折扣|优惠|優惠|定金|付款|\bprecio|\bdescuento|\bpreis|\brabatt|\banzahlung|\bprix\b|\bremise\b|\bacompte|سعر|أسعار|خصم|دفعة/iu,
  ],
  [
    'delivery',
    /lead[\s-]?time|\bdeliver|\bdispatch|\bship(?:s|ped|ping|ment)?\b|\bwithin\s+(?:a|an|one|two|three|\w+)\s+(?:hour|day|week|month)|交期|交货|交貨|发货|發貨|出货|出貨|工作日|到货|到貨|lieferzeit|\bliefer|versand|\bwochen\b|\btagen?\b|d[ée]lai|livraison|exp[ée]di|semaines|entrega|env[íi]o|semanas|تسليم|شحن|توصيل|أيام|أسابيع|أسبوع/iu,
  ],
  ['warranty', /warrant|guarante|质保|質保|保修|保固|三包|garant|gewährleist|ضمان|كفالة/iu],
  [
    'certificate',
    /\bcertifi|\bcertificate|\bapproved\b|\bcomplian|\bconform|\btested\b|认证|認證|证书|證書|合格|符合标准|certificad|homologad|zertifi|geprüft|\bprüfzeichen|certifi[ée]|homologu|شهادة|معتمد|مطابق/iu,
  ],
  [
    'origin',
    /\bmade\s+in\b|\bmanufactured\s+in\b|\bproduced\s+in\b|\bassembled\s+in\b|\p{L}+-made\b|\borigin\b|原产|原產|产地|產地|制造|製造|hecho en|fabricado en|\borigen\b|hergestellt|\bherkunft|fabriqu[ée]|\borigine\b|صنع في|منشأ|صناعة/iu,
  ],
  ['moq', /\bmoq\b|minimum\s+order|min\.\s*order|起订|起訂|起批|pedido m[íi]nimo|mindestbestell|commande minim|الحد الأدنى/iu],
  [
    'stock',
    /\b(?:our\s+(?:own\s+)?|from\s+(?:a|the)\s+)warehouse|自有仓|本地仓|海外仓|eigene[sn]? lager|\bin\s+stock\b|\bstock\b|现货|現貨|库存|庫存|有货|有貨|\bexistencias|\bauf lager\b|vorrätig|\ben stock\b|مخزون|متوفر/iu,
  ],
  [
    'exclusivity',
    /\bexclusiv|\bsole\s+(?:agent|distributor|agency|rights)|distribution\s+rights|独家|獨家|代理权|代理權|总代理|總代理|\bexklusiv|alleinvertrieb|exclusivit|حصري/iu,
  ],
  [
    'reference',
    /\b(?:used|trusted|chosen|specified|preferred)\s+by\b|\bsupplied\s+to\b|\bour\s+(?:clients|customers)\b|(?:clients|customers)\s+include|客户包括|客戶包括|客户遍|客戶遍|服务过|服務過|采用我们|採用我們|选用我们|選用我們|unsere(?:n)? kunden|\bnuestros clientes|utilizad[oa]s? por|\bnos clients|utilisée?s? par|عملاؤنا|عملائنا/iu,
  ],
  ['sample', /\bsamples?\b|样品|樣品|样板|打样|打樣|\bmuestras?\b|\bmuster\b|[ée]chantillon|عينة|عينات/iu],
  [
    'shipping',
    /free\s+(?:shipping|delivery|freight)|包邮|包郵|免运费|免運費|env[íi]o gratis|versandkostenfrei|kostenlose[rn]? versand|livraison gratuite|franco de port|شحن مجاني/iu,
  ],
]

/** The topics a piece of text speaks of */
export const topicsIn = (text: string): Topic[] => TOPICS.filter(([, pattern]) => pattern.test(text)).map(([topic]) => topic)

/** The subject of a stored fact, from its key; certificates and origin by the evidence rule */
export function topicOfFact(attributeKey: string): Topic {
  const category = classifyHighRiskCategory({ attributeKey, riskLevel: '' })
  if (category === 'certification' || category === 'compliance') return 'certificate'
  if (category === 'origin') return 'origin'
  const key = attributeKey.toLowerCase()
  if (/price|cost/.test(key)) return 'price'
  if (/lead_?time|delivery|dispatch/.test(key)) return 'delivery'
  if (/warranty|guarantee/.test(key)) return 'warranty'
  if (/moq|min(?:imum)?_order/.test(key)) return 'moq'
  if (/stock|inventory/.test(key)) return 'stock'
  if (/sample/.test(key)) return 'sample'
  if (/exclusiv|distribut|agent|agency/.test(key)) return 'exclusivity'
  if (/customer|client|reference_project|used_by/.test(key)) return 'reference'
  if (/shipping|freight/.test(key)) return 'shipping'
  return 'figure'
}

/**
 * A certification or compliance claim counts as proof for a model only while the shared rule for shown claims says so
 * (own-claim.ts, passed in as `ownClaim`); that also covers a certificate named in another fact's text.
 */
export function isUncheckedCertification(fact: {
  readonly attributeKey: string
  readonly riskLevel?: string
  readonly text?: string
  readonly ownClaim?: boolean | undefined
}): boolean {
  if (fact.ownClaim) return false
  const category = classifyHighRiskCategory({ attributeKey: fact.attributeKey, riskLevel: fact.riskLevel ?? '' })
  return category === 'certification' || category === 'compliance' || CERT_NAMES.test(fact.text ?? '') || namesClaimScheme(fact.text ?? '')
}

const KIND: Record<Topic, ClaimKind> = {
  price: 'PRICE',
  delivery: 'LEAD_TIME',
  shipping: 'PRICE',
  certificate: 'CERTIFICATION',
  origin: 'CERTIFICATION',
  warranty: 'OTHER',
  moq: 'OTHER',
  stock: 'OTHER',
  sample: 'OTHER',
  exclusivity: 'OTHER',
  reference: 'OTHER',
  figure: 'OTHER',
}

// ---------------------------------------------------------------- restating the buyer

const RESTATES =
  /\byou(?:r)?\s+(?:\w+\s+){0,2}?(?:ask|asked|asking|enquir|inquir|request|requested|mention|need|require|want|would like|are looking)|\byour\s+(?:inquiry|enquiry|request|message|question)\b|您(?:询问|詢問|需要|提到|要求|咨询|諮詢)|贵司|貴司|你(?:问|要)|ihre anfrage|sie (?:fragen|haben|benötigen|möchten)|\bsu (?:consulta|solicitud|pedido)|\busted(?:es)? (?:pide|solicita|pregunt)|votre demande|vous (?:demandez|souhaitez|avez)|طلبكم|استفسارك|استفساركم|سألت/iu
const COMMITS =
  /\b(?:we|i)\s+(?:can|will|shall|offer|ship|deliver|accept|confirm|guarantee|provide|are able)|\b(?:yes|sure|no problem|of course|certainly)\b|可以|没问题|沒問題|我们(?:能|会|將|将|提供)|好的|\bs[íi],|\bpodemos\b|\bwir (?:können|werden|liefern|bieten)|\bja,|\bnous (?:pouvons|livrons|allons)|\boui\b|نعم|يمكننا|سنقوم/iu

// ---------------------------------------------------------------- numbers written as words

// "one of our", "each one", 一个 and 第一 count nothing a buyer could hold the seller to
const EN_COUNT =
  /\b(?:half|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen|lifetime)s?\b|\b(?:one|an?)[\s-](?:year|month|week|day|hour)\b/i
const ZH_COUNT =
  /(?<!第)(?:[二两兩三四五六七八九十百千万萬半][一二两兩三四五六七八九十百千万萬半]*\s*(?:年|天|周|週|个|個|小时|小時|倍|件|套|台|瓦|伏|米|元|成)|一\s*(?:年|天|周|週|个月|個月|小时|小時|倍)|[一二三四五六七八九十]成)|终身|終身|永久/
const hasCount = (text: string) => EN_COUNT.test(text) || ZH_COUNT.test(text)

// ---------------------------------------------------------------- the screen

const REF = /\{\{\s*([a-z]+\d+)\s*\}\}/g
// "1. " and "2) " number a list; they claim nothing
const LIST_MARKER = /^\s*\d{1,2}[.)、](?=\s|$)/

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function without(text: string, names: readonly string[]): string {
  let out = text
  // a bare number is not a name: it would let any figure like it through
  for (const name of [...names].sort((a, b) => b.length - a.length))
    if (/\p{L}/u.test(name)) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name.trim())}(?![A-Za-z0-9])`, 'gi'), ' ')
  return out
}

// "The unit price is [TBD]." only names an open item; the member has to fill it in before sending
const OPEN_ITEM = /^[^,;，；]*(?:\b(?:is|are)\b|[:：]|为|是)\s*\[TBD\]\s*[.。!！]?\s*$/i

/** Why the program does not let the model write this sentence; null when it may stand. */
function refusalOf(sentence: string, rules: ScreenRules, used: ValueRef[]): ClaimKind | null {
  const refs = [...sentence.matchAll(REF)].map((m) => rules.values.find((v) => v.id === m[1]))
  const raw = without(sentence.replace(REF, ' ').replace(LIST_MARKER, ''), rules.names).normalize('NFKC')
  const topics = topicsIn(raw)
  const kind: ClaimKind = topics[0] ? KIND[topics[0]] : 'OTHER'
  const found = refs.filter((r): r is ValueRef => !!r)
  if (found.length < refs.length || /\{\{|\}\}/.test(raw)) return kind
  const restating = found.some((r) => r.asked) && RESTATES.test(raw) && !COMMITS.test(raw)
  const asked = found.find((r) => r.asked)
  if (asked && !restating) return topics[0] ? kind : KIND[asked.topic]
  if (MONEY.test(raw)) return 'PRICE'
  if (CERT_NAMES.test(raw)) return 'CERTIFICATION'
  if (/\p{N}/u.test(raw) || hasCount(raw)) return kind
  if (namesClaimScheme(raw) && !found.some((r) => r.topic === 'certificate')) return 'CERTIFICATION'
  // a figure of one product said of another
  const named = (rules.models ?? []).filter((model) => without(sentence, [model]) !== sentence)
  if (named.length > 0 && found.some((r) => r.aliases && !named.some((model) => r.aliases?.includes(model)))) return 'OTHER'
  if (rules.foreign.some((link) => sentence.includes(link))) return 'OTHER'
  const open = OPEN_ITEM.test(raw) && !COMMITS.test(raw)
  const unbacked = topics.find((topic) => !found.some((r) => r.topic === topic && (!r.asked || restating)))
  if (unbacked && !open) return KIND[unbacked]
  const proof = found.map((r) => `${r.label} ${r.value}`)
  if (unprovenClaimPhrases(raw, proof).length > 0) return 'OTHER'
  used.push(...found.filter((r) => !used.includes(r)))
  return null
}

/** Sentences and lines, each with the white space that follows it; dots inside addresses and numbers do not end one */
const sentences = (text: string) => text.match(/[^\n。！？!?.]*(?:\.(?!\s|$)[^\n。！？!?.]*)*[。！？!?.]?\s*/gu)?.filter(Boolean) ?? []

export interface Screened {
  readonly text: string
  readonly removed: RemovedClaim[]
  /** the values that stand in the text */
  readonly used: ValueRef[]
}

// private-use characters: the model's own are removed before the program adds its pair
const OPENS = '\uE000'
const CLOSES = '\uE001'
const MARKS = /[\uE000\uE001]/g

/** The text without the marks, and where the marked values stand in it */
export function takeMarks(marked: string): { text: string; spans: [number, number][] } {
  const spans: [number, number][] = []
  let text = ''
  for (const part of marked.split(/([\uE000\uE001])/)) {
    if (part === OPENS) spans.push([text.length, text.length])
    else if (part === CLOSES) {
      const span = spans.at(-1)
      if (span) span[1] = text.length
    } else text += part
  }
  return { text, spans }
}

/** The model's text with the values put in, without the sentences it may not write, and what was taken out. */
export function screenText(text: string, rules: ScreenRules, placeholder = ''): Screened {
  const removed: RemovedClaim[] = []
  const used: ValueRef[] = []
  const written = (sentence: string, mark = false) =>
    sentence.replace(REF, (ref, id: string) => {
      const value = rules.values.find((v) => v.id === id)
      if (!value) return ref
      return mark && !value.asked ? `${OPENS}${value.value}${CLOSES}` : value.value
    })
  const kept = sentences(withPendingMarks(text.replace(MARKS, ''))).map((sentence) => {
    const kind = refusalOf(sentence, rules, used)
    if (!kind) return written(sentence, rules.mark)
    // the whole sentence is listed, so the member sees what was taken out
    const claim = written(sentence).trim()
    if (!removed.some((r) => r.claim === claim)) removed.push({ claim, kind })
    const space = /\s*$/.exec(sentence)?.[0] ?? ''
    return placeholder ? `${placeholder}${space}` : space.includes('\n') ? '\n' : ''
  })
  let out = kept.join('')
  if (placeholder) {
    const escaped = escapeRegExp(placeholder)
    out = out.replace(new RegExp(`${escaped}(?:[ \\t]*${escaped})+`, 'g'), placeholder)
  }
  return { text: out.replace(/\n{3,}/g, '\n\n').trim(), removed, used }
}

// ---------------------------------------------------------------- translation

const SYMBOL_UNITS = '(?:\\s?(?:%|°[CF]?|℃|[kmcµ]?(?:W|V|A|Hz|m|g|lm|lx)\\b|mAh\\b|K\\b|Lux\\b|lux\\b))?'
const FIGURE = `\\d+(?:[.,']\\d+)*${SYMBOL_UNITS}`
const PROTECTED = new RegExp(`${LINK_TOKENS.source}|${CERT_NAMES.source}|(?<![A-Za-z0-9])I[PK]\\s?\\d{2}(?![A-Za-z0-9])|${FIGURE}`, 'gu')
const TOKEN = /\{\{\s*t\d+\s*\}\}/g

/** The source with its figures, units, model names, certificates and links swapped for {{t1}}; `kept` gives them back. */
export function protect(texts: readonly string[], names: readonly string[]): { texts: string[]; kept: Map<string, string> } {
  const kept = new Map<string, string>()
  const token = (value: string) => {
    const known = [...kept].find(([, v]) => v === value)?.[0]
    const key = known ?? `{{t${kept.size + 1}}}`
    kept.set(key, value)
    return key
  }
  const named = [...names].filter((n) => n.trim()).sort((a, b) => b.length - a.length)
  const pattern = named.length > 0 ? new RegExp(`(?<![A-Za-z0-9])(?:${named.map(escapeRegExp).join('|')})(?![A-Za-z0-9])|${PROTECTED.source}`, 'gu') : PROTECTED
  return { texts: texts.map((text) => text.replace(pattern, token)), kept }
}

const PERIODS = [
  /hours?\b|小时|小時|\bstunden?\b|\bheures?\b|\bhoras?\b|ساعة|ساعات/iu,
  /\bdays?\b|天|日内|工作日|\btagen?\b|\bjours?\b|\bdías?\b|أيام|يوم/iu,
  /\bweeks?\b|周|週|星期|\bwochen?\b|\bsemaines?\b|\bsemanas?\b|أسابيع|أسبوع/iu,
  /\bmonths?\b|个月|個月|\bmonate?n?\b|\bmois\b|\bmes(?:es)?\b|أشهر|شهر/iu,
  /\byears?\b|年|\bjahr(?:e|en)?\b|\bans?\b|\baños?\b|سنوات|سنة|عام/iu,
]
const NUMBER_WORD =
  /\b(?:half|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred|thousand|dozen|lifetime)\b|[零〇一二两兩三四五六七八九十百千万萬半]+\s*(?:年|天|周|週|个月|個月|小时|小時|倍|件|套|台|个|個|瓦|伏|米|元|成)|终身|終身|永久/iu

/** Why a translated segment may not be used: it does not carry exactly the source's tokens, or says what the source does not. */
export function translationProblems(source: string, target: string, foreign: readonly string[] = []): RemovedClaim[] {
  const tokens = (text: string) => (text.match(TOKEN) ?? []).map((t) => t.replace(/\s/g, '')).sort()
  const raw = (text: string) => text.replace(TOKEN, ' ').normalize('NFKC')
  const from = raw(source)
  const to = raw(target)
  const problems: RemovedClaim[] = []
  const add = (claim: string | undefined, kind: ClaimKind = 'OTHER') => {
    if (claim !== undefined) problems.push({ claim: claim.trim(), kind })
  }
  if (tokens(source).join() !== tokens(target).join()) add(tokens(target).join(' ') || tokens(source).join(' '))
  add(/\p{N}+/u.exec(to)?.[0])
  if (!MONEY.test(from)) add(MONEY.exec(to)?.[0], 'PRICE')
  add(CERT_NAMES.exec(to)?.[0], 'CERTIFICATION')
  if (!NUMBER_WORD.test(from)) add(NUMBER_WORD.exec(to)?.[0])
  if (PERIODS.some((p) => p.test(from) !== p.test(to))) add(PERIODS.find((p) => p.test(to) && !p.test(from))?.exec(to)?.[0] ?? '…', 'LEAD_TIME')
  const said = topicsIn(from)
  for (const topic of topicsIn(to)) if (!said.includes(topic)) add(TOPICS.find(([t]) => t === topic)?.[1].exec(to)?.[0], KIND[topic])
  for (const link of foreign) if (target.includes(link)) add(link)
  // the two ends of a range may not change places
  for (const [, first, last] of source.matchAll(RANGE)) {
    const a = first ? target.indexOf(first) : -1
    const b = last ? target.indexOf(last) : -1
    if (first !== last && a >= 0 && b >= 0 && a > b) add(`${first} ${last}`)
  }
  return problems
}

const RANGE = /(\{\{t\d+\}\})\s*(?:-|–|—|~|～|\bto\b|至|到)\s*(?=(\{\{t\d+\}\}))/g

const NEGATION =
  /\b(?:not|no|never|without|cannot|nor|none)\b|n['’]t\b|不(?!锈|銹|仅|僅|但|同|过|過)|(?<!非)无(?!线|線|缝)|沒|没|無(?!線|縫)|勿|禁止|\bsin\b|\bnunca\b|\bnicht\b|\bkein|\bohne\b|\bpas\b|\bsans\b|\bjamais\b|لا\s|غير|ليس/i
const negated = (text: string) => NEGATION.test(text.replace(/非常|无线|無線|无缝|無縫/g, ''))

/** A "not" or a counting word that does not carry over: worth a reader's look, not proof of a mistake. */
export function translationWarnings(source: string, target: string): boolean {
  return negated(source) !== negated(target) || hasCount(source) !== (hasCount(target) || NUMBER_WORD.test(target))
}

const sentenceCount = (text: string) => sentences(text).filter((s) => /\p{L}{2}/u.test(s)).length

/** True when the reference translation may hide something the reply says: compared roughly, so it errs towards saying so. */
export function referenceDoubt(body: string, translation: string): boolean {
  const said = topicsIn(translation)
  return (
    sentenceCount(translation) < sentenceCount(body) ||
    negated(body) !== negated(translation) ||
    hasCount(body) !== hasCount(translation) ||
    topicsIn(body).some((topic) => !said.includes(topic))
  )
}

/** How a refused translation segment differs from its source, for the member: the figures swapped, or something added. */
export function translationRefusal(source: string, written: string, kind: ClaimKind): RemovedClaim {
  const from: readonly string[] = source.normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) ?? []
  const to: readonly string[] = written.normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) ?? []
  const lost = from.filter((f) => !to.includes(f))
  const gained = to.filter((f) => !from.includes(f))
  return lost.length > 0 && gained.length > 0
    ? { claim: written, kind, why: 'changed', detail: `${lost.join(', ')} → ${gained.join(', ')}` }
    : { claim: written, kind, why: 'added' }
}
