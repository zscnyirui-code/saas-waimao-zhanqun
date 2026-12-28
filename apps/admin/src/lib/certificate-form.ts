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

export type CertificateProblem = 'number' | 'holder' | 'dates'

/** What stops these details from being saved. null also when nothing was filled in: then no record is sent. */
export function certificateProblem(d: CertificateDetails, number: string): CertificateProblem | null {
  const filled = [d.holderName, d.standard, d.issuer, d.models, d.validFrom, d.validUntil].some((v) => v.trim()) || !d.holderIsSelf || d.authorizationFileId
  if (!filled) return null
  if (!d.holderName.trim()) return 'holder'
  if (d.validFrom && d.validUntil && d.validUntil <= d.validFrom) return 'dates'
  return number.trim().length < 4 ? 'number' : null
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

const codeOf = (text: string) =>
  text
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')

/** The certificate table's code for an attribute: cert_iso_9001 is ISO_9001. A name in no list gets its own, OWN_…. */
export function schemeCodeOf(attributeKey: string): string {
  const known = codeOf(certificateName(attributeKey) ?? '')
  if (known.length >= 2) return known
  const own = `OWN_${codeOf(attributeKey.replace(/^x_/, ''))}`
  if (own.length <= 32) return own
  const hash = [...attributeKey].reduce((sum, ch) => (Math.imul(sum, 31) + (ch.codePointAt(0) ?? 0)) >>> 0, 7).toString(36)
  return `${own.slice(0, 31 - hash.length)}_${hash.toUpperCase()}`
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

/** The wording of a staff decision, for the bell and the mail. */
export function certificateCheckText(
  copy: { readonly certificateChecked: string; readonly certificateRefused: string },
  check: { readonly name: string; readonly passed: boolean; readonly reason: string | null },
): string {
  if (check.passed) return copy.certificateChecked.replace('{name}', () => check.name)
  return copy.certificateRefused.replace('{name}', () => check.name).replace('{reason}', () => check.reason ?? '')
}

/** A certificate that reached its expiry date: gone from the site, still named there, or the site could not be read. */
export interface ExpiredCertificate {
  readonly name: string
  /** the first few addresses; `more` counts the rest */
  readonly pages: string[]
  readonly more?: number
  readonly checked: boolean
}

export function certificateExpiredText(
  copy: {
    readonly certificateExpired: string
    readonly certificateExpiredShown: string
    readonly certificateExpiredUnchecked: string
    readonly certificateExpiredMore: string
  },
  expired: ExpiredCertificate,
): string {
  const words = expired.pages.length ? copy.certificateExpiredShown : expired.checked ? copy.certificateExpired : copy.certificateExpiredUnchecked
  const more = expired.more ? copy.certificateExpiredMore.replace('{count}', String(expired.more)) : ''
  return words.replace('{name}', () => expired.name).replace('{pages}', () => `${expired.pages.join(', ')}${more}`)
}
