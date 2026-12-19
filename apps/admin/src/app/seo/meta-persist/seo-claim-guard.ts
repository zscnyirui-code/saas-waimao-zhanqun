// 搜索摘要未核实声明守卫（纯同构领域函数，无客户端指令、零硬编码色值）：
// 对照商户事实账本已确认集合（confirmedFacts），拦截未经核实的认证标志与量化承诺数字。

export const FACTS_WORKBENCH_ROUTE = '/facts' as const

export type ClaimViolationKind = 'certification' | 'quantitative'

export interface UnverifiedSeoClaimHit {
  readonly token: string
  readonly kind: ClaimViolationKind
  readonly matchedText: string
}

export interface SeoClaimGuardResult {
  readonly allowed: boolean
  readonly hits: readonly UnverifiedSeoClaimHit[]
  readonly unverifiedTokens: readonly string[]
}

interface CertificationRule {
  readonly canonical: string
  readonly pattern: RegExp
}

const CERTIFICATION_RULES: readonly CertificationRule[] = [
  { canonical: 'ISO 9001', pattern: /(?<![A-Za-z0-9])ISO[\s-]*9001(?::\d{4})?(?![A-Za-z0-9])/giu },
  { canonical: 'ISO 14001', pattern: /(?<![A-Za-z0-9])ISO[\s-]*14001(?::\d{4})?(?![A-Za-z0-9])/giu },
  { canonical: 'CE', pattern: /(?<![A-Za-z0-9])CE(?![A-Za-z0-9])/gu },
  { canonical: 'UL', pattern: /(?<![A-Za-z0-9])UL(?![A-Za-z0-9])/gu },
  { canonical: 'RoHS', pattern: /(?<![A-Za-z0-9])RoHS(?![A-Za-z0-9])/giu },
  { canonical: 'FDA', pattern: /(?<![A-Za-z0-9])FDA(?![A-Za-z0-9])/giu },
  { canonical: 'TÜV', pattern: /(?<![A-Za-z0-9])T[ÜU]V(?![A-Za-z0-9])/giu },
  { canonical: 'ETL', pattern: /(?<![A-Za-z0-9])ETL(?![A-Za-z0-9])/gu },
  { canonical: 'FCC', pattern: /(?<![A-Za-z0-9])FCC(?![A-Za-z0-9])/gu },
  { canonical: 'CSA', pattern: /(?<![A-Za-z0-9])CSA(?![A-Za-z0-9])/gu },
  { canonical: 'ATEX', pattern: /(?<![A-Za-z0-9])ATEX(?![A-Za-z0-9])/giu },
  { canonical: 'SGS', pattern: /(?<![A-Za-z0-9])SGS(?![A-Za-z0-9])/gu },
  { canonical: 'IP65', pattern: /(?<![A-Za-z0-9])IP65(?![A-Za-z0-9])/giu },
  { canonical: 'IP66', pattern: /(?<![A-Za-z0-9])IP66(?![A-Za-z0-9])/giu },
  { canonical: 'IP67', pattern: /(?<![A-Za-z0-9])IP67(?![A-Za-z0-9])/giu },
  { canonical: 'IP68', pattern: /(?<![A-Za-z0-9])IP68(?![A-Za-z0-9])/giu },
]

const QUANTITATIVE_CLAIM_PATTERNS: readonly RegExp[] = [
  // 保修/质保年限（中英文）
  /(?<![A-Za-z0-9])\d+(?:\.\d+)?[\s-]*years?\s+warranty(?![A-Za-z0-9])/giu,
  /(?<![A-Za-z0-9])warranty\s+(?:of\s+)?\d+(?:\.\d+)?[\s-]*years?(?![A-Za-z0-9])/giu,
  /\d+(?:\.\d+)?\s*年\s*(?:质保|保修|保固|免费换新)/gu,
  /(?:质保|保修|保固)\s*\d+(?:\.\d+)?\s*年/gu,
  // 成立年份与制造经验年限（中英文）
  /(?<![A-Za-z0-9])(?:since|founded\s+in|established\s+in|est\.?)\s*(?:19|20)\d{2}(?![A-Za-z0-9])/giu,
  /(?<![A-Za-z0-9])\d+\+?\s*years?\s+(?:of\s+)?(?:manufacturing\s+|industry\s+|export\s+|oem\s+|factory\s+)?experience(?![A-Za-z0-9])/giu,
  /(?:始于|成立于|创立于|建厂于)\s*(?:19|20)\d{2}\s*年?/gu,
  /\d+\s*\+?\s*年(?:行业|生产|制造|出口|外贸|源头|工厂|研发)?(?:经验|历史|老厂)/gu,
  // 年/月产能与出货规模（中英文）
  /(?<![A-Za-z0-9])annual\s+(?:capacity|output|production)\s*(?:of\s+|over\s+)?\d[\d,.]*\s*[kKmM]?\+?(?:\s*(?:pcs|units|sets|fixtures|luminaires))?(?![A-Za-z0-9])/giu,
  /(?<![A-Za-z0-9])\d[\d,.]*\s*[kKmM]?\+?\s*(?:pcs|units|sets|fixtures|luminaires)\s*(?:\/\s*(?:year|yr|month)|per\s+(?:year|month)|annual\s+(?:capacity|output))(?![A-Za-z0-9])/giu,
  /(?:年产能|月产能|日产能|年产量|月产量|年出货量?)\s*(?:超|达|突破)?\s*\d[\d,.]*\s*(?:万|千|百万)?\s*(?:件|套|盏|台|只|支|pcs)?\+?/giu,
  /\d[\d,.]*\s*(?:万|千|百万)?\s*(?:件|套|盏|台|只|pcs)\s*[/／每]\s*(?:年|月)/giu,
]

function removeDigitCommas(input: string): string {
  let prev = input
  for (;;) {
    const next = prev.replace(/(\d),(\d)/g, '$1$2')
    if (next === prev) return next
    prev = next
  }
}

export function normalizeFactComparisonKey(value: string): string {
  const withoutDiacritics = value.replace(/[Üü]/g, 'U')
  const deComma = removeDigitCommas(withoutDiacritics).toUpperCase()
  const separated = deComma
    .replace(/[-_/／:：|()（）[\]【】,+]+/g, ' ')
    .replace(/\bYEARS\b/g, 'YEAR')
    .replace(/(\d)([^\d\s.])/g, '$1 $2')
    .replace(/([^\d\s.])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  return separated
}

export function isClaimConfirmedByFacts(candidate: string, confirmedFacts: readonly string[]): boolean {
  const candidateKey = normalizeFactComparisonKey(candidate)
  if (!candidateKey) return true
  const wrappedCandidate = ` ${candidateKey} `
  for (const rawFact of confirmedFacts) {
    const factKey = normalizeFactComparisonKey(rawFact)
    if (!factKey) continue
    if (factKey === candidateKey) return true
    const wrappedFact = ` ${factKey} `
    if (wrappedFact.includes(wrappedCandidate)) return true
  }
  return false
}

export function scanSeoSnippetClaims(input: {
  readonly title: string
  readonly description: string
  readonly confirmedFacts: readonly string[]
}): SeoClaimGuardResult {
  const segments = [input.title, input.description].filter((part) => part.trim().length > 0)
  if (segments.length === 0) {
    return { allowed: true, hits: [], unverifiedTokens: [] }
  }

  const hits: UnverifiedSeoClaimHit[] = []
  const seenKeys = new Set<string>()

  for (const segment of segments) {
    for (const certRule of CERTIFICATION_RULES) {
      const regex = new RegExp(certRule.pattern.source, certRule.pattern.flags)
      for (const match of segment.matchAll(regex)) {
        const matchedText = (match[0] ?? '').trim()
        if (!matchedText) continue
        if (isClaimConfirmedByFacts(certRule.canonical, input.confirmedFacts) || isClaimConfirmedByFacts(matchedText, input.confirmedFacts)) {
          continue
        }
        const dedupeKey = `cert:${normalizeFactComparisonKey(certRule.canonical)}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)
        hits.push({
          token: certRule.canonical,
          kind: 'certification',
          matchedText,
        })
      }
    }

    for (const quantPattern of QUANTITATIVE_CLAIM_PATTERNS) {
      const regex = new RegExp(quantPattern.source, quantPattern.flags)
      for (const match of segment.matchAll(regex)) {
        const matchedText = (match[0] ?? '').trim()
        if (!matchedText) continue
        if (isClaimConfirmedByFacts(matchedText, input.confirmedFacts)) {
          continue
        }
        const dedupeKey = `quant:${normalizeFactComparisonKey(matchedText)}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)
        hits.push({
          token: matchedText,
          kind: 'quantitative',
          matchedText,
        })
      }
    }
  }

  return {
    allowed: hits.length === 0,
    hits,
    unverifiedTokens: hits.map((item) => item.token),
  }
}
