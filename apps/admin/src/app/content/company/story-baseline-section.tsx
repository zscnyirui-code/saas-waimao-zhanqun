'use client'

import Link from 'next/link'
import { type FormEvent, useId } from 'react'
import { Button } from '@/components/ui/button'
import type { CompanyHttpErrorKind, CompanyWorkbenchLocale, StoryValidationErrorCode } from './company-story-tradeterms-model'
import type zhMessages from './messages.zh-CN.json'

export type CompanyMessages = typeof zhMessages

export type StoryBaselineLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'missing_profile' }
  | { readonly status: 'degraded'; readonly errorKind: CompanyHttpErrorKind }

export type StorySaveFeedbackState =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | { readonly status: 'confirmed'; readonly changed: boolean }
  | { readonly status: 'conflict' }
  | { readonly status: 'merged_ready'; readonly conflictingLocales: readonly string[] }
  | {
      readonly status: 'validation_error'
      readonly errorCode: StoryValidationErrorCode
      readonly offendingLocale?: string
    }
  | { readonly status: 'failed'; readonly errorKind: CompanyHttpErrorKind }

export interface StoryBaselineSectionProps {
  readonly locale: CompanyWorkbenchLocale
  readonly copy: CompanyMessages
  readonly loadState: StoryBaselineLoadState
  readonly saveState: StorySaveFeedbackState
  readonly editableLocales: readonly string[]
  readonly activeStoryLocale: string
  readonly expectedStory: Record<string, string>
  readonly draftStory: Record<string, string>
  readonly isDirty: boolean
  readonly onSelectStoryLocale: (targetLocale: string) => void
  readonly onChangeStoryText: (targetLocale: string, text: string) => void
  readonly onResetToBaseline: () => void
  readonly onConfirmStory: () => void
  readonly onConflictMerge: () => void
  readonly onConflictReload: () => void
  readonly onRetryLoad: () => void
}

export function StoryBaselineSection({
  locale,
  copy,
  loadState,
  saveState,
  editableLocales,
  activeStoryLocale,
  expectedStory,
  draftStory,
  isDirty,
  onSelectStoryLocale,
  onChangeStoryText,
  onResetToBaseline,
  onConfirmStory,
  onConflictMerge,
  onConflictReload,
  onRetryLoad,
}: StoryBaselineSectionProps) {
  const baseId = useId()
  const headingId = `${baseId}-story-heading`
  const textareaId = `${baseId}-story-textarea`
  const hintId = `${baseId}-story-hint`
  const errorId = `${baseId}-story-error`

  const activeText = draftStory[activeStoryLocale] ?? ''
  const baselineHasActiveLocale = typeof expectedStory[activeStoryLocale] === 'string' && expectedStory[activeStoryLocale].trim().length > 0
  const hasValidationError = saveState.status === 'validation_error'
  const isBusy = saveState.status === 'saving'

  const resolveLocaleLabel = (code: string): string => {
    const names = copy.story.localeNames as Record<string, string>
    return names[code] ?? code
  }

  const renderValidationMessage = (): string => {
    if (saveState.status !== 'validation_error') return ''
    const baseMsg = copy.story.validation[saveState.errorCode]
    if (saveState.offendingLocale) {
      return `${baseMsg}${resolveLocaleLabel(saveState.offendingLocale)}`
    }
    return baseMsg
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onConfirmStory()
  }

  return (
    <section
      id="company-story"
      data-section="story-baseline"
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="type-h2 text-ink">
            {copy.story.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.story.description}</p>
        </div>

        {loadState.status === 'ready' ? (
          <span
            data-story-dirty={isDirty ? 'true' : 'false'}
            className={
              isDirty
                ? 'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-warn/35 bg-warn-soft px-3 py-1 text-xs font-medium text-warn'
                : 'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-3 py-1 text-xs font-medium text-ok'
            }
          >
            {isDirty ? copy.story.dirtyBadge : copy.story.cleanBadge}
          </span>
        ) : null}
      </div>

      {loadState.status === 'loading' ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
          {copy.common.loading}
        </p>
      ) : null}

      {loadState.status === 'missing_profile' ? (
        <div role="status" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3.5 text-sm">
          <p className="font-semibold text-ink">{copy.story.missingProfileTitle}</p>
          <p className="text-ink-muted">{copy.story.missingProfileBody}</p>
        </div>
      ) : null}

      {loadState.status === 'degraded' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm">
          <p role="alert" className="min-w-0 flex-1 text-danger">
            {loadState.errorKind === 'unauthenticated'
              ? copy.common.loginRequired
              : loadState.errorKind === 'forbidden'
                ? copy.common.forbidden
                : copy.story.degradedError}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {loadState.errorKind === 'unauthenticated' ? (
              <Link
                href="/login"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.common.goToLogin}
              </Link>
            ) : null}
            <Button type="button" variant="outline" data-retry-source="storyBaseline" className="min-h-11" onClick={onRetryLoad}>
              {copy.common.retry}
            </Button>
          </div>
        </div>
      ) : null}

      {loadState.status === 'ready' ? (
        <form method="post" action="/api/company/story/confirm" aria-labelledby={headingId} noValidate onSubmit={handleSubmit} className="space-y-4">
          <fieldset className="min-w-0 border-0 p-0">
            <legend className="sr-only">{copy.story.localeTabGroupLabel}</legend>
            <div className="flex flex-wrap items-center gap-2">
              {editableLocales.map((code) => {
                const selected = code === activeStoryLocale
                return (
                  <button
                    key={code}
                    type="button"
                    data-story-locale-tab={code}
                    aria-pressed={selected}
                    onClick={() => onSelectStoryLocale(code)}
                    className={
                      selected
                        ? 'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-brand bg-brand-soft px-3.5 text-sm font-semibold text-brand'
                        : 'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:border-line-strong hover:bg-surface-hover hover:text-ink'
                    }
                  >
                    {resolveLocaleLabel(code)}
                  </button>
                )
              })}
            </div>
          </fieldset>

          {!baselineHasActiveLocale && activeText.trim().length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
              {copy.story.emptyBaselineNotice}
            </p>
          ) : null}

          {saveState.status === 'conflict' ? (
            <div
              data-story-status="conflict"
              role="alert"
              className="space-y-3 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3.5 text-sm text-ink"
            >
              <div className="space-y-1">
                <p className="font-semibold text-warn">{copy.story.conflictTitle}</p>
                <p className="text-ink-muted">{copy.story.conflictBody}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button type="button" variant="default" data-action="story-conflict-merge" className="min-h-11" onClick={onConflictMerge}>
                  {copy.story.conflictMergeAction}
                </Button>
                <Button type="button" variant="outline" data-action="story-conflict-reload" className="min-h-11" onClick={onConflictReload}>
                  {copy.story.conflictReloadAction}
                </Button>
              </div>
            </div>
          ) : null}

          {saveState.status === 'merged_ready' ? (
            <div
              data-story-status="merged_ready"
              role="status"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-info/35 bg-info-soft px-4 py-3 text-sm text-ink"
            >
              <p className="font-medium text-info">{copy.story.mergedReadyNotice}</p>
              {saveState.conflictingLocales.length > 0 ? (
                <p className="text-xs text-ink-muted">
                  {copy.story.conflictBothEditedNotice}
                  {saveState.conflictingLocales.map(resolveLocaleLabel).join(', ')}
                </p>
              ) : null}
            </div>
          ) : null}

          {saveState.status === 'confirmed' ? (
            <div
              data-story-status="confirmed"
              role="status"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
            >
              {saveState.changed ? copy.story.confirmedChanged : copy.story.confirmedUnchanged}
            </div>
          ) : null}

          {saveState.status === 'failed' ? (
            <div
              data-story-status="failed"
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm text-danger"
            >
              {saveState.errorKind === 'unauthenticated'
                ? copy.common.loginRequired
                : saveState.errorKind === 'forbidden'
                  ? copy.common.forbidden
                  : copy.story.saveFailedDegraded}
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label htmlFor={textareaId} className="type-body-strong text-ink">
                {copy.story.storyLabel}
              </label>
              <span className="text-xs tabular-nums text-ink-muted">
                {new Intl.NumberFormat(locale).format(activeText.length)}
                {copy.story.charCountSuffix}
              </span>
            </div>

            <p id={hintId} className="type-caption text-ink-muted">
              {copy.story.storyHint}
            </p>

            <textarea
              id={textareaId}
              name="companyStory"
              rows={6}
              value={activeText}
              placeholder={copy.story.storyPlaceholder}
              aria-invalid={hasValidationError ? 'true' : undefined}
              aria-describedby={hasValidationError ? `${hintId} ${errorId}` : hintId}
              onChange={(event) => onChangeStoryText(activeStoryLocale, event.target.value)}
              className="ui-interactive min-h-11 w-full min-w-0 resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger motion-reduce:transition-none"
            />

            {hasValidationError ? (
              <p id={errorId} role="alert" data-field-error="companyStory" className="text-xs font-medium text-danger">
                {renderValidationMessage()}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            <Button type="button" variant="outline" data-action="story-reset" disabled={!isDirty || isBusy} className="min-h-11" onClick={onResetToBaseline}>
              {copy.story.resetAction}
            </Button>
            <Button type="submit" variant="default" data-action="story-confirm" disabled={isBusy} className="min-h-11">
              {isBusy ? copy.story.confirmingAction : copy.story.confirmAction}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
