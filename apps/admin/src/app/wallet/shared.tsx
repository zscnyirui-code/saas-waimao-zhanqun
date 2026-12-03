// 钱包页面共用：金额格式化（micros、最小货币单位）、页内切换、错误态
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { cn } from '@/lib/utils'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

const EXP: Record<string, number> = { VND: 0 }
export const exponent = (currency: string) => EXP[currency] ?? 2

/** micros → 带币种符号的金额；precise 时最多保留 6 位小数（用量明细里的小额） */
export function fmtMicros(micros: number, currency: string, locale: string, precise = false): string {
  const exp = exponent(currency)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exp,
    maximumFractionDigits: precise ? Math.max(exp, 6) : exp,
  }).format(micros / 1_000_000)
}

export function fmtMinor(minor: number, currency: string, locale: string): string {
  const exp = exponent(currency)
  return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: exp, maximumFractionDigits: exp }).format(minor / 10 ** exp)
}

/** micros → 输入框里的十进制字符串（按币种小数位，向下取整） */
export function microsToInput(micros: number | null, currency: string): string {
  if (micros === null) return ''
  const exp = exponent(currency)
  const minor = Math.floor(micros / (1_000_000 / 10 ** exp))
  return exp === 0 ? String(minor) : (minor / 10 ** exp).toFixed(exp)
}

const TABS = [
  ['overview', '/wallet'],
  ['topup', '/wallet/topup'],
  ['usage', '/wallet/usage'],
  ['invoices', '/wallet/invoices'],
] as const

export async function WalletTabs({ current }: { current: (typeof TABS)[number][0] }) {
  const t = await getTranslations('wallet.tabs')
  return (
    <nav aria-label={t('label')} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      {TABS.map(([key, href]) => (
        <Link
          key={key}
          href={href}
          aria-current={current === key ? 'page' : undefined}
          className={cn(
            'ui-interactive inline-flex shrink-0 items-center rounded-full border px-3 py-1 text-sm',
            current === key ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
          )}
        >
          {t(key)}
        </Link>
      ))}
    </nav>
  )
}

export function PageError({ reason, t, tAll }: { reason: string; t: (k: string) => string; tAll: (k: string) => string }) {
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm">
      {reason === 'no_member' ? t('noMember') : reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
    </section>
  )
}
