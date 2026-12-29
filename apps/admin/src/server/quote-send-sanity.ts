// Pre-send sanity check for a quote about to be issued: the merchant gets every problem
// at once instead of discovering a zero or inconsistent quote after it reached the buyer.
import { isCurrencyCode } from '@platform/core'

export interface QuoteSanityLine {
  readonly position: number
  readonly kind: string
  readonly quantity: string
  readonly unitPriceMinor: string | null
  readonly amountMinor: string | null
}

export interface QuoteSanityInput {
  readonly currency: string | null | undefined
  readonly totalMinor: string
  readonly validUntil: Date | string | null | undefined
  readonly lines: readonly QuoteSanityLine[]
}

/** round(quantity * unitPriceMinor), half up, matching the quote_line generated column. Quantity has at most 3 decimals. */
function expectedAmountMinor(quantity: string, unitPriceMinor: bigint): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(quantity.trim())
  if (!match) return null
  const milliQuantity = BigInt(match[1] ?? '0') * 1000n + BigInt((match[2] ?? '').padEnd(3, '0') || '0')
  const product = milliQuantity * unitPriceMinor
  return (product + 500n) / 1000n
}

function toBigIntOrNull(value: string | null): bigint | null {
  if (value === null || !/^-?\d+$/.test(value.trim())) return null
  return BigInt(value.trim())
}

/**
 * Problem codes, one per problem found; empty means the quote is sane to send.
 * A zero-priced shipping line is free shipping and stays allowed; a zero-priced goods
 * line, or a total that is not positive, is not a quote a buyer should receive.
 */
export function quoteSendSanityProblems(input: QuoteSanityInput, now: Date = new Date()): string[] {
  const problems: string[] = []
  if (!isCurrencyCode(input.currency)) problems.push('missing_currency')
  if (input.lines.length === 0) problems.push('no_lines')

  let amountSum = 0n
  let amountsKnown = input.lines.length > 0
  for (const line of input.lines) {
    const at = `line_${line.position + 1}`
    const quantity = Number(line.quantity)
    if (!Number.isFinite(quantity) || quantity <= 0) problems.push(`${at}_quantity_not_positive`)
    const unitPrice = toBigIntOrNull(line.unitPriceMinor)
    if (line.unitPriceMinor === null) {
      problems.push(`${at}_unpriced`)
      amountsKnown = false
      continue
    }
    if (unitPrice === null || unitPrice < 0n) {
      problems.push(`${at}_unit_price_invalid`)
      amountsKnown = false
      continue
    }
    if (unitPrice === 0n && line.kind !== 'SHIPPING') problems.push(`${at}_unit_price_zero`)
    const amount = toBigIntOrNull(line.amountMinor)
    const expected = expectedAmountMinor(line.quantity, unitPrice)
    if (amount === null || expected === null || amount !== expected) {
      problems.push(`${at}_amount_mismatch`)
      amountsKnown = false
      continue
    }
    amountSum += amount
  }

  const total = toBigIntOrNull(input.totalMinor)
  if (total === null || total <= 0n) problems.push('total_not_positive')
  else if (amountsKnown && amountSum !== total) problems.push('total_mismatch')

  if (input.validUntil !== null && input.validUntil !== undefined) {
    const until = input.validUntil instanceof Date ? input.validUntil : new Date(input.validUntil)
    if (!Number.isFinite(until.getTime()) || until.getTime() <= now.getTime()) problems.push('validity_in_past')
  }
  return problems
}
