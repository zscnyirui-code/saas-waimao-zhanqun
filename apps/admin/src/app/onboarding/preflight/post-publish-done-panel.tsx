'use client'

import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import type enMessages from './messages.en.json'
import { type PostPublishTodoItem, type PostPublishTodoStatus, type ReleaseRowView, toShortRef } from './preflight-done-model'

type PreflightCopy = typeof enMessages

export interface PostPublishDonePanelProps {
  readonly copy: PreflightCopy
  readonly release: ReleaseRowView
  readonly activeCustomDomainHostname: string | null
  readonly todos: readonly PostPublishTodoItem[]
  readonly isRefreshingTodos: boolean
  readonly onRefreshTodos: () => void
  readonly onBackToChecklist: () => void
}

function formatUtcTimestamp(isoString: string | null, fallbackIso: string): string {
  const raw = (isoString || fallbackIso || '').trim()
  if (!raw) return 'UTC'
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/)
  if (match) return `${match[1]} ${match[2]} UTC`
  return raw
}

function todoBadgeClasses(status: PostPublishTodoStatus): string {
  switch (status) {
    case 'completed':
      return 'bg-ok-soft text-ok'
    case 'pending':
      return 'bg-warn-soft text-warn'
    default:
      return 'bg-surface-muted text-ink-muted'
  }
}

export function PostPublishDonePanel({
  copy,
  release,
  activeCustomDomainHostname,
  todos,
  isRefreshingTodos,
  onRefreshTodos,
  onBackToChecklist,
}: PostPublishDonePanelProps) {
  const headingId = useId()
  const todosHeadingId = useId()
  const releaseShortRef = toShortRef(release.id, 'REL')
  const publishedTimestamp = formatUtcTimestamp(release.publishedAt, release.createdAt)

  return (
    <section
      data-preflight-card="done"
      data-done-release-version={String(release.version)}
      aria-labelledby={headingId}
      className="space-y-6 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1.5">
        <p className="type-caption font-semibold text-ok">{copy.done.stepBadge}</p>
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.done.title}
        </h2>
        <p className="type-body text-ink-muted">{copy.done.description}</p>
      </div>

      {/* 权威发布回执 */}
      <div className="space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
        <h3 className="text-sm font-semibold text-ink">{copy.done.receiptTitle}</h3>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <dt className="text-xs text-ink-muted">{copy.done.versionLabel}</dt>
            <dd data-done-receipt="version" className="mt-1 font-mono text-base font-semibold text-ink">
              v{release.version}
            </dd>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <dt className="text-xs text-ink-muted">{copy.done.releaseRefLabel}</dt>
            <dd data-done-receipt="ref" className="mt-1 font-mono text-sm font-semibold text-ink">
              {releaseShortRef}
            </dd>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <dt className="text-xs text-ink-muted">{copy.done.publishedAtLabel}</dt>
            <dd data-done-receipt="published-at" className="mt-1 font-mono text-xs font-medium text-ink">
              {publishedTimestamp}
            </dd>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="text-xs text-ink-muted">{copy.done.routingLabel}</dt>
            <dd data-done-receipt="domain" className="mt-1 text-xs font-medium text-ink">
              {activeCustomDomainHostname ? (
                <a
                  href={`https://${activeCustomDomainHostname}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ui-interactive inline-flex min-h-11 items-center font-semibold text-brand underline"
                >
                  {copy.done.visitLiveDomain} ({activeCustomDomainHostname})
                </a>
              ) : (
                copy.done.platformSubdomainActive
              )}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link
            href="/inquiries"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {copy.done.viewInquiries}
          </Link>
          <Link
            href="/site/releases"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.openReleaseConsole}
          </Link>
          <Button type="button" variant="outline" data-done-action="back-to-checklist" onClick={onBackToChecklist} className="ui-press-outline min-h-11">
            {copy.done.backToChecklist}
          </Button>
        </div>
      </div>

      {/* 发布后真实待办清单 */}
      <div className="space-y-4 border-t border-line pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 id={todosHeadingId} className="text-base font-semibold text-ink">
              {copy.done.todosTitle}
            </h3>
            <p className="text-xs text-ink-muted">{copy.done.todosSubtitle}</p>
          </div>

          <Button
            type="button"
            variant="outline"
            data-done-action="refresh-todos"
            disabled={isRefreshingTodos}
            onClick={onRefreshTodos}
            className="ui-press-outline min-h-11"
          >
            {isRefreshingTodos ? copy.done.refreshingTodos : copy.done.refreshTodos}
          </Button>
        </div>

        <ul aria-labelledby={todosHeadingId} className="space-y-3">
          {todos.map((todo) => {
            const todoCopy = copy.done.todos[todo.key]
            const description = todo.status === 'completed' ? todoCopy.completedDesc : todo.status === 'pending' ? todoCopy.pendingDesc : todoCopy.unknownDesc

            return (
              <li
                key={todo.key}
                data-done-todo={todo.key}
                data-todo-status={todo.status}
                className="flex flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold text-ink">{todoCopy.title}</h4>
                    <span
                      className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${todoBadgeClasses(todo.status)}`}
                    >
                      {copy.done.todoStatuses[todo.status]}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink-muted">{description}</p>
                </div>

                <div className="shrink-0">
                  <Link
                    href={todo.href}
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                  >
                    {todoCopy.actionLabel}
                  </Link>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}
