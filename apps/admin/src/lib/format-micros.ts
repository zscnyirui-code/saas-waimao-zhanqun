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
  const left = plainAmountFromMicros(low.availableMicros, low.currency)
  // an overdrawn wallet reads -CNY 1.872, the minus first as on the wallet page
  const balance = left.startsWith('-') ? `-${low.currency} ${left.slice(1)}` : `${low.currency} ${left}`
  return copy.lowBalanceTitle.replace('{balance}', balance)
}

/** What the merchant is told about a decided refund request, in the bell and in the e-mail alike */
export function refundDecisionText(
  copy: { refundApproved: { title: string; body: string; bodyWithFee: string }; refundRefused: { title: string; body: string } },
  decided: {
    result: string
    currency: string | null
    approvedMicros: string | null
    feeMinor: string | null
    payoutMinor: string | null
    note: string | null
  },
): { title: string; body: string } | null {
  if (decided.result === 'APPROVED' && decided.currency && decided.approvedMicros) {
    const currency = decided.currency
    const money = (micros: string) => `${currency} ${plainAmountFromMicros(micros, currency)}`
    const ofMinor = (minor: string) => money(String(BigInt(minor) * (currency === 'VND' ? 1_000_000n : 10_000n)))
    const amount = money(decided.approvedMicros)
    // a kept fee makes what is transferred differ from what was approved
    if (decided.feeMinor && decided.payoutMinor && BigInt(decided.feeMinor) > 0n) {
      const body = copy.refundApproved.bodyWithFee
        .replace('{amount}', () => amount)
        .replace('{fee}', ofMinor(decided.feeMinor))
        .replace('{payout}', ofMinor(decided.payoutMinor))
      return { title: copy.refundApproved.title, body }
    }
    return { title: copy.refundApproved.title, body: copy.refundApproved.body.replace('{amount}', () => amount) }
  }
  // what staff wrote for the merchant comes first
  if (decided.result === 'REJECTED') {
    return { title: copy.refundRefused.title, body: (decided.note ? `${decided.note} ` : '') + copy.refundRefused.body }
  }
  return null
}
