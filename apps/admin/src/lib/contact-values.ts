// What the contact table can store, shared by the import page (before sending) and the import route.

/** E.164, or null when there is no + / 00 country code to build it from. */
export function toE164(raw: string): string | null {
  const text = raw
    .replace(/\(\s*0\s*\)/g, '')
    .trim()
    .replace(/^\(\s*(\+|00)\s*(\d+)\s*\)/, '$1$2')
  if (!/^(\+|00)/.test(text)) return null
  const digits = text.replace(/^00/, '').replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null
}

/** A phone cell: digits and the usual separators only, so letters are not silently stripped. */
export function phoneCellToE164(raw: string): string | null {
  // \s 含不换行空格；"(+49) …" 是带括号的国家区号。
  return /^(\(\s*\+?\d+\s*\)|\+?\d)[\d\s()./-]*$/.test(raw.trim()) ? toE164(raw) : null
}

// Intl also names these, which are not current ISO 3166-1 codes.
const NOT_ISO = new Set('AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH QO RH SU TA TP UK UN VD XA XB XK YD YU ZR ZZ'.split(' '))
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })

/** Upper-case ISO 3166-1 alpha-2, or null for anything else (country names included). */
export function toCountryCode(raw: string): string | null {
  const code = raw.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(code) && !NOT_ISO.has(code) && regions.of(code) ? code : null
}
