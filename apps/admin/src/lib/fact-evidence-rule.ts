// Which facts need evidence, and what may be typed as its number. Pure: the server and the pages import the same rules.

export interface FactClaim {
  readonly attributeKey: string
  readonly riskLevel: string
}

export interface StoredEvidenceView {
  readonly id: string
  readonly kind: string
  readonly fileName: string | null
  readonly reference: string | null
  readonly checkStatus: string
  /** the server's answer: this is enough to confirm the fact */
  readonly counts: boolean
}

export type HighRiskCategory = 'origin' | 'certification' | 'compliance' | 'general-high' | 'standard'

const ORIGIN_ATTR_RE = /(?:^|[_.-])(?:country_of_origin|origin_country|place_of_origin|origin|coo|made_in|manufacturing_country)(?:$|[_.-])/i
const CERT_ATTR_RE =
  /(?:^|[_.-])(?:certs?|certificates?|certifications?|certified|quality_system_standard|gmp|rohs|fcc|iso\d+|tuv|fda|iecee|etl|csa)(?:$|[_.-])/i
const COMPLIANCE_ATTR_RE = /(?:^|[_.-])(?:export_control|export_compliance|itar|sanction|customs_hs|compliance|dual_use)(?:$|[_.-])/i
// Marks and schemes whose name is a claim wherever it stands as a word ("TÜV" is stored as tu_v).
const SCHEME_ATTR_RE =
  /(?:^|[_.-])(?:ukca|enec|tu_?v|iatf\d*|bsci|gots|oeko_?tex|halal|kosher|energy_?star|sedex|smeta|ce_?red|fsc|sa8000|as9100|ohsas\d*|haccp|brcgs|cetl|inmetro|vde|eac|saso|wras|intertek|gs_mark)(?:$|[_.-])/i
// Short words that are also everyday ones (max_reach_mm, x_ear_cushion, x_iso_view, x_dlc_coating): a claim only as the
// whole key or beside one of these.
const SHORT_WORDS = new Set(['reach', 'ear', 'iso', 'ce', 'cb', 'ul', 'kc', 'pse', 'saa', 'ccc', 'rcm', 'nsf', 'dlc'])
const CLAIM_NEIGHBOUR_RE =
  /^(?:cert.*|report|compliance|compliant|mark|marks|marking|marked|listed|listing|declaration|conformity|approval|approved|registration|scheme|file|svhc|eccn|classification|number|no|status|export|eu|rohs|fcc|reach|ce|cb|ul|premium)$/

/** The short word that makes this key a claim, if one does. */
function shortClaimWord(key: string): string | undefined {
  // a merchant's own field carries the prefix x_: "CE" is stored as x_ce
  const words = key.replace(/^x[_.-]/, '').split(/[_.-]/)
  return words.find(
    (word, i) =>
      SHORT_WORDS.has(word) &&
      (words.length === 1 ||
        [words[i - 1], words[i + 1]].some((next) => next !== undefined && CLAIM_NEIGHBOUR_RE.test(next)) ||
        // a standard's number: iso_9001, ul_94
        ((word === 'iso' || word === 'ul' || word === 'nsf') && /^\d+$/.test(words[i + 1] ?? ''))),
  )
}
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export function isOriginAttribute(attributeKey: string): boolean {
  return ORIGIN_ATTR_RE.test(attributeKey.trim().toLowerCase())
}

export function classifyHighRiskCategory(fact: FactClaim): HighRiskCategory {
  const key = fact.attributeKey.trim().toLowerCase()
  if (ORIGIN_ATTR_RE.test(key)) return 'origin'
  const short = shortClaimWord(key)
  if (CERT_ATTR_RE.test(key) || SCHEME_ATTR_RE.test(key) || (short && short !== 'ear')) return 'certification'
  if (COMPLIANCE_ATTR_RE.test(key) || short === 'ear') return 'compliance'
  const upperRisk = fact.riskLevel.trim().toUpperCase()
  if (upperRisk === 'HIGH' || upperRisk === 'CRITICAL') return 'general-high'
  return 'standard'
}

/**
 * A certification scheme or mark named in running text: the words of the text are read the way a fact key is, so the key
 * lists above are the only lists ("OEKO-TEX cotton" as oeko_tex, "ce marked board" as ce_marked).
 */
export function namesClaimScheme(text: string): boolean {
  const words = text
    // "C.E." is CE
    .replace(/(?:\p{L}\.){2,}/gu, (initials) => initials.replaceAll('.', ''))
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const key = words.join('_')
  if (CERT_ATTR_RE.test(key) || SCHEME_ATTR_RE.test(key)) return true
  return words.some((word, i) => {
    const next = words[i + 1]
    const before = words[i - 1]
    return (
      SHORT_WORDS.has(word) &&
      [before, next].some((other) => other !== undefined && /^(?:cert.*|mark|marks|marking|marked|listed|approved|registered)$/.test(other))
    )
  })
}

// What the merchant pays or earns and who supplies them, for the merchant's eyes only. Whole keys, so that an ordinary
// fact with one of these words (internal_diameter_mm, purchase_unit, freight_cost, supplier_warranty) stays usable.
const INTERNAL_COST_RE = new RegExp(
  `^(?:x[_.-])?(?:${[
    '(?:unit_|total_|factory_|material_|production_|manufacturing_|landed_|internal_|product_|net_)?(?:cost|costs|costing|cogs)(?:_price)?',
    '(?:purchase|buying|procurement|supplier|vendor|factory|internal|floor|bottom)_(?:price|cost)',
    '(?:profit|gross|net)?_?(?:margin|markup)(?:_(?:rate|percent|pct|bps))?',
    'profit',
    '(?:supplier|vendor)(?:_(?:name|code|id|contact|email|phone))?',
    'internal_(?:margin|note|notes)',
    '.*(?:成本|进价|進價|进货价|進貨價|底价|底價|利润|利潤|供应商|供應商|采购价|採購價).*',
  ].join('|')})(?:[_.-](?:usd|eur|cny|rmb))?$`,
  'i',
)

/** A cost, margin or supplier fact: never told to a buyer and never sent to a model */
export const isInternalCostKey = (attributeKey: string) => INTERNAL_COST_RE.test(attributeKey.trim())

export function factNeedsEvidence(fact: FactClaim): boolean {
  return classifyHighRiskCategory(fact) !== 'standard'
}

/** Needs evidence and none of what is attached is enough. */
export function factLacksEvidence(fact: FactClaim & { readonly evidence?: readonly StoredEvidenceView[] | undefined }): boolean {
  return factNeedsEvidence(fact) && !fact.evidence?.some((e) => e.counts)
}

/** The evidence form for one claim. Without hyphens: pages never put a 36-character id in their markup. */
export const evidenceHref = (factId: string) => `/facts/adjudicate?fact=${factId.replaceAll('-', '')}`

export function validateEvidenceReference(evidenceRef: string | null | undefined): boolean {
  if (!evidenceRef) return false
  const trimmed = evidenceRef.trim()
  if (trimmed.length < 4 || trimmed.length > 120) return false
  if (UUID_TEST_RE.test(trimmed)) return false
  return /[A-Za-z0-9]/.test(trimmed)
}
