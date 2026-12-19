'use client'

// 编辑器区块属性面板（C3 / B2 / C5）：
// 1. 普通文案按选中站点语种独立受控编辑，RTL 语种（如 ar）输入框自动挂载 dir="rtl" 与 lang；
// 2. 任何字段一旦尝试手填未确认硬编码数值或认证证书声明，FactGuard 立即拦截写入外部属性，
//    同步设置 aria-invalid="true"、aria-describedby 与 role="alert" 单语错误提示；
// 3. 通过 FactBindingPicker 绑定已确认且未过期的 $fact 后，自动输出标准 { $fact: "<id>" } 引用并清除阻断；
// 4. 提交保存时若有阻断或必填错误则拦截提交并将焦点路由至首个错误控件（MWG forms / accessible-error-announcement）。
import { isRtl, type SiteLocale } from '@platform/core'
import { type FormEvent, type KeyboardEvent, useId, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { FactBindingPicker } from './fact-binding-picker'
import {
  type AdminUiLocale,
  type EditorBlockFieldDefinition,
  type EditorBlockSchema,
  type EditorFactLedgerEntry,
  type FactBindingRef,
  formatConfirmedFactForLocale,
  getEditorBlockPropsMessages,
  getLocalizedSiteLocaleName,
  isFactBindable,
  isFactBindingRef,
  type LocalizedBlockPropsMap,
  validateBlockFieldValue,
} from './fact-guard'

export interface BlockPropsPanelProps {
  readonly locale: AdminUiLocale
  readonly schema: EditorBlockSchema
  readonly siteLocales: readonly SiteLocale[]
  readonly activeContentLocale: SiteLocale
  readonly onActiveContentLocaleChange: (nextLocale: SiteLocale) => void
  readonly valueByLocale: LocalizedBlockPropsMap
  readonly onChangeValueByLocale: (next: LocalizedBlockPropsMap) => void
  readonly facts: readonly EditorFactLedgerEntry[]
  readonly utcToday: string
  readonly onSaveBlockProps?: (cleanValueByLocale: LocalizedBlockPropsMap) => void
  readonly factReviewHref?: string
}

interface LocalDraftEntry {
  readonly rawText: string
  readonly errorMessage: string | null
}

export function BlockPropsPanel({
  locale,
  schema,
  siteLocales,
  activeContentLocale,
  onActiveContentLocaleChange,
  valueByLocale,
  onChangeValueByLocale,
  facts,
  utcToday,
  onSaveBlockProps,
  factReviewHref = '/facts',
}: BlockPropsPanelProps) {
  const copy = getEditorBlockPropsMessages(locale)
  const baseId = useId()
  const formHeadingId = `${baseId}-heading`

  const [localDrafts, setLocalDrafts] = useState<Record<string, LocalDraftEntry>>({})
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [hasEdited, setHasEdited] = useState(false)
  const [savedFeedback, setSavedFeedback] = useState(false)
  const [openPickerFieldKey, setOpenPickerFieldKey] = useState<string | null>(null)

  const localeTabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const fieldControlRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({})

  const factsById = useMemo(() => {
    const map = new Map<string, EditorFactLedgerEntry>()
    for (const item of facts) map.set(item.id, item)
    return map
  }, [facts])

  const activeLocaleProps = valueByLocale[activeContentLocale] ?? {}
  const contentDir = isRtl(activeContentLocale) ? 'rtl' : 'ltr'
  const isDirty = hasEdited || Object.keys(localDrafts).length > 0

  const handleLocaleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (siteLocales.length === 0) return
    let nextIndex: number | null = null
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % siteLocales.length
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + siteLocales.length) % siteLocales.length
    } else if (e.key === 'Home') {
      nextIndex = 0
    } else if (e.key === 'End') {
      nextIndex = siteLocales.length - 1
    }
    if (nextIndex === null) return
    e.preventDefault()
    const targetLocale = siteLocales[nextIndex]
    if (!targetLocale) return
    onActiveContentLocaleChange(targetLocale)
    localeTabRefs.current[nextIndex]?.focus()
  }

  const getDraftKey = (contentLocale: SiteLocale, fieldKey: string): string => `${contentLocale}:${fieldKey}`

  const handleTextInput = (field: EditorBlockFieldDefinition, nextRaw: string): void => {
    setHasEdited(true)
    setSavedFeedback(false)
    const draftKey = getDraftKey(activeContentLocale, field.key)

    const check = validateBlockFieldValue({
      field,
      value: nextRaw,
      factsById,
      utcToday,
      adminLocale: locale,
    })

    if (!check.valid && (check.code === 'hardcoded_claim_blocked' || field.kind === 'fact')) {
      setLocalDrafts((prev) => ({
        ...prev,
        [draftKey]: {
          rawText: nextRaw,
          errorMessage: check.message ?? copy.errors.hardcodedClaimBlocked,
        },
      }))
      return
    }

    // 通过硬编码声明守卫：清除阻断草稿并写入当前语种受控属性
    setLocalDrafts((prev) => {
      if (!Object.hasOwn(prev, draftKey)) return prev
      const copyDrafts = { ...prev }
      delete copyDrafts[draftKey]
      return copyDrafts
    })

    if (field.kind === 'fact') {
      return
    }

    const nextLocaleRecord: Record<string, unknown> = {
      ...(valueByLocale[activeContentLocale] ?? {}),
      [field.key]: nextRaw,
    }
    onChangeValueByLocale({
      ...valueByLocale,
      [activeContentLocale]: nextLocaleRecord,
    })
  }

  const handleBindFact = (field: EditorBlockFieldDefinition, ref: FactBindingRef): void => {
    setHasEdited(true)
    setSavedFeedback(false)

    // 清除该字段在所有语种下的手填阻断草稿
    setLocalDrafts((prev) => {
      const next: Record<string, LocalDraftEntry> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (!k.endsWith(`:${field.key}`)) next[k] = v
      }
      return next
    })

    // 对外事实引用同步绑定到全部启用语种，各语种预览按自身 locale 解析已确认值（C5-03）
    const nextMap: LocalizedBlockPropsMap = { ...valueByLocale }
    for (const loc of siteLocales) {
      nextMap[loc] = {
        ...(nextMap[loc] ?? {}),
        [field.key]: ref,
      }
    }
    onChangeValueByLocale(nextMap)
    setOpenPickerFieldKey(null)
  }

  const resolveFieldDisplayAndError = (
    field: EditorBlockFieldDefinition,
  ): {
    readonly inputValue: string
    readonly errorMessage: string | null
    readonly boundFactId: string | null
    readonly boundEntry: EditorFactLedgerEntry | undefined
  } => {
    const draftKey = getDraftKey(activeContentLocale, field.key)
    const draft = localDrafts[draftKey]
    const currentVal = activeLocaleProps[field.key]
    const boundFactId = isFactBindingRef(currentVal) ? currentVal.$fact : null
    const boundEntry = boundFactId ? factsById.get(boundFactId) : undefined

    if (draft) {
      return {
        inputValue: draft.rawText,
        errorMessage: draft.errorMessage,
        boundFactId,
        boundEntry,
      }
    }

    const inputValue = typeof currentVal === 'string' ? currentVal : ''

    const validation = validateBlockFieldValue({
      field,
      value: currentVal,
      factsById,
      utcToday,
      adminLocale: locale,
    })

    const shouldShowStoredError =
      !validation.valid &&
      (validation.code === 'hardcoded_claim_blocked' || validation.code === 'max_length_exceeded' || validation.code === 'fact_not_bindable' || submitAttempted)

    return {
      inputValue,
      errorMessage: shouldShowStoredError ? validation.message : null,
      boundFactId,
      boundEntry,
    }
  }

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault()
    setSubmitAttempted(true)

    let firstInvalidFieldKey: string | null = null
    for (const field of schema.fields) {
      const draftKey = getDraftKey(activeContentLocale, field.key)
      if (localDrafts[draftKey]?.errorMessage) {
        firstInvalidFieldKey = field.key
        break
      }
      const check = validateBlockFieldValue({
        field,
        value: activeLocaleProps[field.key],
        factsById,
        utcToday,
        adminLocale: locale,
      })
      if (!check.valid) {
        firstInvalidFieldKey = field.key
        break
      }
    }

    if (firstInvalidFieldKey !== null) {
      fieldControlRefs.current[firstInvalidFieldKey]?.focus()
      return
    }

    setHasEdited(false)
    setSubmitAttempted(false)
    setSavedFeedback(true)
    onSaveBlockProps?.(valueByLocale)
  }

  const activeTabId = `${baseId}-locale-tab-${activeContentLocale}`
  const activePanelId = `${baseId}-locale-panel-${activeContentLocale}`

  return (
    <section
      data-block-props-panel
      data-block-id={schema.blockId}
      data-block-type={schema.blockType}
      aria-labelledby={formHeadingId}
      className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <p className="type-caption text-ink-muted">{copy.panel.heading}</p>
          <h2 id={formHeadingId} className="type-h2 text-ink">
            {schema.title[locale]}
          </h2>
        </div>
        <span
          role="status"
          aria-live="polite"
          data-props-dirty={isDirty ? 'true' : 'false'}
          className={cn(
            'inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 type-caption',
            isDirty ? 'border-warn/30 bg-warn-soft text-warn' : 'border-line bg-surface-muted text-ink-muted',
          )}
        >
          {isDirty ? copy.panel.dirtyModified : copy.panel.dirtyClean}
        </span>
      </header>

      {/* 内容编辑语种切换 Tablist（支持左右方向键与 Home/End 漫游焦点） */}
      <div
        role="tablist"
        data-props-locale-tablist
        aria-label={copy.panel.localeTabsLabel}
        className="flex w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-line pb-1"
      >
        {siteLocales.map((loc, index) => {
          const isSelected = loc === activeContentLocale
          return (
            <button
              key={loc}
              ref={(el) => {
                localeTabRefs.current[index] = el
              }}
              id={`${baseId}-locale-tab-${loc}`}
              type="button"
              role="tab"
              data-content-locale-tab={loc}
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onActiveContentLocaleChange(loc)}
              onKeyDown={(e) => handleLocaleTabKeyDown(e, index)}
              className={cn(
                'ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 px-3.5 py-2 type-body-strong whitespace-nowrap',
                isSelected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
              )}
            >
              {getLocalizedSiteLocaleName(loc, locale)}
            </button>
          )
        })}
      </div>

      <div id={activePanelId} role="tabpanel" aria-labelledby={activeTabId} className="min-w-0">
        <form noValidate aria-labelledby={formHeadingId} onSubmit={handleSubmit} className="flex flex-col gap-4">
          {schema.fields.map((field) => {
            const controlId = `${baseId}-field-${field.key}`
            const hintId = `${controlId}-hint`
            const errorId = `${controlId}-error`
            const { inputValue, errorMessage, boundFactId, boundEntry } = resolveFieldDisplayAndError(field)
            const hasError = errorMessage !== null
            const hintText = field.hint?.[locale]
            const describedBy = hasError ? errorId : hintText ? hintId : undefined
            const supportsFactBinding = field.kind === 'fact' || field.kind === 'text-or-fact'
            const isPickerOpen = openPickerFieldKey === field.key
            const boundUsable = boundEntry ? isFactBindable(boundEntry, utcToday) : false
            const boundPreviewValue = boundEntry && boundUsable ? formatConfirmedFactForLocale(boundEntry, activeContentLocale) : null

            return (
              <div key={field.key} data-block-field={field.key} className="flex min-w-0 flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={controlId} className="type-body-strong text-ink">
                    {field.label[locale]}
                    {field.required ? (
                      <span aria-hidden="true" className="ms-1 text-danger">
                        *
                      </span>
                    ) : null}
                  </label>
                  {supportsFactBinding ? (
                    <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                      {field.factCategory === 'certificate' ? copy.panel.factCategoryCertificate : copy.panel.factCategoryMetric}
                    </span>
                  ) : null}
                </div>

                {hintText && !hasError ? (
                  <p id={hintId} className="type-caption text-ink-muted">
                    {hintText}
                  </p>
                ) : null}

                {boundFactId ? (
                  <div
                    data-bound-fact-field={field.key}
                    data-bound-fact-id={boundFactId}
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2',
                      boundUsable ? 'border-ok/30 bg-ok-soft' : 'border-danger/30 bg-danger-soft',
                    )}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="type-caption text-ink-muted">
                        {copy.panel.boundFactPrefix}
                        {boundEntry ? boundEntry.label[locale] : copy.preview.unconfirmedFactBadge}
                      </span>
                      <span className="type-body-strong text-ink">
                        {boundUsable ? (boundPreviewValue ?? copy.preview.missingTranslationBadge) : copy.preview.unconfirmedFactBadge}
                      </span>
                    </div>
                  </div>
                ) : null}

                {field.multiline ? (
                  <textarea
                    ref={(el) => {
                      fieldControlRefs.current[field.key] = el
                    }}
                    id={controlId}
                    name={field.key}
                    data-field-input={field.key}
                    lang={activeContentLocale}
                    dir={contentDir}
                    required={field.required}
                    value={inputValue}
                    onChange={(e) => handleTextInput(field, e.target.value)}
                    aria-invalid={hasError ? 'true' : 'false'}
                    aria-describedby={describedBy}
                    rows={3}
                    className={cn(
                      'ui-interactive min-h-11 w-full resize-y rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink text-start placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand',
                      hasError ? 'border-danger' : 'border-line',
                    )}
                  />
                ) : (
                  <input
                    ref={(el) => {
                      fieldControlRefs.current[field.key] = el
                    }}
                    id={controlId}
                    name={field.key}
                    type="text"
                    data-field-input={field.key}
                    lang={activeContentLocale}
                    dir={contentDir}
                    required={field.required && !boundFactId}
                    value={inputValue}
                    placeholder={
                      field.kind === 'fact' ? copy.panel.factInputPlaceholder : field.kind === 'text-or-fact' ? copy.panel.textOrFactPlaceholder : undefined
                    }
                    onChange={(e) => handleTextInput(field, e.target.value)}
                    aria-invalid={hasError ? 'true' : 'false'}
                    aria-describedby={describedBy}
                    className={cn(
                      'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink text-start placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand',
                      hasError ? 'border-danger' : 'border-line',
                    )}
                  />
                )}

                {hasError ? (
                  <p id={errorId} role="alert" data-field-error={field.key} className="type-caption text-danger">
                    {errorMessage}
                  </p>
                ) : null}

                {supportsFactBinding ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-open-fact-picker={field.key}
                      aria-expanded={isPickerOpen}
                      onClick={() => setOpenPickerFieldKey((prev) => (prev === field.key ? null : field.key))}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body-strong text-ink hover:bg-surface-hover"
                    >
                      {isPickerOpen ? copy.panel.closeFactPicker : boundFactId ? copy.panel.changeBoundFact : copy.panel.openFactPicker}
                    </button>
                  </div>
                ) : null}

                {supportsFactBinding && isPickerOpen ? (
                  <div data-fact-picker-for={field.key} className="pt-1">
                    <FactBindingPicker
                      locale={locale}
                      facts={facts}
                      utcToday={utcToday}
                      selectedFactId={boundFactId}
                      categoryFilter={field.factCategory}
                      previewLocale={activeContentLocale}
                      onBindFact={(ref) => handleBindFact(field, ref)}
                      factReviewHref={factReviewHref}
                    />
                  </div>
                ) : null}
              </div>
            )
          })}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
            {savedFeedback && !isDirty ? (
              <p role="status" className="type-caption text-ok">
                {copy.panel.savedStatus}
              </p>
            ) : (
              <span />
            )}
            <button
              type="submit"
              data-save-block-props
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-brand bg-brand px-4 py-2 type-body-strong text-on-brand hover:bg-brand-strong"
            >
              {copy.panel.saveProps}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}
