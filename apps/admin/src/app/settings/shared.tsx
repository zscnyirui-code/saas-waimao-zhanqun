// 设置页面共用：左侧二级导航（手机端改为横向标签）、错误态、无权限提示
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { Card } from '@/components/ui/field'
import { cn } from '@/lib/utils'

const LIVE = [
  ['members', '/settings/members'],
  ['inquiries', '/settings/inquiries'],
  ['notifications', '/settings/notifications'],
] as const
const SOON = ['company', 'brand', 'kyb', 'audit', 'export', 'security'] as const

export type SettingsSection = (typeof LIVE)[number][0]

export async function SettingsNav({ current }: { current: SettingsSection }) {
  const t = await getTranslations('settings.nav')
  return (
    <nav aria-label={t('label')} className="min-w-0 lg:sticky lg:top-4 lg:self-start">
      <ul className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:mx-0 lg:grid lg:gap-0.5 lg:overflow-visible lg:rounded-[var(--radius-card)] lg:border lg:border-line lg:bg-surface lg:p-2">
        {LIVE.map(([key, href]) => (
          <li key={key} className="shrink-0">
            <Link
              href={href}
              aria-current={current === key ? 'page' : undefined}
              className={cn(
                'ui-interactive flex min-h-9 items-center rounded-full border px-3 text-sm lg:rounded-[var(--radius-control)] lg:border-transparent',
                current === key
                  ? 'border-brand bg-brand-soft font-medium text-brand'
                  : 'border-line bg-surface text-ink-muted hover:text-ink lg:bg-transparent',
              )}
            >
              {t(key)}
            </Link>
          </li>
        ))}
        {SOON.map((key) => (
          <li key={key} className="hidden lg:block">
            <span aria-disabled="true" className="flex min-h-9 items-center justify-between gap-2 px-3 text-sm text-ink-subtle">
              {t(key)}
              <span className="text-xs">{t('soon')}</span>
            </span>
          </li>
        ))}
      </ul>
    </nav>
  )
}

export function SettingsLayout({ nav, children }: { nav: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-[13rem_minmax(0,1fr)] [&>*]:min-w-0">
      {nav}
      <div className="grid min-w-0 content-start gap-5 [&>*]:min-w-0">{children}</div>
    </div>
  )
}

export function PageError({ reason, t, tAll }: { reason: string; t: (k: string) => string; tAll: (k: string) => string }) {
  return (
    <Card className="p-5 text-sm">
      {reason === 'no_member'
        ? t('noMember')
        : reason === 'forbidden'
          ? t('needManager')
          : reason === 'invalid_input'
            ? tAll('errors.invalid_input')
            : t('dbDown')}
    </Card>
  )
}
