import Link from 'next/link'

const COPY = {
  en: {
    empty: 'Your credits are used up. Paid features stop until you top up; the website and inquiries keep working.',
    low: 'Your balance is at or below the low-balance line you set.',
  },
  'zh-CN': {
    empty: '钱包余额已用完。充值前按量计费的功能无法使用；建站和收询盘不受影响。',
    low: '钱包余额已低于您设置的提醒线。',
  },
} as const

export function LowCreditsNotice({
  state,
  locale,
  href,
  action,
  className = '',
}: {
  state: 'empty' | 'low'
  locale: string
  href: string
  action: string
  className?: string
}) {
  return (
    <div data-low-credits={state} className={`rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-sm text-ink ${className}`}>
      <p>{COPY[locale === 'en' ? 'en' : 'zh-CN'][state]}</p>
      <Link href={href} className="inline-flex min-h-11 items-center font-medium text-brand underline">
        {action}
      </Link>
    </div>
  )
}
