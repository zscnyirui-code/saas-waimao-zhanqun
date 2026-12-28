// The certificate details a merchant records (B2-09). Pure: the server and the pages share these rules.
import { certificateName } from './fact-attributes.ts'

export interface CertificateDetails {
  readonly number: string
  readonly standard: string
  readonly issuer: string
  readonly holderName: string
  readonly holderIsSelf: boolean
  /** required to speak in the merchant's own name when the holder is somebody else */
  readonly authorizationFileId: string | null
  readonly models: string
  readonly validFrom: string
  readonly validUntil: string
}

export const EMPTY_CERTIFICATE: CertificateDetails = {
  number: '',
  standard: '',
  issuer: '',
  holderName: '',
  holderIsSelf: true,
  authorizationFileId: null,
  models: '',
  validFrom: '',
  validUntil: '',
}

/** What the request carries: empty fields are left out. */
export function certificateBody(d: CertificateDetails) {
  const text = (value: string) => value.trim() || undefined
  return {
    number: d.number.trim(),
    standard: text(d.standard),
    issuer: text(d.issuer),
    holderName: d.holderName.trim(),
    holderIsSelf: d.holderIsSelf,
    ...(!d.holderIsSelf && d.authorizationFileId ? { authorizationFileId: d.authorizationFileId } : {}),
    models: d.models
      .split(/[,，;；\n]/)
      .map((m) => m.trim())
      .filter(Boolean),
    validFrom: text(d.validFrom),
    validUntil: text(d.validUntil),
  }
}

/** The certificate table's code for an attribute: cert_iso_9001 is ISO_9001. A name in no list is CERT. */
export function schemeCodeOf(attributeKey: string): string {
  const code = certificateName(attributeKey)
    ?.toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
  return code && code.length >= 2 ? code : 'CERT'
}

export type CertificateState = 'waiting' | 'checked' | 'refused' | 'expiring' | 'expired'

/** What the merchant is told. `today` and `validUntil` are UTC days; a certificate is void from its last day on. */
export function certificateState(checks: readonly string[], validUntil: string | null, today: string): CertificateState {
  if (validUntil && validUntil <= today) return 'expired'
  if (checks.length === 0 || checks.includes('PENDING')) return 'waiting'
  if (checks.includes('FAILED')) return 'refused'
  const soon = new Date(`${today}T00:00:00Z`)
  soon.setUTCDate(soon.getUTCDate() + 30)
  return validUntil && validUntil <= soon.toISOString().slice(0, 10) ? 'expiring' : 'checked'
}
