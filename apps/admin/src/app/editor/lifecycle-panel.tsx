'use client'
// 编辑器生命周期面板（C3-06 自动保存 / C3-07 编辑锁 / C3-08 版本历史与回滚 / C3-10 多页管理）：
// 严格对齐 Tokens v2（Slate Daylight）与 Figma [116:254]，既可独立渲染也已无缝挂载到 editor-client.tsx。
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { AutosaveState } from '@/editor/autosave'
import type { EditLockStatus, SitePageSummary, VersionDiffSummary } from '@/server/editor-lifecycle'

const BTN =
  'ui-interactive inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3 text-xs font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

export interface VersionEntry {
  version: number
  authorType: 'AI' | 'USER' | 'SYSTEM'
  createdAt: string
}

export interface LifecyclePanelProps {
  locale: 'zh-CN' | 'en'
  currentPageId: string
  autosave: AutosaveState
  lock: EditLockStatus
  pages: readonly SitePageSummary[]
  pagesStatus?: 'idle' | 'loading' | 'failed' | 'ready'
  versions: readonly VersionEntry[]
  historyStatus?: 'idle' | 'loading' | 'failed' | 'ready'
  diff?: VersionDiffSummary | null
  diffError?: string | null
  notice?: { kind: 'ok' | 'error'; text: string } | null
  /** 当外壳顶栏已承载自动保存状态或编辑锁提示条时可隐藏重复条，默认展示以兼容独立挂载 */
  hideStatusBar?: boolean
  hideLockBanner?: boolean
  onSelectPage?: (pageId: string) => void
  onCreatePage?: (input: { route: string; title: string }) => Promise<boolean>
  duplicating?: boolean
  onDuplicatePage?: (sourcePageId: string, newRoute: string) => void
  onRenameRoute?: (pageId: string, newRoute: string) => Promise<LifecyclePanelProps['notice']>
  onDeletePage?: (pageId: string) => void
  onCompareVersion?: (fromVersion: number, toVersion: number) => void
  onRestoreVersion?: (version: number) => void
  onRetryAutosave?: () => void
  onTakeoverLock?: () => void
  onOpenVersions?: () => void
  onOpenPages?: () => void
}

// 只挂载在当前非首页行。切换页面或语言时卸载，旧回执不能刷新或覆盖新表单。
function RenameRoute({
  page,
  zh,
  readOnly,
  rename,
  onConfirmed,
}: {
  page: SitePageSummary
  zh: boolean
  readOnly: boolean
  rename: NonNullable<LifecyclePanelProps['onRenameRoute']>
  onConfirmed?: () => void
}) {
  const inputId = useId()
  const [draft, setDraft] = useState<{ value: string } | null>(null)
  const [notice, setNotice] = useState<LifecyclePanelProps['notice']>(null)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(
    () => () => {
      pending.current = false
    },
    [],
  )

  return (
    <>
      {draft ? (
        <form
          className="flex min-w-0 flex-wrap items-center gap-1.5"
          aria-busy={busy}
          onSubmit={async (event) => {
            event.preventDefault()
            const route = draft.value.trim()
            if (pending.current || readOnly || !route) return
            pending.current = true
            setBusy(true)
            setNotice(null)
            const result = await rename(page.pageId, route).catch(() => null)
            if (!pending.current) return
            pending.current = false
            setBusy(false)
            setNotice(
              result ?? {
                kind: 'error',
                text: zh ? '无法确认是否已更改路由，请先核对站点页面列表。' : 'Could not confirm the route change. Check the site pages before trying again.',
              },
            )
            if (result?.kind === 'ok') {
              setDraft((current) => (current === draft ? null : current))
              onConfirmed?.()
            }
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            {zh ? '新路由路径' : 'New route'}
          </label>
          <input
            id={inputId}
            type="text"
            value={draft.value}
            placeholder="/new-route"
            onChange={(e) => setDraft({ value: e.target.value })}
            className="min-h-9 min-w-0 max-w-full rounded-[var(--radius-control)] border border-line bg-surface px-2 text-xs text-ink"
          />
          <button type="submit" className={BTN_PRIMARY} disabled={readOnly || busy || !draft.value.trim()}>
            {zh ? '确认改路由' : 'Apply'}
          </button>
          <button type="button" className={BTN} onClick={() => setDraft(null)}>
            {zh ? '取消' : 'Cancel'}
          </button>
        </form>
      ) : (
        <button
          type="button"
          className={BTN}
          disabled={readOnly || busy}
          onClick={() => {
            setNotice(null)
            setDraft({ value: page.route })
          }}
        >
          {zh ? '改路由' : 'Rename'}
        </button>
      )}
      {notice ? (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`basis-full [overflow-wrap:anywhere] ${notice.kind === 'error' ? 'text-danger' : 'text-ok'}`}
        >
          {notice.text}
        </p>
      ) : null}
    </>
  )
}

export function LifecyclePanel({
  locale,
  currentPageId,
  autosave,
  lock,
  pages,
  pagesStatus = 'ready',
  versions,
  historyStatus = 'ready',
  diff,
  diffError,
  notice,
  hideStatusBar = false,
  hideLockBanner = false,
  onSelectPage,
  onCreatePage,
  duplicating = false,
  onDuplicatePage,
  onRenameRoute,
  onDeletePage,
  onCompareVersion,
  onRestoreVersion,
  onRetryAutosave,
  onTakeoverLock,
  onOpenVersions,
  onOpenPages,
}: LifecyclePanelProps) {
  const zh = locale !== 'en'
  const routeInputId = useId()
  const titleInputId = useId()
  const [draft, setDraft] = useState({ route: '', title: '' })
  const updateDraft = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }))
  const creatingRef = useRef(false)
  const [creating, setCreating] = useState(false)

  const autosaveText =
    autosave.kind === 'saving'
      ? zh
        ? '正在保存…'
        : 'Saving…'
      : autosave.kind === 'saved'
        ? zh
          ? `已自动保存 · ${autosave.savedAt}（第 ${autosave.version} 版）`
          : `Auto-saved · ${autosave.savedAt} (v${autosave.version})`
        : autosave.kind === 'dirty'
          ? zh
            ? '有未保存修改（停止输入 2 秒后自动保存）'
            : 'Unsaved edits (auto-saves 2s after typing stops)'
          : autosave.kind === 'conflict'
            ? zh
              ? `版本冲突：库里已是第 ${autosave.currentVersion} 版，请刷新`
              : `Version conflict: server is at v${autosave.currentVersion}`
            : autosave.kind === 'error'
              ? zh
                ? `自动保存失败：${autosave.message}`
                : `Autosave failed: ${autosave.message}`
              : zh
                ? `当前第 ${autosave.version} 版`
                : `Draft v${autosave.version}`

  const isReadOnlyByLock = lock.locked && !lock.heldByMe

  return (
    <section
      aria-label={zh ? '编辑器生命周期管理' : 'Editor lifecycle'}
      className="mt-3 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]"
    >
      {/* C3-06 自动保存状态栏 */}
      {!hideStatusBar ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            role={autosave.kind === 'conflict' || autosave.kind === 'error' ? 'alert' : 'status'}
            aria-live={autosave.kind === 'conflict' || autosave.kind === 'error' ? 'assertive' : autosave.kind === 'saved' ? 'polite' : 'off'}
            className={`text-xs ${autosave.kind === 'conflict' || autosave.kind === 'error' ? 'font-medium text-danger' : 'font-normal text-ink-subtle'}`}
          >
            {autosaveText}
          </p>
          {autosave.kind === 'error' && onRetryAutosave ? (
            <button type="button" className={BTN} onClick={onRetryAutosave}>
              {zh ? '立即重试保存' : 'Retry save'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* C3-07 编辑锁提示条 */}
      {!hideLockBanner && isReadOnlyByLock ? (
        <div
          role="alert"
          data-edit-lock-readonly="true"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn"
        >
          <span>
            {zh ? `当前页面正在由 ${lock.holderName} 编辑，你现在为只读模式。` : `Currently being edited by ${lock.holderName}. You are in read-only mode.`}
          </span>
          {onTakeoverLock ? (
            <button type="button" className={BTN} onClick={onTakeoverLock}>
              {zh ? '检查锁状态' : 'Check lock'}
            </button>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-[var(--radius-control)] px-3 py-2 text-xs font-medium ${
            notice.kind === 'error' ? 'bg-danger-soft text-danger' : 'bg-ok-soft text-ok'
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      {/* C3-10 多页列表、新建、复制与 301 改路由 */}
      <details
        className="rounded-[var(--radius-control)] border border-line p-2.5"
        onToggle={(e) => {
          if (e.currentTarget.open) onOpenPages?.()
        }}
      >
        <summary className="cursor-pointer text-sm font-medium text-ink">
          {zh ? '站点页面' : 'Site pages'}
          {pagesStatus === 'ready' && (zh ? `（${pages.length}）` : ` (${pages.length})`)}
          {pagesStatus === 'loading' && <span role="status">{zh ? ' · 正在读取…' : ' · Loading…'}</span>}
          {pagesStatus === 'failed' && (zh ? ' · 读取失败' : ' · Unavailable')}
        </summary>
        {pagesStatus === 'failed' && (
          <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger">
            {pages.length
              ? zh
                ? '刷新失败，仍显示上次读取的列表。请收起后重新展开。'
                : 'Refresh failed. Showing the previous list. Close and reopen to try again.'
              : zh
                ? '暂时无法读取站点页面，请收起后重新展开。'
                : 'Unable to load site pages. Close and reopen to try again.'}
          </p>
        )}
        {pagesStatus === 'idle' && <p className="mt-2 text-xs text-ink-muted">{zh ? '请收起后重新展开以读取列表。' : 'Close and reopen to load the list.'}</p>}
        <ul className="mt-2 space-y-1.5">
          {pages.map((p) => {
            const active = p.pageId === currentPageId
            return (
              <li
                key={p.pageId}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs ${
                  active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono">{p.route}</span>
                  <span className="text-ink-muted">{p.pageType}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onSelectPage && !active ? (
                    <button type="button" className={BTN} onClick={() => onSelectPage(p.pageId)}>
                      {zh ? '切换' : 'Open'}
                    </button>
                  ) : null}
                  {onDuplicatePage ? (
                    <button
                      type="button"
                      className={BTN}
                      disabled={isReadOnlyByLock || duplicating}
                      onClick={() => {
                        const base = p.route === '/' ? '/home' : p.route
                        onDuplicatePage(p.pageId, `${base}-copy`)
                      }}
                    >
                      {zh ? '复制' : 'Duplicate'}
                    </button>
                  ) : null}
                  {onRenameRoute && p.pageType !== 'HOME' && active ? (
                    <RenameRoute key={locale} page={p} zh={zh} readOnly={isReadOnlyByLock} rename={onRenameRoute} onConfirmed={onOpenPages} />
                  ) : null}
                  {onDeletePage && p.pageType !== 'HOME' ? (
                    <button type="button" className={BTN} disabled={isReadOnlyByLock} onClick={() => onDeletePage(p.pageId)}>
                      {zh ? '删除' : 'Delete'}
                    </button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
        {onCreatePage ? (
          <form
            className="mt-2 flex flex-wrap items-end gap-2"
            aria-busy={creating}
            onSubmit={async (e) => {
              e.preventDefault()
              const route = draft.route.trim()
              const title = draft.title.trim()
              if (creatingRef.current || isReadOnlyByLock || !route || !title) return
              // 重绘前也拦截重复提交；只有仍是提交时那份输入，成功后才一起清空。
              creatingRef.current = true
              setCreating(true)
              try {
                if (await onCreatePage({ route, title })) setDraft((current) => (current === draft ? { route: '', title: '' } : current))
              } finally {
                creatingRef.current = false
                setCreating(false)
              }
            }}
          >
            <div className="flex flex-col gap-1 text-xs">
              <label htmlFor={routeInputId} className="text-ink-muted">
                {zh ? '新页面路由' : 'Route'}
              </label>
              <input
                id={routeInputId}
                type="text"
                value={draft.route}
                placeholder="/solutions"
                onChange={(e) => updateDraft({ route: e.target.value })}
                className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs text-ink"
              />
            </div>
            <div className="flex flex-col gap-1 text-xs">
              <label htmlFor={titleInputId} className="text-ink-muted">
                {zh ? '页面标题' : 'Title'}
              </label>
              <input
                id={titleInputId}
                type="text"
                value={draft.title}
                placeholder={zh ? '例如：OEM 定制方案' : 'e.g. OEM Solutions'}
                onChange={(e) => updateDraft({ title: e.target.value })}
                className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs text-ink"
              />
            </div>
            <button type="submit" className={BTN_PRIMARY} disabled={creating || isReadOnlyByLock || !draft.route.trim() || !draft.title.trim()}>
              {zh ? '新建页面' : 'Create page'}
            </button>
          </form>
        ) : null}
      </details>

      {/* C3-08 版本历史与差异回滚。切换上下文时只收起历史，不重建其他控件。 */}
      <details
        key={`${currentPageId}:${locale}`}
        className="rounded-[var(--radius-control)] border border-line p-2.5"
        onToggle={(e) => {
          if (e.currentTarget.open) onOpenVersions?.()
        }}
      >
        <summary className="cursor-pointer text-sm font-medium text-ink">
          {zh ? '版本历史' : 'Version history'}
          {historyStatus === 'ready' && (zh ? `（${versions.length}）` : ` (${versions.length})`)}
          {historyStatus === 'loading' && <span role="status">{zh ? ' · 正在读取…' : ' · Loading…'}</span>}
          {historyStatus === 'failed' && (zh ? ' · 读取失败' : ' · Unavailable')}
        </summary>
        {historyStatus === 'failed' && (
          <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger">
            {zh ? '暂时无法读取版本历史，请收起后重新展开。' : 'Unable to load version history. Close and reopen this section to try again.'}
          </p>
        )}
        <ol className="mt-2 space-y-1.5">
          {versions.map((v, idx) => {
            const latest = versions[0]?.version ?? v.version
            return (
              <li
                key={v.version}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line px-2.5 py-1.5 text-xs"
              >
                <span className="font-medium text-ink">{zh ? `第 ${v.version} 版` : `Version ${v.version}`}</span>
                <span className="text-ink-muted">{v.authorType}</span>
                <div className="flex items-center gap-1.5">
                  {onCompareVersion && idx > 0 ? (
                    <button type="button" className={BTN} onClick={() => onCompareVersion(v.version, latest)}>
                      {zh ? '对比最新' : 'Diff latest'}
                    </button>
                  ) : null}
                  {onRestoreVersion && idx > 0 ? (
                    <button type="button" className={BTN} disabled={isReadOnlyByLock} onClick={() => onRestoreVersion(v.version)}>
                      {zh ? '恢复此版' : 'Restore'}
                    </button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
        {diffError ? (
          <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger">
            {diffError}
          </p>
        ) : null}
        {diff ? (
          <div role="status" className="mt-2 rounded-[var(--radius-control)] bg-canvas p-2.5 text-xs text-ink">
            <p className="font-medium">
              {zh ? `第 ${diff.fromVersion} 版 → 第 ${diff.toVersion} 版差异：` : `Diff v${diff.fromVersion} → v${diff.toVersion}:`}
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-muted">
              {diff.summaryLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </details>
    </section>
  )
}
