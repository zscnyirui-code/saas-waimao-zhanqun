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
  /** Play money from a sandbox payment; it is worded as such, never as money received. */
  readonly sandbox?: boolean
}

export function topupCreditedText(copy: { readonly topupCreditedTitle: string; readonly topupSandboxTitle: string }, credit: TopupCredit): string {
  const template = credit.sandbox ? copy.topupSandboxTitle : copy.topupCreditedTitle
  const money = (micros: string) => `${credit.currency} ${plainAmountFromMicros(micros, credit.currency)}`
  return template.replace('{amount}', money(credit.amountMicros)).replace('{balance}', money(credit.balanceMicros))
}

/** The low-balance notice with what is left, in the drawer and in the e-mail */
export function lowBalanceText(copy: { readonly lowBalanceTitle: string }, low: { readonly currency: string; readonly availableMicros: string }): string {
  return copy.lowBalanceTitle.replace('{balance}', `${low.currency} ${plainAmountFromMicros(low.availableMicros, low.currency)}`)
}

/** What the merchant is told about a decided refund request, in the bell and in the e-mail alike */
export function refundDecisionText(
  copy: { refundApproved: { title: string; body: string }; refundRefused: { title: string; body: string } },
  decided: { result: string; currency: string | null; approvedMicros: string | null; note: string | null },
): { title: string; body: string } | null {
  if (decided.result === 'APPROVED' && decided.currency && decided.approvedMicros) {
    const amount = `${decided.currency} ${plainAmountFromMicros(decided.approvedMicros, decided.currency)}`
    return { title: copy.refundApproved.title, body: copy.refundApproved.body.replace('{amount}', () => amount) }
  }
  // what staff wrote for the merchant comes first
  if (decided.result === 'REJECTED') {
    return { title: copy.refundRefused.title, body: (decided.note ? `${decided.note} ` : '') + copy.refundRefused.body }
  }
  return null
}
