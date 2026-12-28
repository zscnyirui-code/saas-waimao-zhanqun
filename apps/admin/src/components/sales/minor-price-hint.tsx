// Quote prices are typed in whole minor units (1850 = 18.50). The field says what a number is worth, offers the minor
// units for what was typed as money, and questions an amount under 1.00. Nothing is changed without a click.

import { getCurrencyMinorExponent } from './payment-model'

function digitsOf(currency: string): number | null {
  const code = currency.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(code) ? getCurrencyMinorExponent(code) : null
}

function moneyText(currency: string, minor: bigint, digits: number): string {
  const padded = minor.toString().padStart(digits + 1, '0')
  return `${currency} ${digits ? `${padded.slice(0, -digits)}.${padded.slice(-digits)}` : padded}`
}

export function minorPriceHint(locale: string, currency: string, text: string): string {
  const match = /^(\d{1,15})(?:\.(\d+))?$/.exec(text.trim())
  const digits = digitsOf(currency)
  if (!match || digits === null) return ''
  const [, whole = '', fraction] = match
  if (fraction !== undefined && fraction.length > digits) return ''
  const minor = BigInt(fraction === undefined ? whole : whole + fraction.padEnd(digits, '0'))
  const money = moneyText(currency, minor, digits)
  if (fraction === undefined) return `= ${money}`
  return locale === 'en' ? `Type ${minor} for ${money}.` : `${money} 请输入 ${minor}。`
}

/** "type 1850 for USD 18.50": the unit of a price field in plain words. */
export function minorUnitExample(locale: string, currency: string): string {
  const code = digitsOf(currency) === null ? 'USD' : currency
  const digits = digitsOf(code) ?? 2
  const typed = digits === 3 ? 18500n : 1850n
  const money = moneyText(code, typed, digits)
  return locale === 'en' ? `type ${typed} for ${money}` : `填 ${typed} 表示 ${money}`
}

/** A whole number worth less than 1.00: what it is, and what was probably meant. */
export function smallAmount(locale: string, currency: string, text: string) {
  const digits = digitsOf(currency)
  if (!digits || !/^\d{1,15}$/.test(text.trim())) return null
  const minor = BigInt(text.trim())
  const scale = 10n ** BigInt(digits)
  if (minor <= 0n || minor >= scale) return null
  const is = moneyText(currency, minor, digits)
  const meant = moneyText(currency, minor * scale, digits)
  return {
    words: locale === 'en' ? `This is ${is}. Did you mean ${meant}?` : `这是 ${is}。你是想填 ${meant} 吗？`,
    button: locale === 'en' ? `Use ${meant}` : `改为 ${meant}`,
    minor: (minor * scale).toString(),
  }
}

/**
 * What was typed with a decimal mark, as minor units; null when it can be read two ways or has too many decimals.
 * A comma is a decimal mark only before one or two digits: before three it may group thousands.
 */
function typedAsMoney(currency: string, text: string): { minor: string; money: string } | null {
  const digits = digitsOf(currency)
  const match = /^(\d{1,12})(?:\.(\d+)|,(\d{1,2}))$/.exec(text.trim())
  const fraction = match?.[2] ?? match?.[3]
  if (!match || !digits || fraction === undefined || fraction.length > digits) return null
  const minor = BigInt(`${match[1]}${fraction.padEnd(digits, '0')}`)
  return { minor: minor.toString(), money: moneyText(currency, minor, digits) }
}

const USE = 'mt-1 inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium text-brand'

export function MinorAmountCheck({
  id,
  locale,
  currency,
  text,
  onUse,
}: {
  readonly id: string
  readonly locale: string
  readonly currency: string
  readonly text: string
  readonly onUse: (minor: string) => void
}) {
  const en = locale === 'en'
  const typed = text.trim()
  const digits = digitsOf(currency)
  const whole = /^\d{1,15}$/.test(typed)
  const asMoney = whole ? null : typedAsMoney(currency, typed)
  const small = smallAmount(locale, currency, typed)
  let body = null
  if (digits !== null && typed) {
    if (small) {
      body = (
        <>
          <p className="rounded-[var(--radius-control)] bg-warn-soft px-2 py-1 text-sm font-semibold text-ink">{small.words}</p>
          <button type="button" className={USE} onClick={() => onUse(small.minor)}>
            {small.button}
          </button>
        </>
      )
    } else if (whole) {
      body = (
        <p data-price-hint="" className="text-sm font-semibold text-ink tabular-nums">
          = {moneyText(currency, BigInt(typed), digits)}
        </p>
      )
    } else if (asMoney) {
      body = (
        <>
          <p className="text-sm text-ink">{minorPriceHint(locale, currency, typed.replace(',', '.'))}</p>
          <button type="button" className={USE} onClick={() => onUse(asMoney.minor)}>
            {en ? `Use ${asMoney.money}` : `改为 ${asMoney.money}`}
          </button>
        </>
      )
    } else {
      const example = minorUnitExample(locale, currency)
      body = <p className="text-sm text-danger">{en ? `Not clear. Use digits only: ${example}.` : `看不出金额。请只填数字：${example}。`}</p>
    }
  }
  // always in the page, so that a screen reader hears what appears in it
  return (
    <div id={id} aria-live="polite" className="min-w-0 [overflow-wrap:anywhere]">
      {body}
    </div>
  )
}
