// 营销四个子页的页内切换（手机端底栏只有“营销”一项，靠这里切换子页）
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { cn } from '@/lib/utils'

const TABS = [
  ['posts', '/marketing/posts'],
  ['plans', '/marketing/plans'],
  ['accounts', '/marketing/accounts'],
  ['grants', '/marketing/grants'],
] as const

export async function MarketingTabs({ current, badge }: { current: (typeof TABS)[number][0]; badge?: number }) {
  const t = await getTranslations('marketing.tabs')
  return (
    <nav aria-label={t('label')} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      {TABS.map(([key, href]) => (
        <Link
          key={key}
          href={href}
          aria-current={current === key ? 'page' : undefined}
          className={cn(
            'ui-interactive inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm',
            current === key ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
          )}
        >
          {t(key)}
          {key === 'posts' && badge ? <span className="rounded-full bg-warn-soft px-1.5 text-xs text-warn">{badge}</span> : null}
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
