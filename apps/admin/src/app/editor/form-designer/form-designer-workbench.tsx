'use client'

import type { SiteLocale } from '@platform/core'
import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SkeletonCard } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import {
  type AdminUiLocale,
  BUYER_FORM_LOCALES,
  type BuyerFormLocale,
  buildCompiledBuyerFormFields,
  buildInquiryFieldsSavePayload,
  type DesignerFieldKey,
  type FieldValidationIssue,
  FORM_DESIGNER_API_ENDPOINTS,
  type FormDesignerLoadStatus,
  type FormDesignerSiteSummary,
  INQUIRY_FIELD_VISIBILITIES,
  type InquiryDesignerField,
  type InquiryFieldVisibility,
  normalizeInquiryFieldsLoadResponse,
  normalizeInquiryFieldsSaveResponse,
  redactRawUuids,
  setInquiryFieldVisibility,
  updateInquiryFieldLabel,
  validateInquiryFormDesignerDraft,
} from './form-designer-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface FormDesignerWorkbenchProps {
  readonly locale: AdminUiLocale
  readonly siteId: string | null
  readonly siteSummary: FormDesignerSiteSummary
  readonly initialReadOnly?: boolean
  readonly autoFetch?: boolean
  /** A language the site has enabled; the read route refuses any other. Defaults to the UI language. */
  readonly contentLocale?: SiteLocale
  /** Set when the designer was opened from the publish check page. */
  readonly returnHref?: string
}

type SaveUiState = 'idle' | 'saving' | 'saved' | 'validation_error' | 'save_error' | 'unconnected_save' | 'forbidden'

function areFieldsEqual(left: readonly InquiryDesignerField[], right: readonly InquiryDesignerField[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const a = left[i]
    const b = right[i]
    if (!a || !b) return false
    if (a.key !== b.key || a.visibility !== b.visibility) return false
    if (a.labels.en !== b.labels.en || a.labels['zh-CN'] !== b.labels['zh-CN'] || a.labels['zh-TW'] !== b.labels['zh-TW']) {
      return false
    }
  }
  return true
}

function findIssueForFieldLocale(
  issues: readonly FieldValidationIssue[],
  fieldKey: DesignerFieldKey,
  locale: BuyerFormLocale,
): FieldValidationIssue | undefined {
  return issues.find((issue) => issue.fieldKey === fieldKey && issue.locale === locale)
}

export function FormDesignerWorkbench({
  locale,
  siteId,
  siteSummary,
  initialReadOnly = false,
  autoFetch = true,
  contentLocale,
  returnHref,
}: FormDesignerWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const designerHeadingId = useId()
  const previewHeadingId = useId()

  const canConnectSite = Boolean(siteId && siteSummary.hasSite)
  const [loadStatus, setLoadStatus] = useState<FormDesignerLoadStatus | 'loading'>(() => (!canConnectSite ? 'unconnected' : autoFetch ? 'loading' : 'ready'))
  const [canEdit, setCanEdit] = useState<boolean>(!initialReadOnly)
  const [baselineFields, setBaselineFields] = useState<readonly InquiryDesignerField[]>([])
  const [draftFields, setDraftFields] = useState<readonly InquiryDesignerField[]>([])
  const [updatedAtIso, setUpdatedAtIso] = useState<string | null>(null)
  const [receiptRef, setReceiptRef] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveUiState>('idle')
  const [saveErrorDetail, setSaveErrorDetail] = useState<string | null>(null)
  const [previewLocale, setPreviewLocale] = useState<BuyerFormLocale>(locale === 'en' ? 'en' : 'zh-CN')
  const [reloadNonce, setReloadNonce] = useState<number>(0)

  const saveInFlightRef = useRef<boolean>(false)

  useEffect(() => {
    if (!canConnectSite || !siteId) {
      setLoadStatus('unconnected')
      setBaselineFields([])
      setDraftFields([])
      return
    }
    if (!autoFetch && reloadNonce === 0) return

    const controller = new AbortController()
    setLoadStatus('loading')

    const endpoint = FORM_DESIGNER_API_ENDPOINTS.getInquiryFormFields(siteId, contentLocale ?? (locale === 'en' ? 'en' : 'zh-CN'))
    void (async () => {
      try {
        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: controller.signal,
        })
        let payload: unknown = null
        try {
          payload = await res.json()
        } catch {
          payload = null
        }
        if (controller.signal.aborted) return

        const snapshot = normalizeInquiryFieldsLoadResponse(res.status, payload)
        setLoadStatus(snapshot.status)
        setCanEdit(!initialReadOnly && snapshot.canEdit)
        setBaselineFields(snapshot.fields)
        setDraftFields(snapshot.fields)
        setUpdatedAtIso(snapshot.updatedAtIso)
        setSaveState(snapshot.status === 'forbidden' ? 'forbidden' : 'idle')
        setSaveErrorDetail(null)
      } catch {
        if (controller.signal.aborted) return
        setLoadStatus('load_error')
      }
    })()

    return () => {
      controller.abort()
    }
  }, [autoFetch, canConnectSite, contentLocale, initialReadOnly, locale, reloadNonce, siteId])

  const isReadOnly = initialReadOnly || !canEdit || loadStatus === 'forbidden' || saveState === 'forbidden'
  const validation = validateInquiryFormDesignerDraft(draftFields)
  const compiledPreviewFields = buildCompiledBuyerFormFields(draftFields, previewLocale)
  const hiddenCount = draftFields.filter((f) => f.key !== 'email' && f.visibility === 'hidden').length
  const isDirty = !areFieldsEqual(baselineFields, draftFields)

  const handleVisibilityChange = useCallback(
    (fieldKey: DesignerFieldKey, nextVisibility: InquiryFieldVisibility) => {
      if (isReadOnly || saveInFlightRef.current) return
      setDraftFields((current) => {
        const transition = setInquiryFieldVisibility(current, fieldKey, nextVisibility)
        return transition.fields
      })
      setSaveState((prev) => (prev === 'saved' || prev === 'save_error' || prev === 'validation_error' ? 'idle' : prev))
    },
    [isReadOnly],
  )

  const handleLabelChange = useCallback(
    (fieldKey: DesignerFieldKey, targetLocale: BuyerFormLocale, nextValue: string) => {
      if (isReadOnly || saveInFlightRef.current) return
      setDraftFields((current) => updateInquiryFieldLabel(current, fieldKey, targetLocale, nextValue))
      setSaveState((prev) => (prev === 'saved' || prev === 'save_error' || prev === 'validation_error' ? 'idle' : prev))
    },
    [isReadOnly],
  )

  const handleResetDraft = useCallback(() => {
    if (isReadOnly || saveInFlightRef.current) return
    setDraftFields(baselineFields)
    setSaveState('idle')
    setSaveErrorDetail(null)
  }, [baselineFields, isReadOnly])

  const handleSave = useCallback(async () => {
    if (isReadOnly || !siteId || saveInFlightRef.current) return

    const currentCheck = validateInquiryFormDesignerDraft(draftFields)
    if (!currentCheck.canSave) {
      setSaveState('validation_error')
      const firstIssue = currentCheck.issues[0]
      if (firstIssue?.locale) {
        const el = document.querySelector<HTMLInputElement>(`input[data-label-input="${firstIssue.fieldKey}:${firstIssue.locale}"]`)
        el?.focus()
      }
      return
    }

    saveInFlightRef.current = true
    setSaveState('saving')
    setSaveErrorDetail(null)

    const snapshotToSubmit = draftFields
    const bodyPayload = buildInquiryFieldsSavePayload(snapshotToSubmit, updatedAtIso)

    try {
      const res = await fetch(FORM_DESIGNER_API_ENDPOINTS.putInquiryFormFields(siteId), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      })

      let responseJson: unknown = null
      try {
        responseJson = await res.json()
      } catch {
        responseJson = null
      }

      const outcome = normalizeInquiryFieldsSaveResponse(res.status, responseJson, snapshotToSubmit)
      if (outcome.status === 'saved') {
        setBaselineFields(outcome.fields)
        setDraftFields(outcome.fields)
        if (outcome.updatedAtIso) {
          setUpdatedAtIso(outcome.updatedAtIso)
        }
        setReceiptRef(outcome.receiptRef)
        setSaveState('saved')
      } else if (outcome.status === 'forbidden') {
        setCanEdit(false)
        setSaveState('forbidden')
        setSaveErrorDetail(outcome.errorDetail)
      } else if (outcome.status === 'unconnected') {
        setSaveState('unconnected_save')
        setSaveErrorDetail(outcome.errorDetail)
      } else if (outcome.status === 'validation_error') {
        setSaveState('validation_error')
        setSaveErrorDetail(outcome.errorDetail)
      } else {
        setSaveState('save_error')
        setSaveErrorDetail(outcome.errorDetail)
      }
    } catch {
      setSaveState('save_error')
      setSaveErrorDetail(null)
    } finally {
      saveInFlightRef.current = false
    }
  }, [draftFields, isReadOnly, siteId, updatedAtIso])

  if (loadStatus === 'loading') {
    return (
      <section data-load-status="loading" role="status" aria-busy="true" className="min-w-0 space-y-4">
        <p className="type-body text-ink-muted">{copy.loadStates.loading}</p>
        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24.375rem)]">
          <SkeletonCard lines={5} label={copy.loadStates.loading} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={5} label={copy.loadStates.loading} className="min-w-0 motion-reduce:animate-none" />
        </div>
      </section>
    )
  }

  if (loadStatus === 'unconnected') {
    return (
      <section
        data-load-status="unconnected"
        role="status"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
          <h2 className="type-h2 text-ink">{copy.loadStates.unconnectedTitle}</h2>
          <p className="type-body text-ink-muted">{copy.loadStates.unconnectedBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/editor" className="min-h-11">
              {copy.nav.backToEditor}
            </Link>
          </Button>
        </div>
      </section>
    )
  }

  if (loadStatus === 'unauthenticated') {
    return (
      <section
        data-load-status="unauthenticated"
        role="alert"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
          <h2 className="type-h2 text-ink">{copy.loadStates.unauthenticatedTitle}</h2>
          <p className="type-body text-ink-muted">{copy.loadStates.unauthenticatedBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="default" className="ui-press-primary min-h-11">
            <Link href="/login" className="min-h-11">
              {copy.loadStates.signInAction}
            </Link>
          </Button>
        </div>
      </section>
    )
  }

  if (loadStatus === 'load_error') {
    return (
      <section
        data-load-status="load_error"
        role="alert"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
            <h2 className="type-h2 text-ink">{copy.loadStates.loadErrorTitle}</h2>
            <p className="type-body text-ink-muted">{copy.loadStates.loadErrorBody}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="default" data-action="retry-load" onClick={() => setReloadNonce((n) => n + 1)} className="ui-press-primary min-h-11">
            {copy.loadStates.retryLoad}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <div data-workbench="form-designer" className="min-w-0 space-y-6">
      {/* 脱敏工作区与站点范围信息栏 */}
      <section className="grid min-w-0 grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
          <p className="type-caption text-ink-subtle">{copy.scopeBar.workspaceLabel}</p>
          <p className="font-mono text-sm font-medium text-ink">{siteSummary.workspaceShortRef}</p>
        </div>
        <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
          <p className="type-caption text-ink-subtle">{copy.scopeBar.siteLabel}</p>
          <p className="font-mono text-sm font-medium text-ink">{siteSummary.siteShortRef || copy.scopeBar.noSiteRef}</p>
        </div>
        <div className="min-w-0 space-y-0.5">
          <p className="type-caption text-ink-subtle">{copy.scopeBar.compiledCountLabel}</p>
          <p className="text-sm font-semibold tabular-nums text-ink">
            {compiledPreviewFields.length}
            <span className="ml-2 text-xs font-normal text-ink-muted">
              ({copy.scopeBar.hiddenCountLabel}: {hiddenCount})
            </span>
          </p>
        </div>
        <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
          <p className="type-caption text-ink-subtle">{copy.scopeBar.updatedAtLabel}</p>
          <p className="text-sm text-ink-muted">{updatedAtIso ?? copy.scopeBar.notSavedYet}</p>
        </div>
      </section>

      {/* 403 只读角色权限说明横幅 */}
      {isReadOnly ? (
        <section data-readonly-notice="true" role="status" className="min-w-0 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="text-xs font-semibold uppercase tracking-wide text-warn">{copy.permissions.readOnlyBadge}</p>
            <h2 className="text-base font-semibold text-ink">{copy.permissions.readOnlyTitle}</h2>
            <p className="text-sm text-ink-muted">{copy.permissions.readOnlyBody}</p>
          </div>
        </section>
      ) : null}

      {/* 保存三态反馈横幅 */}
      {saveState === 'saving' ? (
        <section
          data-save-status="saving"
          role="status"
          className="flex min-w-0 items-center gap-2.5 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-sm text-ink"
        >
          <Icon name="clock" size={18} className="shrink-0 text-info" />
          <p className="min-w-0 [overflow-wrap:anywhere]">{copy.saveFeedback.savingNotice}</p>
        </section>
      ) : null}

      {saveState === 'saved' ? (
        <section data-save-status="saved" role="status" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
          <div className="flex items-start gap-2.5">
            <Icon name="check" size={18} className="mt-0.5 shrink-0 text-ok" />
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 className="text-sm font-semibold text-ink">{copy.saveFeedback.savedTitle}</h2>
              <p className="text-sm text-ink-muted">{copy.saveFeedback.savedRepublishHint}</p>
              {receiptRef ? (
                <p className="font-mono text-xs text-ink-subtle">
                  {copy.saveFeedback.receiptRefLabel}: {receiptRef}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {returnHref ? (
              <Button asChild className="min-h-11">
                <Link href={returnHref} className="min-h-11">
                  {copy.nav.backToPreflight}
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" className="ui-press-outline min-h-11 bg-surface">
              <Link href="/site/releases" className="min-h-11">
                {copy.nav.openReleases}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {saveState === 'validation_error' ? (
        <section
          data-save-status="validation_error"
          role="alert"
          className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 [overflow-wrap:anywhere]"
        >
          <div className="flex items-start gap-2.5">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0 text-danger" />
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-sm font-semibold text-ink">{copy.saveFeedback.validationErrorTitle}</h2>
              <p className="text-sm text-ink-muted">{copy.saveFeedback.validationErrorBody}</p>
              {saveErrorDetail ? <p className="text-xs text-danger">{redactRawUuids(saveErrorDetail)}</p> : null}
            </div>
          </div>
        </section>
      ) : null}

      {saveState === 'save_error' ? (
        <section
          data-save-status="save_error"
          role="alert"
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5 [overflow-wrap:anywhere]">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0 text-danger" />
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-sm font-semibold text-ink">{copy.saveFeedback.saveErrorTitle}</h2>
              <p className="text-sm text-ink-muted">{copy.saveFeedback.saveErrorBody}</p>
              {saveErrorDetail ? <p className="text-xs text-danger">{redactRawUuids(saveErrorDetail)}</p> : null}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="retry-save"
            onClick={() => void handleSave()}
            disabled={isReadOnly}
            className="ui-press-outline min-h-11 bg-surface"
          >
            {copy.actions.retrySave}
          </Button>
        </section>
      ) : null}

      {saveState === 'unconnected_save' ? (
        <section
          data-save-status="unconnected"
          role="status"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 text-sm text-ink-muted [overflow-wrap:anywhere]"
        >
          {copy.saveFeedback.unconnectedSaveBody}
        </section>
      ) : null}

      {/* 主工作区双栏：左侧字段与三语标签设计器 + 右侧 390px 买家实时预览 */}
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24.375rem)]">
        <section
          aria-labelledby={designerHeadingId}
          data-designer-fields="true"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
            <div className="min-w-[min(100%,16rem)] flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 id={designerHeadingId} className="type-h2 text-ink">
                {copy.designer.sectionTitle}
              </h2>
              <p className="type-caption text-ink-muted">{copy.designer.sectionHint}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                data-action="reset-draft"
                onClick={handleResetDraft}
                disabled={!isDirty || isReadOnly || saveState === 'saving'}
                className="ui-press-outline min-h-11"
              >
                {copy.actions.resetDraft}
              </Button>
              <Button
                type="button"
                variant="default"
                data-action="save-fields"
                onClick={() => void handleSave()}
                disabled={isReadOnly || saveState === 'saving'}
                aria-busy={saveState === 'saving' ? 'true' : undefined}
                className="ui-press-primary min-h-11"
              >
                {saveState === 'saving' ? copy.actions.saving : copy.actions.save}
              </Button>
            </div>
          </div>

          {draftFields.length === 0 ? null : (
            <div className="min-w-0 space-y-4">
              {draftFields.map((field) => {
                const fieldMeta = copy.designer.fields[field.key]
                // The buyer form always asks for a name and a message, like the email address.
                const alwaysRequired = field.lockedRequired || field.key === 'name' || field.key === 'message'
                const isHidden = !alwaysRequired && field.visibility === 'hidden'

                return (
                  <article
                    key={field.key}
                    data-field-card={field.key}
                    className={cn(
                      'min-w-0 space-y-4 rounded-[var(--radius-card)] border p-4',
                      isHidden ? 'border-line bg-surface-muted/60' : 'border-line bg-surface',
                    )}
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-ink">{fieldMeta.title}</h3>
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-subtle">{field.key}</span>
                          {field.lockedRequired ? (
                            <span
                              data-email-locked-badge="true"
                              className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand"
                            >
                              <Icon name="mail" size={12} />
                              {copy.designer.emailLockedBadge}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-ink-muted">{fieldMeta.description}</p>
                        {field.lockedRequired ? <p className="text-xs text-brand">{copy.designer.emailLockedHint}</p> : null}
                        {alwaysRequired && !field.lockedRequired ? <p className="text-xs text-brand">{copy.designer.fixedFieldHint}</p> : null}
                      </div>

                      <fieldset className="min-w-0 shrink-0">
                        <legend className="sr-only">
                          {fieldMeta.title} · {copy.designer.visibilityGroupLabel}
                        </legend>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {INQUIRY_FIELD_VISIBILITIES.filter((mode) => mode !== 'required' || field.key !== 'attachment').map((mode) => {
                            const active = (alwaysRequired ? 'required' : field.visibility) === mode
                            const modeDisabled = isReadOnly || saveState === 'saving' || (alwaysRequired && mode !== 'required')

                            return (
                              <Button
                                key={mode}
                                type="button"
                                size="sm"
                                variant={active ? 'default' : 'outline'}
                                data-visibility-option={`${field.key}:${mode}`}
                                aria-pressed={active}
                                disabled={modeDisabled}
                                onClick={() => handleVisibilityChange(field.key, mode)}
                                className="min-h-11"
                              >
                                {copy.designer.modes[mode]}
                              </Button>
                            )
                          })}
                        </div>
                      </fieldset>
                    </div>

                    {isHidden ? (
                      <p className="text-xs text-ink-subtle [overflow-wrap:anywhere]">
                        {field.key === 'attachment' ? copy.designer.hiddenFilesHint : copy.designer.hiddenCollapsedHint}
                      </p>
                    ) : (
                      <div className="grid min-w-0 grid-cols-1 gap-3 border-t border-line pt-3 md:grid-cols-3">
                        {BUYER_FORM_LOCALES.map((targetLocale) => {
                          const issue = findIssueForFieldLocale(validation.issues, field.key, targetLocale)
                          const errorMessage = issue
                            ? issue.code === 'LABEL_UNSAFE_TEXT'
                              ? copy.trilingual.errors.unsafe
                              : copy.trilingual.errors.required
                            : undefined

                          return (
                            <Input
                              key={targetLocale}
                              id={`designer-${field.key}-label-${targetLocale}`}
                              data-label-input={`${field.key}:${targetLocale}`}
                              label={copy.trilingual.labelFor[targetLocale]}
                              placeholder={copy.trilingual.placeholderFor[targetLocale]}
                              value={field.labels[targetLocale]}
                              maxLength={80}
                              disabled={isReadOnly || saveState === 'saving'}
                              error={errorMessage}
                              onChange={(event) => handleLabelChange(field.key, targetLocale, event.currentTarget.value)}
                              className="min-h-11"
                            />
                          )
                        })}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>

        {/* 右侧 390px 买家表单实时预览专栏 */}
        <aside
          data-buyer-preview="390"
          aria-labelledby={previewHeadingId}
          className="w-full min-w-0 max-w-[24.375rem] space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] lg:sticky lg:top-6"
        >
          <div className="min-w-0 space-y-2 border-b border-line pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={previewHeadingId} className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {copy.preview.panelTitle}
              </h2>
              <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.preview.viewportBadge}</span>
            </div>
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.preview.panelSubtitle}</p>

            <fieldset className="min-w-0 pt-1">
              <legend className="sr-only">{copy.preview.localeGroupLabel}</legend>
              <div className="flex flex-wrap items-center gap-1.5">
                {BUYER_FORM_LOCALES.map((lang) => {
                  const selected = previewLocale === lang
                  return (
                    <Button
                      key={lang}
                      type="button"
                      size="sm"
                      variant={selected ? 'default' : 'outline'}
                      data-preview-locale={lang}
                      aria-pressed={selected}
                      onClick={() => setPreviewLocale(lang)}
                      className="min-h-11"
                    >
                      {copy.preview.localeOptions[lang]}
                    </Button>
                  )
                })}
              </div>
            </fieldset>
          </div>

          {/* 390px 买家视口仿真表单壳 */}
          <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <h3 className="text-base font-semibold text-ink">{copy.preview.buyerCardTitle[previewLocale]}</h3>
              <p className="text-xs text-ink-muted">{copy.preview.buyerCardSubtitle[previewLocale]}</p>
              <p className="text-xs text-ink-subtle">{copy.preview.requiredLegend[previewLocale]}</p>
            </div>

            <div className="min-w-0 space-y-3">
              {compiledPreviewFields.map((compiledField) => {
                const controlId = `buyer-preview-${compiledField.key}`
                const placeholder = copy.preview.samplePlaceholders[compiledField.key]

                return (
                  <div
                    key={compiledField.key}
                    data-preview-field={compiledField.key}
                    data-preview-required={compiledField.required ? 'true' : 'false'}
                    className="min-w-0 space-y-1.5"
                  >
                    <label
                      htmlFor={controlId}
                      className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-sm font-medium text-ink [overflow-wrap:anywhere]"
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {compiledField.activeLabel}
                        {compiledField.required ? (
                          <span data-preview-asterisk={compiledField.key} aria-hidden="true" className="ml-1 font-semibold text-danger">
                            *
                          </span>
                        ) : null}
                      </span>
                      {!compiledField.required ? <span className="text-xs font-normal text-ink-subtle">{copy.preview.optionalTag[previewLocale]}</span> : null}
                    </label>

                    {compiledField.inputKind === 'textarea' ? (
                      <textarea
                        id={controlId}
                        rows={3}
                        readOnly
                        required={compiledField.required}
                        placeholder={placeholder}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                      />
                    ) : (
                      <input
                        id={controlId}
                        type={compiledField.inputKind}
                        disabled={compiledField.inputKind === 'file'}
                        readOnly
                        required={compiledField.required}
                        placeholder={placeholder}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                      />
                    )}
                  </div>
                )
              })}
            </div>

            <Button type="button" variant="default" disabled className="min-h-11 w-full">
              {copy.preview.submitButton[previewLocale]}
            </Button>
          </div>
        </aside>
      </div>
    </div>
  )
}
