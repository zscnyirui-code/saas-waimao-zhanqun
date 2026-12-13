'use client'
// 编辑器生命周期独立面板（C3-06 自动保存 / C3-07 编辑锁 / C3-08 版本历史与回滚 / C3-10 多页管理）：
// 严格对齐 Tokens v2（Slate Daylight）与 Figma [116:254]，可独立挂载到编辑器外壳，不修改 editor-client.tsx。
import { useState } from 'react'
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
  versions: readonly VersionEntry[]
  diff?: VersionDiffSummary | null
  onSelectPage?: (pageId: string) => void
  onCreatePage?: (input: { route: string; title: string }) => void
  onDeletePage?: (pageId: string) => void
  onCompareVersion?: (fromVersion: number, toVersion: number) => void
  onRestoreVersion?: (version: number) => void
  onRetryAutosave?: () => void
  onTakeoverLock?: () => void
}

export function LifecyclePanel({
  locale,
  currentPageId,
  autosave,
  lock,
  pages,
  versions,
  diff,
  onSelectPage,
  onCreatePage,
  onDeletePage,
  onCompareVersion,
  onRestoreVersion,
  onRetryAutosave,
  onTakeoverLock,
}: LifecyclePanelProps) {
  const zh = locale !== 'en'
  const [newRoute, setNewRoute] = useState('')
  const [newTitle, setNewTitle] = useState('')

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
      className="mt-3 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-3"
    >
      {/* C3-06 自动保存状态栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          role={autosave.kind === 'conflict' || autosave.kind === 'error' ? 'alert' : 'status'}
          aria-live={autosave.kind === 'conflict' || autosave.kind === 'error' ? 'assertive' : autosave.kind === 'saved' ? 'polite' : 'off'}
          className={`text-xs ${
            autosave.kind === 'conflict' || autosave.kind === 'error'
              ? 'font-medium text-danger'
              : autosave.kind === 'saved'
                ? 'text-ink-muted'
                : 'text-ink-muted'
          }`}
        >
          {autosaveText}
        </p>
        {autosave.kind === 'error' && onRetryAutosave ? (
          <button type="button" className={BTN} onClick={onRetryAutosave}>
            {zh ? '立即重试保存' : 'Retry save'}
          </button>
        ) : null}
      </div>

      {/* C3-07 编辑锁提示条 */}
      {isReadOnlyByLock ? (
        <div
          role="alert"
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

      {/* C3-10 多页列表与新建 */}
      <details className="rounded-[var(--radius-control)] border border-line p-2.5">
        <summary className="cursor-pointer text-sm font-medium text-ink">{zh ? `站点页面（${pages.length}）` : `Site pages (${pages.length})`}</summary>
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
                <span className="font-mono">{p.route}</span>
                <span className="text-ink-muted">{p.pageType}</span>
                <div className="flex items-center gap-1.5">
                  {onSelectPage && !active ? (
                    <button type="button" className={BTN} onClick={() => onSelectPage(p.pageId)}>
                      {zh ? '切换' : 'Open'}
                    </button>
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
            onSubmit={(e) => {
              e.preventDefault()
              if (newRoute.trim() && newTitle.trim()) {
                onCreatePage({ route: newRoute.trim(), title: newTitle.trim() })
                setNewRoute('')
                setNewTitle('')
              }
            }}
          >
            <label className="flex flex-col gap-1 text-xs">
              <span>{zh ? '新页面路由' : 'Route'}</span>
              <input
                type="text"
                value={newRoute}
                placeholder="/solutions"
                onChange={(e) => setNewRoute(e.target.value)}
                className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span>{zh ? '页面标题' : 'Title'}</span>
              <input
                type="text"
                value={newTitle}
                placeholder={zh ? '例如：OEM 定制方案' : 'e.g. OEM Solutions'}
                onChange={(e) => setNewTitle(e.target.value)}
                className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs"
              />
            </label>
            <button type="submit" className={BTN_PRIMARY} disabled={isReadOnlyByLock || !newRoute.trim() || !newTitle.trim()}>
              {zh ? '新建页面' : 'Create page'}
            </button>
          </form>
        ) : null}
      </details>

      {/* C3-08 版本历史与差异回滚 */}
      <details className="rounded-[var(--radius-control)] border border-line p-2.5">
        <summary className="cursor-pointer text-sm font-medium text-ink">
          {zh ? `版本历史（${versions.length}）` : `Version history (${versions.length})`}
        </summary>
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
