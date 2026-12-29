'use client'

// A5-05: the currency choice before a wallet exists, on the forms whose submit creates it.
import type { WalletCurrency } from '@platform/core'
import { useId } from 'react'
import { isUsableCurrency, type WalletCurrencyOption } from '@/lib/wallet-currency-choice'

const COPY = {
  'zh-CN': {
    label: '结算币种',
    placeholder: '请选择币种',
    receivable: '有收款账户',
    notReceivable: '暂无收款账户',
    priced: '已公布价格',
    notPriced: '尚未公布价格',
    permanent: '本工作区还没有钱包：提交后以所选币种开户，之后不能更改。',
    noneUsable: '目前没有既能收款又能使用的币种。请先联系平台客服，暂时不要选定币种或转账。',
  },
  en: {
    label: 'Wallet currency',
    placeholder: 'Choose a currency',
    receivable: 'receiving account',
    notReceivable: 'no receiving account',
    priced: 'price published',
    notPriced: 'no price published',
    permanent: 'This workspace has no wallet yet: submitting opens it in the chosen currency, which cannot be changed later.',
    noneUsable: 'No currency can be both paid and used at the moment. Contact platform support before choosing a currency or transferring.',
  },
} as const

export function currencyOptionLabel(option: WalletCurrencyOption, locale: 'zh-CN' | 'en'): string {
  const copy = COPY[locale]
  const account = option.receivable ? copy.receivable : copy.notReceivable
  const price = option.priced ? copy.priced : copy.notPriced
  return locale === 'en' ? `${option.code} (${account}, ${price})` : `${option.code}（${account}，${price}）`
}

/** Shown under a currency choice when no currency can be both paid and used */
export function NoUsableCurrencyNotice({ options, locale }: { readonly options: readonly WalletCurrencyOption[]; readonly locale: 'zh-CN' | 'en' }) {
  return options.some(isUsableCurrency) ? null : (
    <p role="status" data-currency-none-usable="" className="type-caption text-ink [overflow-wrap:anywhere]">
      {COPY[locale].noneUsable}
    </p>
  )
}

export function BankBlockedNotice({ text }: { readonly text: string | null }) {
  return text ? (
    <p role="status" data-bank-blocked="" className="type-caption text-ink [overflow-wrap:anywhere]">
      {text}
    </p>
  ) : null
}

export function WalletCurrencyChoice({
  options,
  value,
  onChange,
  locale,
  disabled = false,
}: {
  readonly options: readonly WalletCurrencyOption[]
  /** null while nothing is selected: the form must not be submitted */
  readonly value: WalletCurrency | null
  readonly onChange: (currency: WalletCurrency) => void
  readonly locale: 'zh-CN' | 'en'
  readonly disabled?: boolean
}) {
  const id = useId()
  const copy = COPY[locale]
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block type-body-strong text-ink">
        {copy.label}
      </label>
      <select
        id={id}
        name="currency"
        data-wallet-currency-choice=""
        value={value ?? ''}
        disabled={disabled}
        aria-describedby={`${id}-note`}
        onChange={(e) => onChange(e.currentTarget.value as WalletCurrency)}
        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-body text-ink disabled:opacity-55"
      >
        <option value="" disabled>
          {copy.placeholder}
        </option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {currencyOptionLabel(o, locale)}
          </option>
        ))}
      </select>
      <p id={`${id}-note`} className="type-caption text-warn [overflow-wrap:anywhere]">
        {copy.permanent}
      </p>
      <NoUsableCurrencyNotice options={options} locale={locale} />
    </div>
  )
}
