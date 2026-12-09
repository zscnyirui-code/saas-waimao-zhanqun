'use client'

import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { SheetClose, Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { isCurrentPath, type NavItem } from './nav'
import { NavIcon } from './nav-icons'

/** 手机底部“更多”：点开侧边面板，列出完整桌面导航（底部五个入口之外的页面也能到达）。焦点陷阱、Esc 关闭与回焦由 Radix Dialog 提供。 */
export function MoreSheet({ items, current }: { items: NavItem[]; current: string }) {
  const t = useTranslations()
  const row =
    'ui-interactive flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-sm text-ink-muted hover:bg-surface-hover hover:text-ink aria-[current=page]:bg-brand-soft aria-[current=page]:font-medium aria-[current=page]:text-brand'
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
        <nav aria-label={t('nav.more')}>
          <ul className="space-y-0.5">
            {items.map((item) => (
              <li key={item.key}>
                <SheetClose asChild>
                  <Link
                    href={item.href}
                    aria-current={isCurrentPath(current, item.href) && !item.children?.some((c) => isCurrentPath(current, c.href)) ? 'page' : undefined}
                    className={row}
                  >
                    {item.icon ? <NavIcon name={item.icon} className="shrink-0" /> : null}
                    {t(`nav.${item.key}`)}
                  </Link>
                </SheetClose>
                {item.children ? (
                  <ul className="space-y-0.5 pl-9">
                    {item.children.map((child) => (
                      <li key={child.key}>
                        <SheetClose asChild>
                          <Link href={child.href} aria-current={isCurrentPath(current, child.href) ? 'page' : undefined} className={row}>
                            {t(`nav.${child.key}`)}
                          </Link>
                        </SheetClose>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </nav>
      </SheetContent>
    </Sheet>
  )
}
