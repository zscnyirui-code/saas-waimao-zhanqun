'use client'
// 编辑器“保存前发现更新的草稿”卡片（对齐 Figma 116:254 站点交付 · editConflict [237:52226]）：
// 只在保存动作或自动保存真实返回版本冲突时出现；左侧是本页基于的版本（含未保存修改），右侧是服务器上的最新版本。
// 比较只读调用已有的版本对比动作；打开最新版本会放弃本页未保存的修改，所以单独说明。告警由顶栏原有区域播报，这里不再加 live region。
import { useId } from 'react'
import type { VersionDiffSummary } from '@/server/editor-lifecycle'
import type { VersionEntry } from './lifecycle-panel'

const BTN =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

export interface EditConflictCardProps {
  locale: 'zh-CN' | 'en'
  /** 本页编辑所基于的草稿版本 */
  baseVersion: number
  /** 服务器返回的当前草稿版本 */
  currentVersion: number
  /** 已读取的版本记录（用于说明最新版本由谁产生；未读到时不猜） */
  versions: readonly VersionEntry[]
  /** 只有版本记录里同时有两边版本时才能比较 */
  canCompare: boolean
  comparing: boolean
  diff: VersionDiffSummary | null
  diffError: string | null
  onCompare: () => void
  onOpenLatest: () => void
}

function authorLabel(entry: VersionEntry | undefined, zh: boolean): string | null {
  if (!entry) return null
  if (entry.authorType === 'USER') return zh ? '由成员保存' : 'Saved by a team member'
  if (entry.authorType === 'AI') return zh ? '由 AI 修改生成' : 'Created by an AI edit'
  return zh ? '由系统生成' : 'Created by the system'
}

export function EditConflictCard({
  locale,
  baseVersion,
  currentVersion,
  versions,
  canCompare,
  comparing,
  diff,
  diffError,
  onCompare,
  onOpenLatest,
}: EditConflictCardProps) {
  const zh = locale !== 'en'
  const titleId = useId()
  const author = authorLabel(
    versions.find((v) => v.version === currentVersion),
    zh,
  )
  const v = (n: number) => (zh ? `第 ${n} 版` : `v${n}`)

  return (
    <section
      aria-labelledby={titleId}
      data-edit-conflict="true"
      className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      <h2 id={titleId} className="text-base font-semibold text-ink">
        {zh ? '保存前发现更新的草稿' : 'A newer draft was found before saving'}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">
        {zh
          ? '为避免覆盖其他成员的修改，这次没有保存。你的修改仍留在当前页面。'
          : "Nothing was saved, so other members' edits are not overwritten. Your changes are still on this page."}
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-muted" />
            {zh ? '你的草稿' : 'Your draft'}
          </span>
          <p className="mt-2 text-sm font-medium text-ink">{zh ? `基于${v(baseVersion)}` : `Based on ${v(baseVersion)}`}</p>
          <p className="mt-1 text-sm text-ink-muted">{zh ? '包含尚未保存的修改。' : 'Includes changes that are not saved yet.'}</p>
        </div>
        <div className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-0.5 text-xs text-danger">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-danger" />
            {zh ? '最新草稿' : 'Latest draft'}
          </span>
          <p className="mt-2 text-sm font-medium text-ink">
            {v(currentVersion)}
            {author ? ` · ${author}` : ''}
          </p>
          <p className="mt-1 text-sm text-ink-muted">
            {zh
              ? '同一页面已有更新的版本。先只读比较，再打开最新版本继续编辑。'
              : 'This page has a newer version. Compare it read-only, then open the latest version to continue.'}
          </p>
        </div>
      </div>

      {diffError ? <p className="mt-3 text-sm text-danger">{diffError}</p> : null}
      {diff ? (
        <div className="mt-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-sm">
          <p className="font-medium text-ink">
            {zh ? `${v(diff.fromVersion)} → ${v(diff.toVersion)} 的差异` : `Changes ${v(diff.fromVersion)} → ${v(diff.toVersion)}`}
          </p>
          {diff.summaryLines.length > 0 ? (
            <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
              {diff.summaryLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-ink-muted">{zh ? '两个版本内容相同。' : 'Both versions have the same content.'}</p>
          )}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} disabled={!canCompare || comparing} onClick={onCompare}>
          {zh ? '只读比较两个版本' : 'Compare versions (read-only)'}
        </button>
        <button type="button" className={BTN_PRIMARY} onClick={onOpenLatest}>
          {zh ? '打开最新版本' : 'Open latest version'}
        </button>
      </div>
      <p className="mt-2 text-xs text-ink-muted">
        {zh
          ? '打开最新版本会放弃当前未保存的修改；需要保留时先复制要用的文字。'
          : 'Opening the latest version discards unsaved changes on this page. Copy any text you need first.'}
      </p>
    </section>
  )
}
