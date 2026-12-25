// D1-09 / D1-10: what can be worked out from one inquiry itself. Program rules only; anything not found stays empty.
import { extractEmailDomain, inferCompanyDomain, isDisposableDomain, PROMO_SPAM_RE, URL_RE } from './spam-and-intake.ts'

export type InquiryQualityTier = 'HIGH_INTENT' | 'NORMAL' | 'SUSPICIOUS'

export type InquiryQualityReasonCode =
  | 'quantity'
  | 'specs'
  | 'business_email'
  | 'target_market'
  | 'product_viewed'
  | 'company_name'
  | 'disposable_email'
  | 'many_links'
  | 'promotion'

export interface InquiryQualityReason {
  readonly code: InquiryQualityReasonCode
  /** The words or value from the inquiry that the reason rests on. */
  readonly value?: string
}

export interface InquiryInsight {
  readonly companyWebsite: string | null
  readonly country: string | null
  readonly language: string | null
  readonly timeZone: string | null
  /** The country spans more than one clock time, so no time zone is named. */
  readonly severalTimeZones: boolean
  readonly tier: InquiryQualityTier
  readonly reasons: readonly InquiryQualityReason[]
}

export interface InquiryInsightInput {
  readonly message: string
  readonly buyerEmail: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly language: string | null
  readonly buyerTimeZone: string | null
  readonly requestedQuantity: string | null
  readonly productViewed: boolean
  /** Countries the workspace says it sells to (company profile). */
  readonly targetMarkets: readonly string[]
}

const QUANTITY_RE =
  /(?<![\w.])\d[\d,.]*\s*(?:(?:pcs?|pieces?|units?|sets?|cartons?|boxes|pairs|rolls|containers?|tons?|tonnes?|meters?|metres?)\b|[个件套台只箱吨米条张])|\b(?:qty|quantity)\s*[:=]?\s*\d[\d,]*/i
const SPEC_RE =
  /(?<![\w.])\d+(?:\.\d+)?\s?(?:kw|w|v|mah|ah|hz|lm|mm|cm|inch(?:es)?|kg|gsm|mpa|ml|°c)(?![a-z])|\bip\d{2}\b|\biso\s?\d{3,}\b|(?<![\w.])\d+(?:\.\d+)?\s?[x×*]\s?\d+(?:\.\d+)?/i

// Short common words that separate the Latin-script languages buyers write in.
const LATIN_WORDS: Readonly<Record<string, string>> = {
  en: 'the we you and please our your for with would need are is of looking',
  es: 'el los las por para con que necesitamos queremos precio gracias hola estamos nuestro',
  pt: 'não você obrigado olá precisamos queremos preço nosso uma com para gostaria',
  fr: 'le les des nous vous pour avec bonjour merci est une notre prix besoin',
  de: 'der die das und wir sie für mit bitte ist ein eine benötigen angebot',
  it: 'il gli per con noi buongiorno grazie prezzo vorremmo sono nostro della',
  vi: 'chúng tôi cần giá của và xin chào cho được không',
  id: 'kami anda yang untuk dengan harga mohon terima kasih ingin dan',
  tr: 've bir için merhaba fiyat teklif istiyoruz teşekkürler bizim adet',
}

const SCRIPTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\p{Script=Hiragana}|\p{Script=Katakana}/u, 'ja'],
  [/\p{Script=Hangul}/u, 'ko'],
  [/\p{Script=Han}/u, 'zh'],
  [/[іїєґ]/iu, 'uk'],
  [/\p{Script=Cyrillic}/u, 'ru'],
  [/\p{Script=Arabic}/u, 'ar'],
  [/\p{Script=Thai}/u, 'th'],
  [/\p{Script=Hebrew}/u, 'he'],
  [/\p{Script=Devanagari}/u, 'hi'],
  [/\p{Script=Greek}/u, 'el'],
]

export function detectMessageLanguage(message: string): string | null {
  for (const [script, language] of SCRIPTS) if (script.test(message)) return language
  const words = new Set(message.toLowerCase().match(/\p{L}+/gu) ?? [])
  const [best, next] = Object.entries(LATIN_WORDS)
    .map(([language, list]) => ({ language, hits: list.split(' ').filter((w) => words.has(w)).length }))
    .sort((a, b) => b.hits - a.hits)
  return best && best.hits >= 2 && best.hits > (next?.hits ?? 0) ? best.language : null
}

function utcOffset(timeZone: string, at: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? timeZone
}

/** A country names a time zone only when all its zones show the same clock all year. */
function timeZoneOfCountry(country: string): { timeZone: string | null; severalTimeZones: boolean } {
  const locale = new Intl.Locale(`und-${country}`) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] }
  const zones = locale.getTimeZones?.() ?? locale.timeZones ?? []
  const year = new Date().getUTCFullYear()
  const clocks = new Set(zones.map((zone) => [0, 6].map((month) => utcOffset(zone, new Date(Date.UTC(year, month, 15)))).join('/')))
  return { timeZone: clocks.size === 1 ? (zones[0] ?? null) : null, severalTimeZones: clocks.size > 1 }
}

export function deriveInquiryInsight(input: InquiryInsightInput): InquiryInsight {
  const domain = input.buyerEmail ? extractEmailDomain(input.buyerEmail) : ''
  const companyDomain = inferCompanyDomain(domain, undefined)
  const country = input.buyerCountry?.trim().toUpperCase() || null
  const quantity = input.requestedQuantity ?? QUANTITY_RE.exec(input.message)?.[0] ?? null
  // the quantity's own words are not a specification as well
  const specs = SPEC_RE.exec(input.message.replace(QUANTITY_RE, ' '))?.[0] ?? null
  const company = input.buyerCompany?.trim() || null

  const risks: InquiryQualityReason[] = []
  if (domain && isDisposableDomain(domain)) risks.push({ code: 'disposable_email', value: domain })
  const links = input.message.match(URL_RE)?.length ?? 0
  if (links >= 2) risks.push({ code: 'many_links', value: String(links) })
  const promotion = PROMO_SPAM_RE.exec(input.message)?.[0]
  if (promotion) risks.push({ code: 'promotion', value: promotion })

  const signals: InquiryQualityReason[] = []
  if (quantity) signals.push({ code: 'quantity', value: quantity.trim() })
  if (specs) signals.push({ code: 'specs', value: specs.trim() })
  if (companyDomain) signals.push({ code: 'business_email', value: companyDomain })
  if (country && input.targetMarkets.includes(country)) signals.push({ code: 'target_market', value: country })
  if (input.productViewed) signals.push({ code: 'product_viewed' })
  if (company) signals.push({ code: 'company_name', value: company })

  // High intent needs a concrete ask (quantity or specs) plus at least one more signal.
  const tier = risks.length > 0 ? 'SUSPICIOUS' : (quantity || specs) && signals.length >= 2 ? 'HIGH_INTENT' : 'NORMAL'
  const zone = input.buyerTimeZone
    ? { timeZone: input.buyerTimeZone, severalTimeZones: false }
    : country
      ? timeZoneOfCountry(country)
      : { timeZone: null, severalTimeZones: false }

  return {
    companyWebsite: companyDomain ? `https://${companyDomain}` : null,
    country,
    language: input.language ?? detectMessageLanguage(input.message),
    ...zone,
    tier,
    reasons: risks.length > 0 ? risks : signals,
  }
}
