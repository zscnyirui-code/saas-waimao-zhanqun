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
  /(?:^|[_.-])(?:certs?|certificates?|certifications?|quality_system_standard|gmp|ul|ce|rohs|fcc|iso\d*|tuv|reach|fda|cb|iecee|etl|csa)(?:$|[_.-])/i
const COMPLIANCE_ATTR_RE = /(?:^|[_.-])(?:export_control|export_compliance|ear|itar|sanction|customs_hs|compliance|dual_use)(?:$|[_.-])/i
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export function isOriginAttribute(attributeKey: string): boolean {
  return ORIGIN_ATTR_RE.test(attributeKey.trim().toLowerCase())
}

export function classifyHighRiskCategory(fact: FactClaim): HighRiskCategory {
  const key = fact.attributeKey.trim().toLowerCase()
  if (ORIGIN_ATTR_RE.test(key)) return 'origin'
  if (CERT_ATTR_RE.test(key)) return 'certification'
  if (COMPLIANCE_ATTR_RE.test(key)) return 'compliance'
  const upperRisk = fact.riskLevel.trim().toUpperCase()
  if (upperRisk === 'HIGH' || upperRisk === 'CRITICAL') return 'general-high'
  return 'standard'
}

export function factNeedsEvidence(fact: FactClaim): boolean {
  return classifyHighRiskCategory(fact) !== 'standard'
}

/** Needs evidence and none of what is attached is enough. */
export function factLacksEvidence(fact: FactClaim & { readonly evidence?: readonly StoredEvidenceView[] | undefined }): boolean {
  return factNeedsEvidence(fact) && !fact.evidence?.some((e) => e.counts)
}

export function validateEvidenceReference(evidenceRef: string | null | undefined): boolean {
  if (!evidenceRef) return false
  const trimmed = evidenceRef.trim()
  if (trimmed.length < 4 || trimmed.length > 120) return false
  if (UUID_TEST_RE.test(trimmed)) return false
  return /[A-Za-z0-9]/.test(trimmed)
}
