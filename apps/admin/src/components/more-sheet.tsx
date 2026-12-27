'use client'

import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import en from './mobile/messages/en.json'
import zhCN from './mobile/messages/zh-CN.json'
import { isCurrentPath, type NavItem } from './nav'
import { NavGate, useVisibleNav } from './nav-access'
import { NavIcon } from './nav-icons'

const BUSINESS_KEYS = new Set(['home', 'customers', 'quotes', 'products', 'facts', 'assets', 'analytics'])
const ACCOUNT_KEYS = new Set(['wallet', 'settings'])

const MOBILE_ROUTE_OVERRIDE: Partial<Record<string, string>> = {
  products: '/mobile/products',
  analytics: '/mobile/analytics',
}

/** 手机底部“更多”：按 Figma M06（12:421）分组卡片呈现经营与账户入口（同时保留 /more 完整分组页入口与 Radix Dialog 焦点陷阱/Esc 关闭）。 */
export function MoreSheet({ items, current }: { items: NavItem[]; current: string }) {
  const t = useTranslations()
  const locale = useLocale()
  const copy = (locale === 'en' ? en : zhCN).m06

  const visible = useVisibleNav(items)

  const businessItems = visible.filter((i) => BUSINESS_KEYS.has(i.key))
  const accountItems = visible.filter((i) => ACCOUNT_KEYS.has(i.key))
  const otherItems = visible.filter((i) => !BUSINESS_KEYS.has(i.key) && !ACCOUNT_KEYS.has(i.key))

  const row =
    'ui-interactive flex min-h-11 items-center justify-between gap-3 px-3.5 py-2.5 text-sm font-medium text-ink hover:bg-surface-hover aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand'

  const renderGroup = (heading: string, list: NavItem[]) => (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
      <h3 className="border-b border-line px-3.5 py-2.5 text-xs font-medium text-ink-muted">{heading}</h3>
      <ul className="divide-y divide-line">
        {list.map((item) => {
          const href = MOBILE_ROUTE_OVERRIDE[item.key] ?? item.href
          return (
            <li key={item.key}>
              <SheetClose asChild>
                <Link href={href} aria-current={isCurrentPath(current, item.href) ? 'page' : undefined} className={row}>
                  <span className="flex min-w-0 items-center gap-3">
                    {item.icon ? <NavIcon name={item.icon} className="size-4 shrink-0 text-ink-muted" /> : null}
                    <span className="truncate">{t(`nav.${item.key}`)}</span>
                  </span>
                  <span aria-hidden="true" className="text-xs text-ink-subtle">
                    ›
                  </span>
                </Link>
              </SheetClose>
            </li>
          )
        })}
      </ul>
    </section>
  )

  return (
    <Sheet>
      <SheetTrigger
        aria-label={t('nav.more')}
        className="flex min-h-11 w-full flex-col items-center justify-center gap-1 border-t-2 border-transparent px-1 py-2 text-center text-xs text-ink-muted"
      >
        <NavIcon name="more" className="size-5" />
        {t('nav.more')}
      </SheetTrigger>
      <SheetContent closeLabel={t('common.close')} aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{t('nav.more')}</SheetTitle>
        </SheetHeader>
        <nav aria-label={t('nav.more')} className="space-y-3">
          {renderGroup(copy.businessTitle, businessItems)}
          {renderGroup(copy.accountTitle, accountItems)}
          {otherItems.length > 0 ? renderGroup(t('nav.primary'), otherItems) : null}
          <NavGate href="/content">
            <SheetClose asChild>
              <Link
                href="/content"
                data-mobile-nav-content="true"
                aria-current={isCurrentPath(current, '/content') ? 'page' : undefined}
                className="ui-interactive flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-sm font-medium text-ink hover:bg-surface-hover aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <NavIcon name="site" className="size-4 shrink-0 text-ink-muted" />
                  <span className="truncate">{copy.content}</span>
                </span>
                <span aria-hidden="true" className="text-xs text-ink-subtle">
                  ›
                </span>
              </Link>
            </SheetClose>
          </NavGate>
          <SheetClose asChild>
            <Link
              href="/more"
              aria-current={isCurrentPath(current, '/more') ? 'page' : undefined}
              className="ui-interactive flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 text-sm font-medium text-brand hover:bg-surface-hover"
            >
              {copy.openFullMore}
            </Link>
          </SheetClose>
        </nav>
      </SheetContent>
    </Sheet>
  )
}
