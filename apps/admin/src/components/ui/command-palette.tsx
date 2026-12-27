'use client'

import { MESSAGES } from '@platform/i18n'
import { Command } from 'cmdk'
import { useLocale } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { isCurrentPath, type NavItem } from '@/components/nav'
import { useVisibleNav } from '@/components/nav-access'
import { PaletteInput } from '@/components/ui/palette-input'
import { type RecentScope, readRecentVisits, writeRecentVisits } from '@/lib/recent-visits'
import enCopy from './overlays-messages.en.json'
import zhCopy from './overlays-messages.zh-CN.json'

export interface CommandRouteEntry {
  key: string
  href: string
  label: string
  groupLabel?: string
  keywords: readonly string[]
}

/**
 * 将后台主导航（含二级子路由）扁平化为可搜索的真实路由列表。
 * 严格来源于传入的 `items`（DESKTOP_NAV），不编造任何不存在的路径，并附带中英双语关键词以便跨语检索。
 */
export function flattenNavCommands(items: readonly NavItem[], locale: string): CommandRouteEntry[] {
  const isEn = locale === 'en'
  const zhNav = MESSAGES['zh-CN'].nav
  const enNav = MESSAGES.en.nav
  const activeNav = isEn ? enNav : zhNav

  const entries: CommandRouteEntry[] = []
  for (const item of items) {
    const label = activeNav[item.key]
    entries.push({
      key: item.key,
      href: item.href,
      label,
      keywords: [zhNav[item.key], enNav[item.key], item.href, item.key],
    })
    if (item.children) {
      for (const child of item.children) {
        entries.push({
          key: child.key,
          href: child.href,
          label: activeNav[child.key],
          groupLabel: label,
          keywords: [zhNav[child.key], enNav[child.key], zhNav[item.key], enNav[item.key], child.href, child.key],
        })
      }
    }
  }
  return entries
}

/** Not in the sidebar, but every member of more than one workspace needs a way in. */
function switchWorkspaceCommand(locale: string): CommandRouteEntry {
  return {
    key: 'switchWorkspace',
    href: '/settings/switch-org',
    label: (locale === 'en' ? enCopy : zhCopy).cmdSwitchWorkspace,
    keywords: [zhCopy.cmdSwitchWorkspace, enCopy.cmdSwitchWorkspace],
  }
}

/** 按空格分词进行大小写不敏感匹配，支持中文名称、英文名称与路由路径检索。 */
export function filterNavCommands(entries: readonly CommandRouteEntry[], query: string): CommandRouteEntry[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return [...entries]
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return entries.filter((entry) => {
    const haystack = [entry.label, entry.groupLabel ?? '', entry.href, ...entry.keywords].join(' ').toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable="true"]') !== null
}

const MAX_RECENT_PAGES = 5

/** Pages visited since the last full page load; the tab's storage is only written when the page is left */
const visitedHere = new Map<string, readonly unknown[]>()

/**
 * 商户后台全局快捷命令面板（原生 `<dialog>` + `showModal()`，遵循 mwg: dialog / accessibility）：
 * - 顶栏按钮（>=44px 触控目标）或全局 `Cmd+K` / `Ctrl+K` 呼出（输入法组合与文本输入框内不劫持）；
 * - 实时过滤后台真实路由；方向键与 Home/End 选择（选中项自动滚入可视区）、输入法安全的 Enter 由 cmdk 处理；
 * - Esc 或遮罩点击关闭并归焦触发按钮；零网络请求；打开页面不写浏览器存储；只有传入 recentScope 时，才在离开页面那一刻把最近访问的路由记进本标签页。
 */
export function CommandPalette({
  items,
  current,
  locale: explicitLocale,
  onNavigate,
  recentScope,
}: {
  items: readonly NavItem[]
  current: string
  locale?: string
  onNavigate?: (href: string) => void
  /** Member and workspace the recent pages belong to; without it nothing is stored or listed */
  recentScope?: RecentScope
}) {
  const contextLocale = useLocale()
  const locale = explicitLocale ?? contextLocale
  const copy = locale === 'en' ? enCopy : zhCopy

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const newTabClickRef = useRef(false)
  const pressedOutsideRef = useRef(false)

  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')

  const visible = useVisibleNav(items)
  const allEntries = useMemo(() => [...flattenNavCommands(visible, locale), switchWorkspaceCommand(locale)], [visible, locale])
  const filteredEntries = useMemo(() => filterNavCommands(allEntries, query), [allEntries, query])

  // Only routes are stored, never titles: the labels come from the navigation of the workspace on screen
  const [recentHrefs, setRecentHrefs] = useState<readonly unknown[]>([])
  const memberRef = recentScope?.memberShortRef
  const workspaceRef = recentScope?.workspaceShortRef
  useEffect(() => {
    if (!memberRef || !workspaceRef) return
    const scope = { memberShortRef: memberRef, workspaceShortRef: workspaceRef }
    const key = `${memberRef}:${workspaceRef}`
    const before = (visitedHere.get(key) ?? readRecentVisits(scope, 'pages')).filter((href) => href !== current)
    const visited = [current, ...before].slice(0, MAX_RECENT_PAGES + 1)
    visitedHere.set(key, visited)
    setRecentHrefs(before)
    const keep = () => writeRecentVisits(scope, 'pages', visited)
    window.addEventListener('pagehide', keep)
    return () => window.removeEventListener('pagehide', keep)
  }, [current, memberRef, workspaceRef])

  const recentEntries = useMemo(
    () => (query.trim() ? [] : recentHrefs.flatMap((href) => allEntries.find((entry) => entry.href === href) ?? []).slice(0, MAX_RECENT_PAGES)),
    [allEntries, query, recentHrefs],
  )

  const openPalette = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    setQuery('')
    dialog.showModal()
    setIsOpen(true)
    inputRef.current?.focus()
  }, [])

  const closePalette = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
  }, [])

  const navigateTo = useCallback(
    (href: string) => {
      closePalette()
      if (onNavigate) {
        onNavigate(href)
      } else {
        window.location.assign(href)
      }
    },
    [closePalette, onNavigate],
  )

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const onClose = () => {
      setIsOpen(false)
      setQuery('')
      if (triggerRef.current && document.activeElement !== triggerRef.current) {
        triggerRef.current.focus()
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
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [])

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.shiftKey) return
      const isCmdOrCtrl = (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey)
      if (!isCmdOrCtrl || event.key.toLowerCase() !== 'k') return

      const dialog = dialogRef.current
      if (!dialog) return

      if (!dialog.open && isEditableElement(event.target)) return

      event.preventDefault()
      if (dialog.open) {
        dialog.close()
      } else {
        openPalette()
      }
    }

    window.addEventListener('keydown', onGlobalKeyDown)
    return () => window.removeEventListener('keydown', onGlobalKeyDown)
  }, [openPalette])

  const renderEntry = (entry: CommandRouteEntry, prefix: '' | 'recent:') => {
    const activeRoute = isCurrentPath(current, entry.href)
    return (
      <Command.Item
        key={`${prefix}${entry.key}`}
        asChild
        value={`${prefix}${entry.key}`}
        onSelect={() => {
          // 带修饰键的点击交给浏览器在新标签页打开
          if (newTabClickRef.current) {
            newTabClickRef.current = false
            closePalette()
            return
          }
          navigateTo(entry.href)
        }}
      >
        <a
          data-recent-item={prefix ? entry.href : undefined}
          href={entry.href}
          tabIndex={-1}
          aria-current={activeRoute ? 'page' : undefined}
          onClick={(event) => {
            newTabClickRef.current = event.metaKey || event.ctrlKey || event.shiftKey
            if (!newTabClickRef.current) event.preventDefault()
          }}
          className="ui-interactive flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-control)] px-3 py-2 text-sm text-ink data-[selected=true]:bg-brand-soft data-[selected=true]:text-brand-strong"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium">{entry.label}</span>
            {entry.groupLabel ? (
              <span className="shrink-0 rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-[11px] text-ink-muted">{entry.groupLabel}</span>
            ) : null}
            {activeRoute ? (
              <span className="shrink-0 rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-strong">
                {copy.cmdCurrentBadge}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 font-mono text-xs text-ink-muted">{entry.href}</span>
        </a>
      </Command.Item>
    )
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openPalette}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="adm-command-palette"
        aria-label={copy.cmdTriggerAriaLabel}
        className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink md:min-w-0 md:px-3"
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" strokeLinecap="round" />
        </svg>
        <span className="hidden md:inline">{copy.cmdTriggerLabel}</span>
        <kbd className="hidden rounded border border-line bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] text-ink-muted md:inline">⌘K</kbd>
      </button>

      <dialog
        id="adm-command-palette"
        ref={dialogRef}
        aria-labelledby="adm-command-palette-title"
        className="m-auto w-[min(36rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] open:flex open:flex-col"
      >
        <div ref={panelRef} className="flex max-h-[min(34rem,85dvh)] flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 id="adm-command-palette-title" className="type-h3 text-ink">
              {copy.cmdTitle}
            </h2>
            <button
              type="button"
              onClick={closePalette}
              aria-label={copy.closeLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <Command label={copy.cmdInputLabel} shouldFilter={false} loop vimBindings={false} className="flex min-h-0 flex-1 flex-col">
            <div className="border-b border-line px-4 py-3">
              <PaletteInput
                ref={inputRef}
                id="adm-cmdk-input"
                value={query}
                onValueChange={setQuery}
                autoCapitalize="none"
                enterKeyHint="go"
                placeholder={copy.cmdPlaceholder}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 py-2 text-base text-ink placeholder:text-ink-subtle"
              />
            </div>

            <div className="flex-1 overflow-y-auto p-2">
              {filteredEntries.length === 0 ? (
                <p role="status" className="px-3 py-8 text-center text-sm text-ink-muted">
                  {copy.cmdEmpty}
                </p>
              ) : null}
              <Command.List label={copy.cmdResultsLabel} className="[&>[cmdk-list-sizer]]:space-y-1">
                {recentEntries.length > 0 ? (
                  <Command.Group heading={<span className="block px-3 py-1 text-xs font-medium text-ink-muted">{copy.cmdRecentHeading}</span>}>
                    {recentEntries.map((entry) => renderEntry(entry, 'recent:'))}
                  </Command.Group>
                ) : null}
                {filteredEntries.map((entry) => renderEntry(entry, ''))}
              </Command.List>
            </div>
          </Command>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-4 py-2.5 text-xs text-ink-muted">
            <span>{copy.cmdHintNavigate}</span>
            <span>{copy.cmdHintConfirm}</span>
            <span>{copy.cmdHintClose}</span>
          </div>
        </div>
      </dialog>
    </>
  )
}
