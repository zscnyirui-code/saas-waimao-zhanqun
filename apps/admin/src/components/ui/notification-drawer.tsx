'use client'

import { useLocale } from 'next-intl'
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import enCollab from '@/components/inquiry-collaboration/en.json'
import zhCollab from '@/components/inquiry-collaboration/zh-CN.json'
import { ReaderTime } from '@/components/local-time'
import { SkeletonCard } from '@/components/ui/skeleton'
import enMessages from './notification-drawer-messages.en.json'
import zhMessages from './notification-drawer-messages.zh-CN.json'
import {
  buildBellAriaLabel,
  classifyMarkReadResponse,
  countUnreadNotifications,
  filterNotificationsByCategory,
  formatUnreadBadge,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationDrawerMessages,
  type NotificationViewItem,
  parseNotificationsPayload,
  reconcileMarkReadOutcome,
  toNotificationViewItems,
} from './notification-drawer-model'

export interface NotificationDrawerProps {
  locale?: string
  initialUnreadCount?: number | null
  onNavigate?: (href: string) => void
}

type DrawerLoadState = 'idle' | 'loading' | 'ready' | 'unauthenticated' | 'forbidden' | 'unavailable'

type WriteFeedback = { kind: 'confirmed'; message: string } | { kind: 'unconnected'; message: string } | { kind: 'error'; message: string } | null

const LIST_ENDPOINT = '/api/notifications'
const MARK_READ_ENDPOINT = '/api/notifications/read'

/**
 * 商户后台顶栏未读铃铛与右侧原生 <dialog> 通知中心抽屉（遵循 mwg: dialog / navigation-drawer / tabs / accessibility）：
 * - 挂载阶段零主动网络请求、零本地存储，未读取前绝不伪造未读数 0 或虚假红点；
 * - 打开抽屉时请求 /api/notifications，完整覆盖加载骨架（aria-busy）、空态引导、出错 role="alert" 重试三态；
 * - 分类 role="tablist" 支持左右方向键与 Home/End 焦点跟随切换；
 * - 单条/全部标记已读仅在服务端确认后扣减未读计数并回读同步，404/405 未接入或异常时诚实提示且不伪造已读；
 * - 点击来源链接直达真实业务路由并关闭抽屉，Esc / 遮罩关闭后焦点精准归还顶栏铃铛按钮。
 */
export function NotificationDrawer({ locale: explicitLocale, initialUnreadCount = null, onNavigate }: NotificationDrawerProps) {
  const contextLocale = useLocale()
  const locale = explicitLocale ?? contextLocale
  const messages: NotificationDrawerMessages = locale === 'en' ? enMessages : zhMessages
  const mentionTitle = (locale === 'en' ? enCollab : zhCollab).mentionNotification
  const copy: NotificationDrawerMessages = useMemo(
    () => ({ ...messages, events: { ...messages.events, 'inquiry.mentioned': mentionTitle } }),
    [messages, mentionTitle],
  )

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const tabRefs = useRef<Record<NotificationCategory, HTMLButtonElement | null>>({
    all: null,
    inquiries: null,
    site: null,
    system: null,
  })
  const pressedOutsideRef = useRef(false)
  const pendingControllerRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  const [isOpen, setIsOpen] = useState(false)
  const [unreadCount, setUnreadCount] = useState<number | null>(initialUnreadCount)
  const [loadState, setLoadState] = useState<DrawerLoadState>('idle')
  const [items, setItems] = useState<NotificationViewItem[]>([])
  const [activeCategory, setActiveCategory] = useState<NotificationCategory>('all')
  const [isMutatingRead, setIsMutatingRead] = useState(false)
  const [writeFeedback, setWriteFeedback] = useState<WriteFeedback>(null)

  useEffect(() => {
    setUnreadCount(initialUnreadCount)
  }, [initialUnreadCount])

  const filteredItems = useMemo(() => filterNotificationsByCategory(items, activeCategory), [items, activeCategory])
  const unreadInSnapshot = useMemo(() => countUnreadNotifications(items), [items])
  const badgeText = formatUnreadBadge(unreadCount)
  const bellAriaLabel = buildBellAriaLabel(unreadCount, copy)

  const abortPendingFetch = useCallback(() => {
    if (pendingControllerRef.current) {
      pendingControllerRef.current.abort()
      pendingControllerRef.current = null
    }
  }, [])

  const fetchNotificationsSnapshot = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent)
      abortPendingFetch()
      const controller = new AbortController()
      pendingControllerRef.current = controller
      const seq = ++requestSeqRef.current

      if (!silent) {
        setLoadState('loading')
        setWriteFeedback(null)
      }

      try {
        const res = await fetch(LIST_ENDPOINT, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        })
        if (controller.signal.aborted || seq !== requestSeqRef.current) return

        if (res.status === 401) {
          setItems([])
          setUnreadCount(null)
          setLoadState('unauthenticated')
          return
        }
        if (res.status === 403) {
          setItems([])
          setUnreadCount(null)
          setLoadState('forbidden')
          return
        }
        if (res.status !== 200) {
          if (!silent) setLoadState('unavailable')
          return
        }

        const payload = await res.json().catch(() => null)
        if (controller.signal.aborted || seq !== requestSeqRef.current) return

        const parsed = parseNotificationsPayload(payload)
        if (!parsed) {
          if (!silent) setLoadState('unavailable')
          return
        }

        const viewItems = toNotificationViewItems(parsed.items, copy, locale)
        const computedUnread = countUnreadNotifications(viewItems)
        const syncedUnread = parsed.serverUnreadCount !== null ? Math.max(computedUnread, parsed.serverUnreadCount) : computedUnread

        setItems(viewItems)
        setUnreadCount(syncedUnread)
        setLoadState('ready')
      } catch {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return
        if (!silent) setLoadState('unavailable')
      } finally {
        if (pendingControllerRef.current === controller) {
          pendingControllerRef.current = null
        }
      }
    },
    [abortPendingFetch, copy, locale],
  )

  const openDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    setActiveCategory('all')
    setWriteFeedback(null)
    dialog.showModal()
    setIsOpen(true)
    closeButtonRef.current?.focus()
    void fetchNotificationsSnapshot()
  }, [fetchNotificationsSnapshot])

  const closeDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const onClose = () => {
      abortPendingFetch()
      requestSeqRef.current += 1
      setIsOpen(false)
      setIsMutatingRead(false)
      setWriteFeedback(null)
      if (triggerRef.current && document.activeElement !== triggerRef.current) {
        triggerRef.current.focus()
      }
    }

    const onCancel = (event: Event) => {
      if (!event.defaultPrevented && dialog.open) {
        event.preventDefault()
        dialog.close()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', onClose)
    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      abortPendingFetch()
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [abortPendingFetch])

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
      closeDrawer()
    }
  }

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const total = NOTIFICATION_CATEGORIES.length
    let nextIndex = -1
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % total
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + total) % total
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = total - 1
    }

    if (nextIndex >= 0) {
      event.preventDefault()
      const nextCategory = NOTIFICATION_CATEGORIES[nextIndex] ?? 'all'
      setActiveCategory(nextCategory)
      tabRefs.current[nextCategory]?.focus()
    }
  }

  const handleMarkRead = async (targetIds: readonly string[], mode: 'single' | 'all') => {
    if (targetIds.length === 0 || isMutatingRead) return
    setIsMutatingRead(true)
    setWriteFeedback(null)

    try {
      const res = await fetch(MARK_READ_ENDPOINT, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'all' ? { all: true, ids: targetIds } : { ids: targetIds }),
      })

      const body = await res.json().catch(() => null)
      const outcome = classifyMarkReadResponse(res.status, targetIds, body, new Date().toISOString())

      if (outcome.status === 'confirmed') {
        const reconciled = reconcileMarkReadOutcome(items, outcome, unreadCount)
        setItems(reconciled.items)
        setUnreadCount(reconciled.unreadCount)
        setWriteFeedback({
          kind: 'confirmed',
          message: mode === 'all' ? copy.markAllConfirmed : copy.markOneConfirmed,
        })
        await fetchNotificationsSnapshot({ silent: true })
        return
      }

      if (outcome.status === 'unconnected') {
        setWriteFeedback({ kind: 'unconnected', message: copy.markReadUnconnected })
        return
      }

      if (outcome.status === 'unauthenticated') {
        setItems([])
        setUnreadCount(null)
        setLoadState('unauthenticated')
        return
      }

      if (outcome.status === 'forbidden') {
        setWriteFeedback({ kind: 'error', message: copy.errorForbidden })
        return
      }

      setWriteFeedback({ kind: 'error', message: copy.markReadFailed })
    } catch {
      setWriteFeedback({ kind: 'error', message: copy.markReadFailed })
    } finally {
      setIsMutatingRead(false)
    }
  }

  const handleSourceNavigate = (event: ReactMouseEvent<HTMLAnchorElement>, href: string) => {
    closeDrawer()
    if (onNavigate) {
      event.preventDefault()
      onNavigate(href)
    }
  }

  const activeTabId = `adm-notification-tab-${activeCategory}`

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openDrawer}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="adm-notification-drawer"
        aria-label={bellAriaLabel}
        className="ui-interactive relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
      >
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 24 24"
          width={16}
          height={16}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {badgeText !== null ? (
          <span
            data-slot="notification-unread-badge"
            aria-hidden="true"
            className="inline-flex min-h-5 min-w-5 items-center justify-center rounded-[var(--radius-pill)] bg-danger px-1.5 font-mono text-[11px] leading-none font-semibold text-on-brand tabular-nums"
          >
            {badgeText}
          </span>
        ) : null}
      </button>

      <dialog
        id="adm-notification-drawer"
        ref={dialogRef}
        aria-labelledby="adm-notification-drawer-title"
        onKeyDown={handleDialogKeyDown}
        className="my-0 mr-0 ml-auto h-dvh max-h-none w-[min(26rem,100vw)] max-w-none border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] open:flex open:flex-col motion-safe:open:animate-[adm-slide-in-right_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
      >
        <div ref={panelRef} className="flex h-full flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
            <div className="min-w-0">
              <h2 id="adm-notification-drawer-title" className="type-h2 text-ink">
                {copy.drawerTitle}
              </h2>
              <p className="mt-0.5 text-xs leading-5 text-ink-muted">{copy.drawerSubtitle}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {loadState === 'ready' && unreadInSnapshot > 0 ? (
                <button
                  type="button"
                  data-action="mark-all-read"
                  disabled={isMutatingRead}
                  onClick={() =>
                    void handleMarkRead(
                      items.filter((entry) => !entry.read).map((entry) => entry.id),
                      'all',
                    )
                  }
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-50"
                >
                  {copy.markAllRead}
                </button>
              ) : null}
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeDrawer}
                aria-label={copy.closeLabel}
                className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={copy.tabListLabel}
            className="flex w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-line bg-canvas px-4"
          >
            {NOTIFICATION_CATEGORIES.map((category, index) => {
              const selected = activeCategory === category
              return (
                <button
                  key={category}
                  ref={(node) => {
                    tabRefs.current[category] = node
                  }}
                  id={`adm-notification-tab-${category}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveCategory(category)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={`ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center border-b-2 px-3 py-2 text-xs font-medium whitespace-nowrap ${
                    selected ? 'border-brand text-brand-strong' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {copy.tabs[category]}
                </button>
              )
            })}
          </div>

          <div
            id="adm-notification-tabpanel"
            role="tabpanel"
            aria-labelledby={activeTabId}
            aria-busy={loadState === 'loading'}
            className="flex-1 overflow-y-auto px-4 py-4"
          >
            {writeFeedback ? (
              <p
                role={writeFeedback.kind === 'error' ? 'alert' : 'status'}
                data-slot="notification-feedback"
                className={`mb-3 rounded-[var(--radius-control)] border border-line px-3 py-2.5 text-xs ${
                  writeFeedback.kind === 'confirmed'
                    ? 'bg-ok-soft text-ok'
                    : writeFeedback.kind === 'unconnected'
                      ? 'bg-warn-soft text-warn'
                      : 'bg-danger-soft text-danger'
                }`}
              >
                {writeFeedback.message}
              </p>
            ) : null}

            {loadState === 'loading' ? (
              <div data-slot="notification-loading" className="space-y-3">
                <SkeletonCard lines={3} label={copy.loading} />
                <SkeletonCard lines={2} label={copy.loading} />
              </div>
            ) : null}

            {loadState === 'unauthenticated' ? (
              <div role="alert" className="rounded-[var(--radius-card)] border border-line bg-danger-soft p-4 text-sm text-ink">
                <p>{copy.errorUnauthenticated}</p>
                <a
                  href="/login"
                  onClick={closeDrawer}
                  className="ui-interactive mt-3 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.signInAction}
                </a>
              </div>
            ) : null}

            {loadState === 'forbidden' ? (
              <div role="alert" className="rounded-[var(--radius-card)] border border-line bg-danger-soft p-4 text-sm text-ink">
                <p>{copy.errorForbidden}</p>
              </div>
            ) : null}

            {loadState === 'unavailable' ? (
              <div role="alert" className="rounded-[var(--radius-card)] border border-line bg-danger-soft p-4 text-sm text-ink">
                <p>{copy.errorUnavailable}</p>
                <button
                  type="button"
                  data-action="retry-notifications"
                  onClick={() => void fetchNotificationsSnapshot()}
                  className="ui-interactive mt-3 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.retryAction}
                </button>
              </div>
            ) : null}

            {loadState === 'ready' && filteredItems.length === 0 ? (
              <div
                role="status"
                data-slot="notification-empty"
                className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-canvas px-4 py-8 text-center"
              >
                <p className="text-sm font-medium text-ink">{items.length === 0 ? copy.emptyAllTitle : copy.emptyCategoryTitle}</p>
                <p className="mt-1.5 text-xs leading-5 text-ink-muted">{items.length === 0 ? copy.emptyAllHint : copy.emptyCategoryHint}</p>
                {items.length === 0 ? (
                  <a
                    href="/settings"
                    onClick={(event) => handleSourceNavigate(event, '/settings')}
                    className="ui-interactive mt-4 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                  >
                    {copy.openSettingsAction}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('all')}
                    className="ui-interactive mt-4 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                  >
                    {copy.showAllCategoryAction}
                  </button>
                )}
              </div>
            ) : null}

            {loadState === 'ready' && filteredItems.length > 0 ? (
              <ul aria-label={copy.listAriaLabel} className="space-y-2.5">
                {filteredItems.map((item) => (
                  <li
                    key={item.id}
                    data-unread={item.read ? 'false' : 'true'}
                    className={`rounded-[var(--radius-card)] border p-3.5 [overflow-wrap:anywhere] ${
                      item.read ? 'border-line bg-surface' : 'border-line-strong bg-brand-soft/35'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {!item.read ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand" /> : null}
                        <span className="text-sm font-medium text-ink">{item.title}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded-[var(--radius-pill)] px-2 py-0.5 text-[11px] font-medium ${
                          item.read ? 'bg-surface-muted text-ink-muted' : 'bg-brand-soft text-brand-strong'
                        }`}
                      >
                        {item.read ? copy.readBadge : copy.unreadBadge}
                      </span>
                    </div>

                    {item.body ? <p className="mt-1.5 whitespace-pre-line text-sm text-ink-muted">{item.body}</p> : null}

                    <div className="mt-1.5">
                      <time dateTime={item.createdAt} className="font-mono text-xs text-ink-muted tabular-nums">
                        <ReaderTime value={item.formattedTime} />
                      </time>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <a
                        href={item.targetHref}
                        data-action="open-source"
                        onClick={(event) => handleSourceNavigate(event, item.targetHref)}
                        className="ui-interactive inline-flex min-h-11 items-center gap-1 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                      >
                        <span>{item.destinationLabel}</span>
                        <Icon name="chevronRight" size={14} />
                      </a>

                      {!item.read ? (
                        <button
                          type="button"
                          data-action="mark-one-read"
                          disabled={isMutatingRead}
                          aria-label={copy.markOneReadAria.replace('{title}', item.title)}
                          onClick={() => void handleMarkRead([item.id], 'single')}
                          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand-strong hover:bg-brand-soft disabled:pointer-events-none disabled:opacity-50"
                        >
                          {copy.markOneRead}
                        </button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </dialog>
    </>
  )
}
