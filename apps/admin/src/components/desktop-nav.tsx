'use client'

import { motion } from 'motion/react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { isCurrentPath, type NavItem } from './nav'
import { useVisibleNav } from './nav-access'
import { NavIcon } from './nav-icons'

/** 桌面左侧导航列表：当前项的高亮底块用 motion 共享布局（layoutId，只做 transform），减少动效时直接切换。 */
export function DesktopNavList({ items, current }: { items: NavItem[]; current: string }) {
  const t = useTranslations()
  const visible = useVisibleNav(items)
  const isCurrent = (href: string): boolean => isCurrentPath(current, href)
  return (
    <ul className="space-y-0.5">
      {visible.map((item) => {
        const active = isCurrent(item.href) && !item.children?.some((c) => isCurrent(c.href))
        return (
          <li key={item.key}>
            <Link
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className="ui-interactive relative flex items-center gap-2.5 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-sm text-sidebar-ink hover:bg-white/6 hover:text-white aria-[current=page]:font-medium aria-[current=page]:text-on-brand"
            >
              {active ? (
                <motion.span
                  layoutId="admin-nav-active"
                  aria-hidden="true"
                  transition={{ type: 'tween', duration: 0.2, ease: 'easeOut' }}
                  className="absolute inset-0 rounded-[calc(var(--radius-control)-1px)] bg-brand"
                />
              ) : null}
              <span className="relative flex items-center gap-2.5">
                {item.icon ? <NavIcon name={item.icon} className="shrink-0" /> : null}
                {t(`nav.${item.key}`)}
              </span>
            </Link>
            {item.children && (isCurrent(item.href) || item.children.some((child) => isCurrent(child.href))) ? (
              <ul className="mt-0.5 space-y-0.5 pl-7">
                {item.children.map((child) => (
                  <li key={child.key}>
                    <Link
                      href={child.href}
                      aria-current={isCurrent(child.href) ? 'page' : undefined}
                      className="ui-interactive flex items-center rounded-[var(--radius-control)] border border-transparent px-3 py-1.5 text-sm text-sidebar-ink/80 hover:bg-white/6 hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
                    >
                      {t(`nav.${child.key}`)}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
