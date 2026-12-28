// A price field holds whole minor units. Say at once what the typed number is worth, and what to type for a decimal one.

function digitsOf(currency: string): number | null {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return null
  }
}

export function minorPriceHint(locale: string, currency: string, text: string): string {
  const match = /^(\d{1,15})(?:\.(\d+))?$/.exec(text.trim())
  const digits = digitsOf(currency)
  if (!match || digits === null) return ''
  const [, whole = '', fraction] = match
  if (fraction !== undefined && fraction.length > digits) return ''
  const minor = BigInt(fraction === undefined ? whole : whole + fraction.padEnd(digits, '0')).toString()
  const padded = minor.padStart(digits + 1, '0')
  const money = `${currency} ${digits ? `${padded.slice(0, -digits)}.${padded.slice(-digits)}` : padded}`
  if (fraction === undefined) return `= ${money}`
  return locale === 'en' ? `Type ${minor} for ${money}.` : `${money} 请输入 ${minor}。`
}

export function MinorPriceHint({ locale, currency, text }: { readonly locale: string; readonly currency: string; readonly text: string }) {
  const hint = minorPriceHint(locale, currency, text)
  return hint ? (
    <span data-price-hint="" className="text-xs font-normal text-ink-muted">
      {hint}
    </span>
  ) : null
}
