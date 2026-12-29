'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icons'
import { KybDraftCleanup } from '@/components/kyb-draft-cleanup'
import { isCurrentPath, type NavIconKey } from '@/components/nav'
import { useVisibleNav } from '@/components/nav-access'
import { NavIcon } from '@/components/nav-icons'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { MobileShareActionSheet } from './mobile-action-sheets'

interface GroupLinkItem {
  key: string
  label: string
  href: string
  icon: NavIconKey
}

/**
 * 手机后台 M06「更多」分组卡片（Figma 2:3 · 12:421）：
 * ① 身份卡（头像 + 成员/工作台 + 企业组织说明）
 * ② 经营卡（运营待办 / 移动审批与站点 / 客户→M10 / 报价与收款 / 产品→M11 / 资料与事实 / 素材→M12 / 数据→M13 / 内容工作台）
 * ③ 账户卡（钱包与用量 / 设置 / 帮助与支持 / 快捷分享 OG09 / 退出登录 --color-danger）
 */
export function MoreGroupedCards({
  locale,
  current,
  signOutAction,
  onNavigate,
  identity,
}: {
  locale: string
  current: string
  signOutAction?: () => void | Promise<void>
  onNavigate?: () => void
  identity?: { readonly name: string; readonly role: string; readonly workspace: string } | null
}) {
  const copy = (locale === 'en' ? en : zhCN).m06
  const [shareSheetOpen, setShareSheetOpen] = useState(false)

  // Set after mount: reading window during render makes the server and browser HTML differ.
  const [origin, setOrigin] = useState('https://admin.workspace.local')
  useEffect(() => {
    if (/^https?:\/\//i.test(window.location.origin)) setOrigin(window.location.origin)
  }, [])
  const normalizedPath = current.startsWith('/') ? current : `/${current}`
  const shareUrl = `${origin}${normalizedPath}`

  const businessItems: GroupLinkItem[] = useVisibleNav<GroupLinkItem>([
    { key: 'todo', label: copy.todo, href: '/', icon: 'home' },
    { key: 'approvals', label: copy.approvals, href: '/mobile/approvals', icon: 'quotes' },
    { key: 'customers', label: copy.customers, href: '/customers', icon: 'customers' },
    { key: 'quotes', label: copy.quotes, href: '/quotes', icon: 'quotes' },
    { key: 'products', label: copy.products, href: '/mobile/products', icon: 'products' },
    { key: 'facts', label: copy.facts, href: '/facts', icon: 'facts' },
    { key: 'assets', label: copy.assets, href: '/assets', icon: 'assets' },
    { key: 'content', label: copy.content, href: '/content', icon: 'site' },
    { key: 'analytics', label: copy.analytics, href: '/mobile/analytics', icon: 'analytics' },
    { key: 'editor', label: copy.editor, href: '/editor', icon: 'site' },
    { key: 'seo', label: copy.seo, href: '/seo', icon: 'site' },
    { key: 'onboarding', label: copy.onboarding, href: '/onboarding', icon: 'home' },
    { key: 'liveChat', label: copy.liveChat, href: '/live-chat', icon: 'liveChat' },
    { key: 'automation', label: copy.automation, href: '/automation', icon: 'automation' },
  ])

  const accountItems: GroupLinkItem[] = useVisibleNav<GroupLinkItem>([
    { key: 'wallet', label: copy.wallet, href: '/wallet', icon: 'wallet' },
    { key: 'settings', label: copy.settings, href: '/settings', icon: 'settings' },
    { key: 'help', label: copy.help, href: '/help', icon: 'more' },
  ])

  const rowClass =
    'ui-interactive flex min-h-11 min-h-[47px] items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-ink hover:bg-surface-hover aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand'

  return (
    <div className="space-y-3">
      <section
        data-m06-card="identity"
        className="flex items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-sm font-semibold text-brand"
        >
          {identity ? identity.name.slice(0, 1).toUpperCase() : locale === 'en' ? 'M' : '商'}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-ink">
            {identity
              ? `${identity.name} · ${copy.roles[identity.role as keyof typeof copy.roles] ?? identity.role}`
              : `${copy.identityName} · ${copy.identityRole}`}
          </p>
          <p className="mt-0.5 truncate text-xs text-ink-muted">{identity?.workspace || copy.identityOrg}</p>
        </div>
      </section>

      <section
        data-m06-card="business"
        aria-labelledby="m06-business-heading"
        className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
      >
        <h2 id="m06-business-heading" className="border-b border-line px-4 py-3 text-base font-medium text-ink">
          {copy.businessTitle}
        </h2>
        <ul className="divide-y divide-line">
          {businessItems.map((item) => (
            <li key={item.key}>
              <Link href={item.href} onClick={onNavigate} aria-current={isCurrentPath(current, item.href) ? 'page' : undefined} className={rowClass}>
                <span className="flex min-w-0 items-center gap-3">
                  <NavIcon name={item.icon} className="size-4 shrink-0 text-ink-muted" />
                  <span className="truncate">{item.label}</span>
                </span>
                <span aria-hidden="true" className="text-xs text-ink-subtle">
                  ›
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section
        data-m06-card="account"
        aria-labelledby="m06-account-heading"
        className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
      >
        <h2 id="m06-account-heading" className="border-b border-line px-4 py-3 text-base font-medium text-ink">
          {copy.accountTitle}
        </h2>
        <ul className="divide-y divide-line">
          {accountItems.map((item) => (
            <li key={item.key}>
              <Link href={item.href} onClick={onNavigate} aria-current={isCurrentPath(current, item.href) ? 'page' : undefined} className={rowClass}>
                <span className="flex min-w-0 items-center gap-3">
                  <NavIcon name={item.icon} className="size-4 shrink-0 text-ink-muted" />
                  <span className="truncate">{item.label}</span>
                </span>
                <span aria-hidden="true" className="text-xs text-ink-subtle">
                  ›
                </span>
              </Link>
            </li>
          ))}
          <li>
            <button
              type="button"
              data-mobile-share-trigger="true"
              onClick={() => setShareSheetOpen(true)}
              className="ui-interactive flex min-h-11 min-h-[47px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-ink hover:bg-surface-hover"
            >
              <span className="flex min-w-0 items-center gap-3">
                <NavIcon name="site" className="size-4 shrink-0 text-ink-muted" />
                <span className="truncate">{copy.quickShare}</span>
              </span>
              <span aria-hidden="true" className="text-xs text-ink-subtle">
                ›
              </span>
            </button>
          </li>
          <li>
            {signOutAction ? (
              <form action={signOutAction}>
                <KybDraftCleanup />
                <button
                  type="submit"
                  className="ui-interactive flex min-h-11 min-h-[47px] w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium text-danger hover:bg-danger-soft"
                >
                  <Icon name="logOut" size={16} className="shrink-0" />
                  <span>{copy.signOut}</span>
                </button>
              </form>
            ) : (
              <Link
                href="/login"
                onClick={onNavigate}
                className="ui-interactive flex min-h-11 min-h-[47px] items-center gap-3 px-4 py-3 text-sm font-medium text-danger hover:bg-danger-soft"
              >
                <Icon name="logOut" size={16} className="shrink-0" />
                <span>{copy.signOut}</span>
              </Link>
            )}
          </li>
        </ul>
      </section>

      <MobileShareActionSheet open={shareSheetOpen} onOpenChange={setShareSheetOpen} locale={locale} shareUrl={shareUrl} shareTitle={copy.quickShareTitle} />
    </div>
  )
}
