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

/**
 * The certification schemes, once: what a fact key is matched by (attr) and how text spells each one. An ambiguous mark
 * is a short word that is also an ordinary one or part of a name, so text needs more than the mark to claim it.
 */
export const CERTIFICATION_SCHEMES: readonly {
  readonly name: string
  readonly attr: string
  readonly spelled: string
  readonly ambiguous?: true
}[] = [
  { name: 'ISO', attr: 'iso_9001', spelled: String.raw`ISO[\s-]?\d{4,5}(?:[:-]\d{4})?` },
  { name: 'IATF 16949', attr: 'iatf16949', spelled: String.raw`IATF[\s-]?16949` },
  { name: 'AS9100', attr: 'as9100', spelled: String.raw`AS[\s-]?9100[A-D]?` },
  { name: 'OHSAS 18001', attr: 'ohsas18001', spelled: String.raw`OHSAS[\s-]?18001` },
  { name: 'SA8000', attr: 'sa8000', spelled: String.raw`SA[\s-]?8000` },
  { name: 'ETL', attr: 'etl', spelled: 'ETL', ambiguous: true },
  { name: 'ETL', attr: 'cetl', spelled: 'cETL(?:us)?' },
  { name: 'CE', attr: 'ce', spelled: 'CE', ambiguous: true },
  { name: 'CE-RED', attr: 'ce_red', spelled: 'CE[\\s-]RED' },
  { name: 'UL', attr: 'ul', spelled: String.raw`UL(?:\s?\d{2,5})?`, ambiguous: true },
  { name: 'UL', attr: 'cul', spelled: 'cUL(?:us)?' },
  { name: 'RoHS', attr: 'rohs', spelled: 'RoHS' },
  { name: 'REACH', attr: 'reach', spelled: 'REACH', ambiguous: true },
  { name: 'FCC', attr: 'fcc', spelled: 'FCC', ambiguous: true },
  { name: 'FDA', attr: 'fda', spelled: 'FDA', ambiguous: true },
  { name: 'UKCA', attr: 'ukca', spelled: 'UKCA' },
  { name: 'RCM', attr: 'rcm', spelled: 'RCM', ambiguous: true },
  { name: 'SAA', attr: 'saa', spelled: 'SAA', ambiguous: true },
  { name: 'PSE', attr: 'pse', spelled: 'PSE', ambiguous: true },
  { name: 'KC', attr: 'kc', spelled: 'KC', ambiguous: true },
  { name: 'BIS', attr: 'bis', spelled: 'BIS', ambiguous: true },
  { name: 'GS', attr: 'gs', spelled: 'GS', ambiguous: true },
  { name: 'CCC', attr: 'ccc', spelled: 'CCC|3C(?=\\s*(?:认证|證|证))', ambiguous: true },
  { name: 'CB', attr: 'cb', spelled: 'CB', ambiguous: true },
  { name: 'EAC', attr: 'eac', spelled: 'EAC', ambiguous: true },
  { name: 'VDE', attr: 'vde', spelled: 'VDE', ambiguous: true },
  { name: 'NSF', attr: 'nsf', spelled: 'NSF', ambiguous: true },
  { name: 'FSC', attr: 'fsc', spelled: 'FSC', ambiguous: true },
  { name: 'CSA', attr: 'csa', spelled: 'CSA', ambiguous: true },
  { name: 'SGS', attr: 'sgs', spelled: 'SGS', ambiguous: true },
  { name: 'DLC', attr: 'dlc', spelled: String.raw`DLC(?:\s+Premium)?`, ambiguous: true },
  { name: 'TÜV', attr: 'tuv', spelled: 'T[ÜU]V' },
  { name: 'ENEC', attr: 'enec', spelled: 'ENEC' },
  { name: 'ATEX', attr: 'atex', spelled: 'ATEX' },
  { name: 'IECEE', attr: 'iecee', spelled: 'IECEE' },
  { name: 'INMETRO', attr: 'inmetro', spelled: 'INMETRO' },
  { name: 'SASO', attr: 'saso', spelled: 'SASO' },
  { name: 'WRAS', attr: 'wras', spelled: 'WRAS' },
  { name: 'Intertek', attr: 'intertek', spelled: 'Intertek' },
  { name: 'Energy Star', attr: 'energy_star', spelled: String.raw`Energy[\s-]?Star` },
  { name: 'GOTS', attr: 'gots', spelled: 'GOTS' },
  { name: 'OEKO-TEX', attr: 'oeko_tex', spelled: String.raw`OEKO[\s-]?TEX` },
  { name: 'BRCGS', attr: 'brcgs', spelled: 'BRCGS' },
  { name: 'HACCP', attr: 'haccp', spelled: 'HACCP' },
  { name: 'GMP', attr: 'gmp', spelled: 'GMP', ambiguous: true },
  { name: 'Halal', attr: 'halal', spelled: 'Halal' },
  { name: 'Kosher', attr: 'kosher', spelled: 'Kosher' },
  { name: 'BSCI', attr: 'bsci', spelled: 'BSCI' },
  { name: 'SEDEX', attr: 'sedex', spelled: 'SEDEX' },
  { name: 'SMETA', attr: 'smeta', spelled: 'SMETA' },
]

const ORIGIN_ATTR_RE = /(?:^|[_.-])(?:country_of_origin|origin_country|place_of_origin|origin|coo|made_in|manufacturing_country)(?:$|[_.-])/i
const CERT_ATTR_RE =
  /(?:^|[_.-])(?:certs?|certificates?|certifications?|certified|quality_system_standard|gmp|rohs|fcc|iso\d+|tuv|fda|iecee|etl|csa)(?:$|[_.-])/i
const COMPLIANCE_ATTR_RE = /(?:^|[_.-])(?:export_control|export_compliance|itar|sanction|customs_hs|compliance|dual_use)(?:$|[_.-])/i
// Marks and schemes whose name is a claim wherever it stands as a word ("TÜV" is stored as tu_v).
const SCHEME_ATTR_RE =
  /(?:^|[_.-])(?:ukca|enec|tu_?v|iatf\d*|bsci|gots|oeko_?tex|halal|kosher|energy_?star|sedex|smeta|ce_?red|fsc|sa8000|as9100|ohsas\d*|haccp|brcgs|cetl(?:us)?|cul(?:us)?|atex|inmetro|vde|eac|saso|wras|intertek|gs_mark)(?:$|[_.-])/i
// Short words that are also everyday ones (max_reach_mm, x_ear_cushion, x_iso_view, x_dlc_coating): a claim only as the
// whole key or beside one of these.
const SHORT_WORDS = new Set(['reach', 'ear', 'iso', 'ce', 'cb', 'ul', 'kc', 'pse', 'saa', 'ccc', 'rcm', 'nsf', 'dlc', 'gs', 'bis', 'sgs'])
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

// What the merchant pays or earns and who supplies them, for the merchant's eyes only. A preset: on a field of their
// own the merchant says yes or no, and that wins. Any punctuation separates words; the ordinary facts are taken out first.
const ORDINARY_NAMES_RE =
  /(?<=^|_)(?:internal_(?:diameter|memory)|purchas(?:e|ing)_(?:quantity|qty|units?)|(?:freight|shipping|sample)_costs?|margin_of_error|safety_margins?|supplier_(?:type|warranty)|cost_effective(?:ness)?|low_cost)(?=_|$)|低成本|采购量|採購量|采购数量|採購數量|采购单位|採購單位|样品成本|樣品成本|运费成本|運費成本|运输成本|運輸成本|供应商类型|供應商類型|供应商保修|供應商保固/g
const INTERNAL_COST_RE =
  /(?:^|_)(?:costs?|costing|cogs|purchase|purchasing|procurement|buy(?:ing)?_?prices?|(?:floor|bottom|base|landed|factory)_?prices?|internal_(?:price|cost|note|remark)s?|(?:price|note|remark)s?_internal|1688_?(?:links?|urls?|链接|鏈接|网址|店铺|货源)|suppliers?|vendors?|margins?|mark_?ups?|profits?|rebates?|commissions?|einkaufspreise?|lieferant(?:en)?|(?:gewinn)?marge|proveedor(?:es)?|costos?|costes?|margen(?:es)?)(?:$|_)|采购|採購|成本|进价|進價|进货价|進貨價|底价|底價|利润|利潤|毛利|净利|淨利|供应商|供應商|供货商|供貨商|供货厂|供貨廠|上游工厂|上游工廠|上游厂|内部备注|內部備註|供货价|供貨價|拿货价|拿貨價|佣金|提成|返点|返點|回扣|加价率|加價率/

/** A cost, margin or supplier word in a key or in a typed name. */
export const isInternalCostKey = (name: string) =>
  INTERNAL_COST_RE.test(
    name
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '_')
      .replace(ORDINARY_NAMES_RE, ''),
  )

/**
 * Whether a fact stays with the merchant: never told to a buyer and never sent to a model. The merchant's own choice on
 * their field wins; without one the words of the key and of every typed name decide.
 */
export const isInternalFact = (attributeKey: string, names?: Partial<Record<string, string>> | null, buyerVisible?: boolean | null): boolean =>
  typeof buyerVisible === 'boolean' ? !buyerVisible : [attributeKey, ...Object.values(names ?? {})].some((name) => isInternalCostKey(name ?? ''))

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
