// Exact micros as a plain amount with at least two decimals (none for VND).
export function plainAmountFromMicros(micros: string, currency: string): string {
  const value = BigInt(micros)
  const absolute = value < 0n ? -value : value
  const fraction = String(absolute % 1_000_000n)
    .padStart(6, '0')
    .replace(/0+$/, '')
  const decimals = currency === 'VND' && !fraction ? '' : `.${fraction.padEnd(2, '0')}`
  return `${value < 0n ? '-' : ''}${absolute / 1_000_000n}${decimals}`
}

export interface TopupCredit {
  readonly currency: string
  readonly amountMicros: string
  readonly balanceMicros: string
}

export function topupCreditedText(template: string, credit: TopupCredit): string {
  const money = (micros: string) => `${credit.currency} ${plainAmountFromMicros(micros, credit.currency)}`
  return template.replace('{amount}', money(credit.amountMicros)).replace('{balance}', money(credit.balanceMicros))
}
