// The attributes a merchant picks by name when adding a fact, and the key a typed name is stored under. Pure.

/** Certificates: the key says "certificate" to lib/fact-evidence-rule.ts, the name is the standard's own. */
export const CERTIFICATE_ATTRIBUTES = [
  ['cert_ce', 'CE'],
  ['cert_rohs', 'RoHS'],
  ['cert_reach', 'REACH'],
  ['cert_fcc', 'FCC'],
  ['cert_ul', 'UL'],
  ['cert_etl', 'ETL'],
  ['cert_fda', 'FDA'],
  ['cert_iso_9001', 'ISO 9001'],
  ['cert_iso_14001', 'ISO 14001'],
] as const

/** The proper name of a certificate however its key was typed: ce_certificate, x_ce, cert_iso9001. */
export function certificateName(attributeKey: string): string | undefined {
  const core = attributeKey
    .replace(/^x_/, '')
    .replace(/^cert(?:ificate|ification)?_|_cert(?:ificate|ification)?$/g, '')
    .replaceAll('_', '')
  return CERTIFICATE_ATTRIBUTES.find(([key]) => key.slice(5).replaceAll('_', '') === core)?.[1]
}

const KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const fold = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')

/** Keeps two names without Latin letters apart. */
const hash = (text: string) => [...text].reduce((sum, ch) => (Math.imul(sum, 31) + (ch.codePointAt(0) ?? 0)) >>> 0, 7).toString(36)

/**
 * The key for what was typed: a known name or a key as it stands, otherwise a key of the merchant's own (x_) whose
 * words still tell the evidence rule about a certificate or an origin. `ownName` is then the label to store with it.
 */
export function attributeKeyFor(typed: string, known: Readonly<Record<string, string>>): { key: string; ownName?: string } {
  const text = typed.trim()
  if (KEY_RE.test(text)) return { key: text }
  // the key the product forms write wins over a pack's key with the same name
  const match = ['country_of_origin', ...Object.keys(known)].find((key) => known[key] !== undefined && fold(known[key]) === fold(text))
  if (match) return { key: match }
  const certificate = certificateName(
    text
      .toLowerCase()
      .replace(/认证|證書|证书|認證|certificate|certification/g, '')
      .replace(/[^a-z0-9]+/g, ''),
  )
  if (certificate) return { key: `cert_${certificate.toLowerCase().replace(/[^a-z0-9]+/g, '_')}` }
  const marker = /认证|認證|证书|證書/.test(text) ? 'cert_' : /原产|原產|产地|產地/.test(text) ? 'origin_' : ''
  const latin = text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  const words = /[\u3400-\u9fff]/.test(text) || !latin ? [latin, hash(text)].filter(Boolean).join('_') : latin
  return { key: `x_${marker}${words}`.slice(0, 63).replace(/_+$/, ''), ownName: text }
}
