'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type WwwRoutePath = '/' | '/features' | '/pricing' | '/rates' | '/cases' | '/templates' | '/help' | '/status' | '/join' | '/action' | '/legal'

export interface WwwNavItem {
  href: WwwRoutePath
  label: string
}

/**
 * 390px 手机端无障碍导航抽屉（mwg: navigation-drawer / dialog / navbar / color）：
 * - 使用原生 `<dialog>` + `showModal()`，由浏览器原生提供页面 inert、焦点循环、Esc 关闭与焦点回退；
 * - 不加冗余 `role="dialog"` / `aria-modal`，不用 `display` 覆盖关闭态（仅 `open:flex` 作用域）；
 * - 触发按钮以 `aria-expanded` + `aria-controls="www-mobile-drawer"` 与抽屉状态同步；
 * - 背景采用 Tokens v2 `bg-sidebar`（`var(--color-sidebar)`）。
 */
export function WwwMobileDrawer({
  items,
  moreItems = [],
  moreLabel,
  activePath,
  brandName,
  homeLabel,
  loginHref,
  signInLabel,
  joinLabel,
  openMenuLabel,
  closeMenuLabel,
  drawerLabel,
}: {
  items: readonly WwwNavItem[]
  /** 次要入口（如公开价目表、系统状态），在抽屉内以「更多」分组呈现，不占桌面顶栏 */
  moreItems?: readonly WwwNavItem[]
  moreLabel?: string
  activePath?: WwwRoutePath
  brandName: string
  homeLabel: string
  loginHref: string
  signInLabel: string
  joinLabel: string
  openMenuLabel: string
  closeMenuLabel: string
  drawerLabel: string
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [isOpen, setIsOpen] = useState(false)

  const closeDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
  }, [])

  const openDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    setIsOpen(true)
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    // 与 lg:hidden 同步。仅用 CSS 隐藏不会解除原生模态，桌面链接仍会被阻断。
    const desktop = window.matchMedia('(min-width: 64rem)')
    const onBreakpointChange = (event: MediaQueryListEvent) => {
      if (!event.matches || !dialog.open) return
      dialog.close()
      setIsOpen(false)
    }
    // 原生 close 事件可能在再次打开之后才到达。
    const onClose = () => setIsOpen(dialog.open)
    const onBackdropClick = (event: MouseEvent) => {
      if (sheetRef.current && !sheetRef.current.contains(event.target as Node)) {
        dialog.close()
      }
    }

    desktop.addEventListener('change', onBreakpointChange)
    dialog.addEventListener('close', onClose)
    dialog.addEventListener('click', onBackdropClick)
    return () => {
      desktop.removeEventListener('change', onBreakpointChange)
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('click', onBackdropClick)
    }
  }, [])

  return (
    <div className="lg:hidden">
      <button
        type="button"
        onClick={openDrawer}
        aria-expanded={isOpen}
        aria-controls="www-mobile-drawer"
        aria-label={openMenuLabel}
        className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] border border-white/15 px-2.5 text-xs font-medium text-white hover:bg-white/10"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-4">
          <path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>

      <dialog
        id="www-mobile-drawer"
        ref={dialogRef}
        aria-label={drawerLabel}
        className="www-drawer m-0 ml-auto h-dvh max-h-none w-[min(20rem,85dvw)] max-w-none border-l border-white/10 bg-sidebar p-0 text-sidebar-ink shadow-[var(--shadow-floating)] open:flex open:flex-col"
      >
        <div ref={sheetRef} className="flex h-full flex-col overflow-y-auto p-5">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-4">
            <a
              href="/"
              onClick={closeDrawer}
              aria-current={activePath === '/' ? 'page' : undefined}
              className="ui-interactive flex min-h-11 min-w-0 items-center gap-2.5 text-sm font-medium text-white"
            >
              <span aria-hidden="true" className="size-7 shrink-0 rounded-[var(--radius-control)] bg-brand" />
              <span className="text-balance break-keep leading-tight">{brandName}</span>
            </a>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={closeDrawer}
              aria-label={closeMenuLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-white/15 text-white hover:bg-white/10"
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-4">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>

          <nav aria-label={drawerLabel} className="mt-4 flex-1">
            <ul className="space-y-1">
              <li>
                <a
                  href="/"
                  onClick={closeDrawer}
                  aria-current={activePath === '/' ? 'page' : undefined}
                  className="ui-interactive flex min-h-11 items-center rounded-[var(--radius-control)] border border-transparent px-3 text-sm text-sidebar-ink hover:bg-white/10 hover:text-white aria-[current=page]:border-brand aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
                >
                  {homeLabel}
                </a>
              </li>
              {items.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    onClick={closeDrawer}
                    aria-current={activePath === item.href ? 'page' : undefined}
                    className="ui-interactive flex min-h-11 items-center rounded-[var(--radius-control)] border border-transparent px-3 text-sm text-sidebar-ink hover:bg-white/10 hover:text-white aria-[current=page]:border-brand aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
            {moreItems.length > 0 ? (
              <>
                <p id="www-drawer-more" className="mt-5 px-3 text-xs font-medium uppercase tracking-wide text-sidebar-ink">
                  {moreLabel}
                </p>
                <ul aria-labelledby="www-drawer-more" className="mt-1 space-y-1">
                  {moreItems.map((item) => (
                    <li key={item.href}>
                      <a
                        href={item.href}
                        onClick={closeDrawer}
                        aria-current={activePath === item.href ? 'page' : undefined}
                        className="ui-interactive flex min-h-11 items-center rounded-[var(--radius-control)] border border-transparent px-3 text-sm text-sidebar-ink hover:bg-white/10 hover:text-white aria-[current=page]:border-brand aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
                      >
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </nav>

          <div className="mt-6 flex flex-col gap-2.5 border-t border-white/10 pt-4">
            <a
              href={loginHref}
              onClick={closeDrawer}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-white/15 px-4 text-sm font-medium text-white hover:bg-white/10"
            >
              {signInLabel}
            </a>
            <a
              href="/join"
              onClick={closeDrawer}
              aria-current={activePath === '/join' ? 'page' : undefined}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {joinLabel}
            </a>
          </div>
        </div>
      </dialog>
    </div>
  )
}
