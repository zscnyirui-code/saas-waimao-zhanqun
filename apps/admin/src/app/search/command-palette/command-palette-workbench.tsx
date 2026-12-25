'use client'

import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { useVisibleNav } from '@/components/wallet-access'
import { cn } from '@/lib/utils'
import {
  buildMerchantSearchUrl,
  COMMAND_GROUPS,
  type CommandCatalogItem,
  type CommandGroupId,
  type CommandPaletteLocale,
  canExecuteWriteCommands,
  filterCommandCatalog,
  filterCommandsByRole,
  getLocalCommandCatalog,
  groupCommandItems,
  MAX_RECENT_VISITS,
  MERCHANT_ROLES,
  type MerchantMemberRole,
  type RemoteSearchStatus,
  recordRecentVisit,
  resolveRemoteSearchHttp,
  type SearchWorkspaceSummary,
  sanitizeInternalHref,
} from './command-palette-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface CommandPaletteWorkbenchProps {
  readonly locale: CommandPaletteLocale
  readonly workspaceSummary: SearchWorkspaceSummary
  readonly initialRole?: MerchantMemberRole
  readonly initialRecentItems?: readonly CommandCatalogItem[]
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onNavigate?: (href: string) => void
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable="true"]') !== null
}

export function CommandPaletteWorkbench({
  locale,
  workspaceSummary,
  initialRole,
  initialRecentItems = [],
  viewportMode = 'auto',
  onNavigate,
}: CommandPaletteWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const uid = useId()
  const dialogId = `adm-workbench-cmdk-${uid}`
  const dialogTitleId = `${dialogId}-title`
  const dialogDescId = `${dialogId}-desc`
  const searchInputId = `${dialogId}-input`
  const listboxId = `${dialogId}-listbox`

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  const [role, setRole] = useState<MerchantMemberRole>(initialRole ?? workspaceSummary.role)
  const [selectedGroup, setSelectedGroup] = useState<CommandGroupId | 'all'>('all')
  const [recentItems, setRecentItems] = useState<readonly CommandCatalogItem[]>(() => initialRecentItems.slice(0, MAX_RECENT_VISITS))
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [remoteStatus, setRemoteStatus] = useState<RemoteSearchStatus>('idle')
  const [remoteItems, setRemoteItems] = useState<readonly CommandCatalogItem[]>([])
  const [blockedNotice, setBlockedNotice] = useState(false)

  const localCatalog = useMemo(() => getLocalCommandCatalog(locale), [locale])
  const walletCatalog = useVisibleNav(localCatalog)
  const roleScopedCatalog = useMemo(() => filterCommandsByRole(walletCatalog, role), [walletCatalog, role])
  const directoryGroups = useMemo(() => {
    const filtered = filterCommandCatalog(roleScopedCatalog, '', selectedGroup)
    return groupCommandItems(filtered)
  }, [roleScopedCatalog, selectedGroup])

  const visibleRecentItems = useMemo(() => filterCommandsByRole(recentItems, role), [recentItems, role])

  const trimmedQuery = query.trim()
  const dialogItems = useMemo(() => {
    if (!trimmedQuery) {
      return roleScopedCatalog
    }
    if (remoteStatus === 'loading' || remoteStatus === 'error') {
      return []
    }
    if (remoteStatus === 'ready') {
      return [...filterCommandCatalog(roleScopedCatalog, trimmedQuery), ...filterCommandsByRole(remoteItems, role)]
    }
    if (remoteStatus === 'fallback_local') {
      return filterCommandsByRole(remoteItems, role)
    }
    return filterCommandCatalog(roleScopedCatalog, trimmedQuery)
  }, [remoteItems, remoteStatus, role, roleScopedCatalog, trimmedQuery])

  const dialogGroups = useMemo(() => groupCommandItems(dialogItems), [dialogItems])
  const flatOptions = useMemo(() => dialogGroups.flatMap((g) => g.items), [dialogGroups])

  const clampedIndex = flatOptions.length === 0 ? -1 : Math.min(activeIndex, flatOptions.length - 1)
  const activeOptionDomId = clampedIndex >= 0 && flatOptions[clampedIndex] ? `${dialogId}-opt-${flatOptions[clampedIndex].id}` : undefined

  const optionIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    flatOptions.forEach((item, idx) => {
      map.set(item.id, idx)
    })
    return map
  }, [flatOptions])

  const restoreTriggerFocus = useCallback(() => {
    const candidate = previousFocusRef.current?.isConnected && previousFocusRef.current !== document.body ? previousFocusRef.current : triggerRef.current
    if (candidate && document.activeElement !== candidate) {
      candidate.focus()
    }
  }, [])

  const resetSearchState = useCallback(() => {
    abortRef.current?.abort()
    requestSeqRef.current += 1
    setQuery('')
    setActiveIndex(0)
    setRemoteStatus('idle')
    setRemoteItems([])
    setBlockedNotice(false)
  }, [])

  const openPalette = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : triggerRef.current
    resetSearchState()
    if (typeof dialog.showModal === 'function') {
      dialog.showModal()
    }
    setIsOpen(true)
    inputRef.current?.focus()
  }, [resetSearchState])

  const closePalette = useCallback(() => {
    abortRef.current?.abort()
    requestSeqRef.current += 1
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    }
    setIsOpen(false)
    restoreTriggerFocus()
  }, [restoreTriggerFocus])

  const runRemoteSearch = useCallback(
    async (rawSearchQuery: string, activeRole: MerchantMemberRole) => {
      const normalizedQuery = rawSearchQuery.trim()
      abortRef.current?.abort()
      if (!normalizedQuery) {
        requestSeqRef.current += 1
        setRemoteStatus('idle')
        setRemoteItems([])
        setActiveIndex(0)
        return
      }

      const seq = ++requestSeqRef.current
      const controller = new AbortController()
      abortRef.current = controller
      setRemoteStatus('loading')
      setBlockedNotice(false)

      try {
        const response = await fetch(buildMerchantSearchUrl(normalizedQuery), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        })
        if (seq !== requestSeqRef.current) return

        let payload: unknown = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        if (seq !== requestSeqRef.current) return

        const resolved = resolveRemoteSearchHttp(response.status, payload, {
          locale,
          query: normalizedQuery,
          role: activeRole,
        })
        setRemoteStatus(resolved.status)
        setRemoteItems(resolved.items)
        setActiveIndex(0)
      } catch {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return
        setRemoteStatus('error')
        setRemoteItems([])
        setActiveIndex(0)
      }
    },
    [locale],
  )

  const executeCommandNavigation = useCallback(
    (item: CommandCatalogItem) => {
      const safeHref = sanitizeInternalHref(item.href)
      if (!safeHref) {
        setBlockedNotice(true)
        return
      }
      setBlockedNotice(false)
      setRecentItems((prev) => recordRecentVisit(prev, { ...item, href: safeHref }, MAX_RECENT_VISITS))

      const dialog = dialogRef.current
      if (dialog?.open) {
        dialog.close()
      }
      setIsOpen(false)

      if (onNavigate) {
        onNavigate(safeHref)
      } else {
        window.location.assign(safeHref)
      }
    },
    [onNavigate],
  )

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', 'any')

    const handleClose = () => {
      dialog.returnValue = ''
      setIsOpen(false)
      restoreTriggerFocus()
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        closePalette()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [closePalette, restoreTriggerFocus])

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.shiftKey) return
      const isCmdOrCtrl = (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey)
      if (!isCmdOrCtrl || event.key.toLowerCase() !== 'k') return

      const dialog = dialogRef.current
      if (!dialog) return
      if (!dialog.open && isEditableTarget(event.target)) return

      event.preventDefault()
      event.stopImmediatePropagation()
      if (dialog.open) {
        closePalette()
      } else {
        openPalette()
      }
    }

    window.addEventListener('keydown', onGlobalKeyDown, true)
    return () => window.removeEventListener('keydown', onGlobalKeyDown, true)
  }, [closePalette, openPalette])

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      closePalette()
    }
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePalette()
      return
    }

    const count = flatOptions.length
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (count > 0) {
        setActiveIndex((prev) => (Math.max(prev, 0) + 1) % count)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (count > 0) {
        setActiveIndex((prev) => (Math.max(prev, 0) - 1 + count) % count)
      }
      return
    }
    if (event.key === 'Home' && count > 0) {
      event.preventDefault()
      setActiveIndex(0)
      return
    }
    if (event.key === 'End' && count > 0) {
      event.preventDefault()
      setActiveIndex(count - 1)
      return
    }
    if (event.key === 'Enter' && clampedIndex >= 0) {
      const selected = flatOptions[clampedIndex]
      if (selected) {
        event.preventDefault()
        executeCommandNavigation(selected)
      }
    }
  }

  const handleClearRecent = () => {
    setRecentItems([])
  }

  const handleResetQuery = () => {
    resetSearchState()
    inputRef.current?.focus()
  }

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'
  const writeAllowed = canExecuteWriteCommands(role)

  return (
    <div data-testid="command-palette-workbench" data-viewport-mode={viewportMode} data-active-role={role} className="w-full min-w-0 space-y-6">
      {/* 顶部全局搜索呼出卡与工作区角色裁剪控制台 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 font-mono">
                {copy.workspace.scopeLabel}: {workspaceSummary.workspaceShortRef}
              </span>
              <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 font-mono">
                {copy.workspace.memberLabel}: {workspaceSummary.memberShortRef}
              </span>
            </div>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.trigger.helperText}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              ref={triggerRef}
              type="button"
              data-testid="command-palette-trigger"
              onClick={openPalette}
              aria-haspopup="dialog"
              aria-expanded={isOpen}
              aria-controls={dialogId}
              aria-label={copy.trigger.buttonAriaLabel}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center gap-2.5 rounded-[var(--radius-control)] border border-brand bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" strokeLinecap="round" />
              </svg>
              <span>{copy.trigger.buttonLabel}</span>
              <kbd className="rounded border border-on-brand/30 bg-brand-strong px-2 py-0.5 font-mono text-xs text-on-brand">{copy.trigger.shortcutHint}</kbd>
            </button>
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="type-body-strong text-ink">{copy.workspace.roleLabel}</p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.workspace.roleDescription}</p>
            </div>
            <fieldset className="m-0 flex flex-wrap items-center gap-2 border-0 p-0">
              <legend className="sr-only">{copy.workspace.roleLabel}</legend>
              {MERCHANT_ROLES.map((roleOption) => {
                const selected = role === roleOption
                return (
                  <button
                    key={roleOption}
                    type="button"
                    data-role-option={roleOption}
                    aria-pressed={selected}
                    onClick={() => {
                      setRole(roleOption)
                      setActiveIndex(0)
                    }}
                    className={cn(
                      'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium',
                      selected ? 'border-brand bg-brand-soft text-brand-strong' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                    )}
                  >
                    {copy.roles[roleOption]}
                  </button>
                )
              })}
            </fieldset>
          </div>

          {!writeAllowed ? (
            <p
              role="status"
              data-testid="viewer-readonly-notice"
              className="mt-3 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]"
            >
              {copy.workspace.viewerReadonlyNotice}
            </p>
          ) : null}
        </div>
      </section>

      {/* 最近访问记录区（最多保留 5 条，支持一键清空） */}
      <section data-testid="workbench-recent-section" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="type-h2 text-ink">{copy.recent.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.recent.sectionHint}</p>
          </div>
          {visibleRecentItems.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-command-action="clear-recent"
              onClick={handleClearRecent}
              className="ui-press-outline min-h-11"
            >
              {copy.recent.clearButton}
            </Button>
          ) : null}
        </div>

        {visibleRecentItems.length === 0 ? (
          <p className="mt-4 rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-4 text-sm text-ink-muted">
            {copy.recent.emptyHint}
          </p>
        ) : (
          <ul className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleRecentItems.map((item) => (
              <li key={item.id} className="min-w-0">
                <button
                  type="button"
                  data-recent-item={item.id}
                  onClick={() => executeCommandNavigation(item)}
                  className="ui-interactive flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-left hover:border-line-strong hover:bg-surface-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{item.title}</span>
                    <span className="block truncate font-mono text-xs text-ink-muted">{item.displayPath}</span>
                  </span>
                  <Icon name="arrowRight" size={15} className="shrink-0 text-ink-muted" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 五大业务分组跨模块直达专页目录 */}
      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h2 className="type-h2 text-ink">{copy.directory.sectionTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.directory.sectionSubtitle}</p>
          </div>
          <fieldset className="m-0 flex flex-wrap items-center gap-2 border-0 p-0">
            <legend className="sr-only">{copy.directory.filterLabel}</legend>
            <button
              type="button"
              data-group-filter="all"
              aria-pressed={selectedGroup === 'all'}
              onClick={() => setSelectedGroup('all')}
              className={cn(
                'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium',
                selectedGroup === 'all'
                  ? 'border-brand bg-brand-soft text-brand-strong'
                  : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
              )}
            >
              {copy.groups.all}
            </button>
            {COMMAND_GROUPS.map((groupKey) => {
              const active = selectedGroup === groupKey
              return (
                <button
                  key={groupKey}
                  type="button"
                  data-group-filter={groupKey}
                  aria-pressed={active}
                  onClick={() => setSelectedGroup(groupKey)}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium',
                    active ? 'border-brand bg-brand-soft text-brand-strong' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  {copy.groups[groupKey]}
                </button>
              )
            })}
          </fieldset>
        </div>

        <div className={cn('grid gap-4', isForcedMobile ? 'grid-cols-1' : isForcedDesktop ? 'grid-cols-2' : 'grid-cols-1 md:grid-cols-2')}>
          {directoryGroups.map(({ group, items }) => (
            <section
              key={group}
              data-directory-group={group}
              className="flex min-w-0 flex-col rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-1 border-b border-line pb-3">
                <h3 className="type-h3 text-ink">{copy.groups[group]}</h3>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.groupDescriptions[group]}</p>
              </div>
              <ul className="mt-3 space-y-2">
                {items.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      data-directory-item={item.id}
                      onClick={() => executeCommandNavigation(item)}
                      className="ui-interactive flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-[var(--radius-control)] border border-transparent px-3 py-2.5 text-left hover:border-line hover:bg-surface-hover"
                    >
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{item.title}</span>
                          <span
                            className={cn(
                              'rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium',
                              item.requiresWrite ? 'bg-warn-soft text-warn' : 'bg-surface-muted text-ink-muted',
                            )}
                          >
                            {item.requiresWrite ? copy.directory.writeBadge : copy.directory.readBadge}
                          </span>
                        </span>
                        <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">{item.subtitle}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs text-ink-muted">
                        <span className="hidden sm:inline">{item.displayPath}</span>
                        <Icon name="chevronRight" size={15} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>

      {/* 原生 <dialog> 全局快捷命令面板（showModal() + aria-labelledby，零冗余 role / aria-modal） */}
      <dialog
        id={dialogId}
        ref={dialogRef}
        data-testid="workbench-command-dialog"
        aria-labelledby={dialogTitleId}
        aria-describedby={dialogDescId}
        onKeyDown={handleDialogKeyDown}
        className={cn(
          'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
          isForcedMobile
            ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
            : isForcedDesktop
              ? 'm-auto w-[min(42rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
              : 'm-auto w-[min(42rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
        )}
      >
        <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
            <div className="min-w-0 space-y-0.5">
              <h2 id={dialogTitleId} className="type-h3 text-ink [overflow-wrap:anywhere]">
                {copy.dialog.title}
              </h2>
              <p id={dialogDescId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.dialog.subtitle}
              </p>
            </div>
            <button
              type="button"
              data-command-action="close-dialog"
              onClick={closePalette}
              aria-label={copy.dialog.closeAriaLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <div className="border-b border-line px-4 py-3 sm:px-5">
            <label htmlFor={searchInputId} className="sr-only">
              {copy.dialog.inputLabel}
            </label>
            <input
              ref={inputRef}
              id={searchInputId}
              data-testid="command-search-input"
              type="text"
              role="combobox"
              aria-expanded={isOpen}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionDomId}
              aria-autocomplete="list"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              value={query}
              onChange={(event) => {
                const nextValue = event.target.value
                setQuery(nextValue)
                setActiveIndex(0)
                void runRemoteSearch(nextValue, role)
              }}
              onKeyDown={handleInputKeyDown}
              placeholder={copy.dialog.inputPlaceholder}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3.5 py-2 text-base text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-5">
            {blockedNotice ? (
              <p
                role="status"
                data-testid="blocked-href-notice"
                className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs text-warn"
              >
                {copy.dialog.blockedHrefNotice}
              </p>
            ) : null}

            {trimmedQuery && remoteStatus === 'fallback_local' ? (
              <div
                role="status"
                data-testid="search-local-fallback-notice"
                className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]"
              >
                {copy.dialog.localFallbackNotice}
              </div>
            ) : null}

            {!trimmedQuery && visibleRecentItems.length > 0 ? (
              <div data-testid="dialog-recent-section" className="space-y-2 border-b border-line pb-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="type-caption font-medium text-ink-muted">{copy.dialog.recentHeading}</span>
                  <button
                    type="button"
                    data-command-action="clear-recent"
                    onClick={handleClearRecent}
                    className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                  >
                    {copy.recent.clearButton}
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {visibleRecentItems.map((recent) => (
                    <button
                      key={`dialog-recent-${recent.id}`}
                      type="button"
                      data-recent-item={recent.id}
                      onClick={() => executeCommandNavigation(recent)}
                      className="ui-interactive flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-left text-xs hover:bg-surface-hover"
                    >
                      <span className="truncate font-medium text-ink">{recent.title}</span>
                      <span className="shrink-0 font-mono text-ink-muted">{recent.displayPath}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {trimmedQuery && remoteStatus === 'loading' ? (
              <p role="status" className="px-3 py-8 text-center text-sm text-ink-muted">
                {copy.dialog.loadingStatus}
              </p>
            ) : trimmedQuery && remoteStatus === 'error' ? (
              <div role="alert" data-testid="search-error-alert" className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4">
                <div className="flex items-start gap-2.5">
                  <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0 text-danger" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="type-body-strong text-danger">{copy.dialog.errorTitle}</p>
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.errorDescription}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    data-command-action="retry-search"
                    onClick={() => void runRemoteSearch(query, role)}
                    className="ui-press-primary min-h-11"
                  >
                    {copy.dialog.retryButton}
                  </Button>
                </div>
              </div>
            ) : flatOptions.length === 0 ? (
              <div
                role="status"
                data-testid="search-empty-state"
                className="space-y-3 rounded-[var(--radius-card)] border border-dashed border-line bg-canvas px-4 py-8 text-center"
              >
                <p className="type-body-strong text-ink">{copy.dialog.emptyTitle}</p>
                <p className="type-caption mx-auto max-w-md text-ink-muted [overflow-wrap:anywhere]">{copy.dialog.emptyDescription}</p>
                <div className="flex justify-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-command-action="reset-query"
                    onClick={handleResetQuery}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.dialog.resetQueryButton}
                  </Button>
                </div>
              </div>
            ) : (
              <div id={listboxId} role="listbox" aria-label={copy.dialog.resultsAriaLabel} className="space-y-4">
                {!trimmedQuery ? <p className="type-caption font-medium text-ink-muted">{copy.dialog.recommendedHeading}</p> : null}

                {dialogGroups.map(({ group, items }) => (
                  <div key={group} data-dialog-group={group} className="space-y-1.5">
                    <p className="px-2 text-xs font-semibold text-ink-muted">{copy.groups[group]}</p>
                    <div className="space-y-1">
                      {items.map((item) => {
                        const flatIdx = optionIndexMap.get(item.id) ?? -1
                        const selected = flatIdx === clampedIndex
                        const optionDomId = `${dialogId}-opt-${item.id}`

                        return (
                          <button
                            key={item.id}
                            id={optionDomId}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            data-command-option={item.id}
                            data-command-href={item.href}
                            data-command-group={item.group}
                            onMouseEnter={() => {
                              if (flatIdx >= 0) setActiveIndex(flatIdx)
                            }}
                            onClick={() => executeCommandNavigation(item)}
                            className={cn(
                              'ui-interactive flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-[var(--radius-control)] px-3 py-2 text-left text-sm',
                              selected ? 'bg-brand-soft text-brand-strong' : 'text-ink hover:bg-surface-hover',
                            )}
                          >
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="font-medium [overflow-wrap:anywhere]">{item.title}</span>
                                <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">
                                  {item.source === 'remote' ? copy.dialog.remoteBadge : copy.dialog.localBadge}
                                </span>
                                {item.maskedRef ? (
                                  <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">
                                    {item.maskedRef}
                                  </span>
                                ) : null}
                              </span>
                              <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">{item.subtitle}</span>
                            </span>
                            <span className="shrink-0 font-mono text-xs text-ink-muted">{item.displayPath}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-4 py-2.5 text-xs text-ink-muted sm:px-5">
            <span>{copy.dialog.hintNavigate}</span>
            <span>{copy.dialog.hintConfirm}</span>
            <span>{copy.dialog.hintClose}</span>
          </div>
        </div>
      </dialog>
    </div>
  )
}
