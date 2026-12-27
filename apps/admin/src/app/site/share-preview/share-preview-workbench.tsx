'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { RevokePreviewDialog } from './revoke-preview-dialog'
import {
  extractPreviewLinksFromPayload,
  formatUtcTimestamp,
  MAX_WEEKLY_RECIPIENTS,
  normalizePreviewLinkRecord,
  normalizeWeeklyConfigFromPayload,
  PREVIEW_EXPIRY_PRESETS,
  PREVIEW_TARGET_SCOPES,
  type PreviewExpiryPreset,
  type PreviewLinkRecord,
  type PreviewTargetScope,
  presetToDurationHours,
  resolveWeeklyTestSendOutcome,
  SHARE_PREVIEW_API_ENDPOINTS,
  type SharePreviewWorkspaceSummary,
  toShortRef,
  validateAndAddRecipients,
  WEEKLY_REPORT_LOCALES,
  type WeeklyReportConfigState,
  type WeeklyReportLocale,
  type WeeklyTestSendOutcome,
} from './share-preview-model'

export interface SharePreviewWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary: SharePreviewWorkspaceSummary
  readonly siteId?: string
  readonly initialLinks?: readonly PreviewLinkRecord[]
  readonly initialWeeklyConfig?: WeeklyReportConfigState
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
  readonly copyText?: (text: string) => Promise<void>
  readonly canPreview?: boolean
  readonly canWeekly?: boolean
}

type RecipientErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'DUPLICATE' | 'LIMIT_EXCEEDED' | 'REQUIRE_FOR_TEST'

export function SharePreviewWorkbench({
  locale,
  workspaceSummary,
  siteId,
  initialLinks,
  initialWeeklyConfig,
  autoFetch = false,
  canPreview = true,
  canWeekly = true,
  viewportMode = 'auto',
  nowMs,
  copyText,
}: SharePreviewWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const noteInputId = useId()
  const noteHintId = useId()
  const recipientInputId = useId()
  const recipientHintId = useId()
  const recipientErrorId = useId()

  // 仅在内存 ref 中持有原始站点标识供后端路径拼接，绝不渲染到任何 DOM 文本或属性
  const siteIdRef = useRef<string>(siteId?.trim() || workspaceSummary.defaultSiteKey)
  useEffect(() => {
    if (siteId?.trim()) {
      siteIdRef.current = siteId.trim()
    }
  }, [siteId])

  const siteBadgeRef = siteId?.trim() ? toShortRef(siteId.trim(), 'SIT') : workspaceSummary.siteDisplayRef

  const creatingLinkRef = useRef(false)
  const revokingLinkRef = useRef(false)
  const weeklyBusyRef = useRef(false)
  const lastCopyAnnouncedRef = useRef('')

  const [activeScopeKey, setActiveScopeKey] = useState<string>(workspaceSummary.scopeKey)
  const [readOnlyLocked, setReadOnlyLocked] = useState<boolean>(workspaceSummary.readOnly)

  // 限时预览分享链接状态
  const [links, setLinks] = useState<readonly PreviewLinkRecord[]>(initialLinks ?? [])
  const [targetScope, setTargetScope] = useState<PreviewTargetScope>('draft')
  const [expiryPreset, setExpiryPreset] = useState<PreviewExpiryPreset>('24h')
  const [previewNote, setPreviewNote] = useState('')
  const [creatingLink, setCreatingLink] = useState(false)
  const [previewError, setPreviewError] = useState(false)
  const [needsPublish, setNeedsPublish] = useState(false)
  const [previewStorageUnconnected, setPreviewStorageUnconnected] = useState(false)

  // 复制回执无障碍播报状态
  const [copiedLinkRef, setCopiedLinkRef] = useState<string | null>(null)
  const [copyAnnouncement, setCopyAnnouncement] = useState('')

  // 原生 <dialog> 吊销状态
  const [revokeTarget, setRevokeTarget] = useState<PreviewLinkRecord | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState(false)

  // 经营周报收件人与发送状态
  const [weeklyEnabled, setWeeklyEnabled] = useState<boolean>(initialWeeklyConfig?.enabled ?? true)
  const [reportLocale, setReportLocale] = useState<WeeklyReportLocale>(initialWeeklyConfig?.reportLocale ?? locale)
  const [recipients, setRecipients] = useState<readonly string[]>(initialWeeklyConfig?.recipients ?? [])
  const [recipientInput, setRecipientInput] = useState('')
  const [recipientErrorCode, setRecipientErrorCode] = useState<RecipientErrorCode | null>(null)

  const [weeklyActionInFlight, setWeeklyActionInFlight] = useState<'save' | 'send-test' | null>(null)
  const [lastFailedWeeklyAction, setLastFailedWeeklyAction] = useState<'save' | 'send-test' | null>(null)
  const [weeklyError, setWeeklyError] = useState(false)
  const [notMemberError, setNotMemberError] = useState(false)
  const [saveReceiptKind, setSaveReceiptKind] = useState<'saved' | 'unconnected' | null>(null)
  const [testSendOutcome, setTestSendOutcome] = useState<Extract<WeeklyTestSendOutcome, { kind: 'sent' | 'unconnected_preview' }> | null>(null)

  // 当工作区或角色作用域切换时，同步重置到新作用域初始状态，防止跨工作区数据残留
  if (activeScopeKey !== workspaceSummary.scopeKey) {
    setActiveScopeKey(workspaceSummary.scopeKey)
    setReadOnlyLocked(workspaceSummary.readOnly)
    setLinks(initialLinks ?? [])
    setTargetScope('draft')
    setExpiryPreset('24h')
    setPreviewNote('')
    setPreviewError(false)
    setPreviewStorageUnconnected(false)
    setCopiedLinkRef(null)
    setCopyAnnouncement('')
    setRevokeTarget(null)
    setRevokeError(false)
    setWeeklyEnabled(initialWeeklyConfig?.enabled ?? true)
    setReportLocale(initialWeeklyConfig?.reportLocale ?? locale)
    setRecipients(initialWeeklyConfig?.recipients ?? [])
    setRecipientInput('')
    setRecipientErrorCode(null)
    setWeeklyError(false)
    setLastFailedWeeklyAction(null)
    setSaveReceiptKind(null)
    setTestSendOutcome(null)
  }

  const resolveNowMs = useCallback(() => nowMs ?? Date.now(), [nowMs])

  useEffect(() => {
    if (!autoFetch) return
    let cancelled = false

    const hydrateInitialData = async () => {
      const snapshotNow = resolveNowMs()
      const [linksRes, weeklyRes] = await Promise.allSettled([
        fetch(SHARE_PREVIEW_API_ENDPOINTS.previewLinks(siteIdRef.current), { cache: 'no-store' }),
        fetch(SHARE_PREVIEW_API_ENDPOINTS.weeklyReportConfig, { cache: 'no-store' }),
      ])
      if (cancelled) return

      if (linksRes.status === 'fulfilled') {
        const resp = linksRes.value
        if (resp.status === 403) {
          setReadOnlyLocked(true)
        } else if (resp.status === 404 || resp.status === 501) {
          setPreviewStorageUnconnected(true)
        } else if (resp.ok) {
          const payload = await resp.json().catch(() => null)
          if (!cancelled && payload) {
            const parsed = extractPreviewLinksFromPayload(payload, snapshotNow)
            if (parsed.siteId) siteIdRef.current = parsed.siteId
            setLinks(parsed.items)
          }
        }
      }

      if (weeklyRes.status === 'fulfilled') {
        const resp = weeklyRes.value
        if (resp.status === 403) {
          setReadOnlyLocked(true)
        } else if (resp.ok) {
          const payload = await resp.json().catch(() => null)
          if (!cancelled && payload) {
            const normalized = normalizeWeeklyConfigFromPayload(payload, locale)
            setWeeklyEnabled(normalized.enabled)
            setReportLocale(normalized.reportLocale)
            setRecipients(normalized.recipients)
          }
        }
      }
    }

    void hydrateInitialData()
    return () => {
      cancelled = true
    }
  }, [autoFetch, locale, resolveNowMs])

  const handleGenerateLink = async () => {
    if (readOnlyLocked || creatingLinkRef.current) return
    creatingLinkRef.current = true
    setCreatingLink(true)
    setPreviewError(false)
    setNeedsPublish(false)

    try {
      const trimmedNote = previewNote.trim()
      const response = await fetch(SHARE_PREVIEW_API_ENDPOINTS.previewLinks(siteIdRef.current), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetScope,
          expiresIn: expiryPreset,
          durationHours: presetToDurationHours(expiryPreset),
          ...(trimmedNote ? { note: trimmedNote } : {}),
        }),
      })

      if (response.status === 403) {
        setReadOnlyLocked(true)
        return
      }
      if (response.status === 404 || response.status === 501) {
        setPreviewStorageUnconnected(true)
        return
      }
      if (response.status === 412) {
        setNeedsPublish(true)
        return
      }
      if (!response.ok) {
        setPreviewError(true)
        return
      }

      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
      const rawItem = payload && typeof payload === 'object' && 'link' in payload ? payload.link : payload
      const normalized = normalizePreviewLinkRecord(rawItem, resolveNowMs(), links.length)
      if (!normalized) {
        setPreviewError(true)
        return
      }

      setLinks((prev) => [normalized, ...prev.filter((entry) => entry.linkId !== normalized.linkId)])
      setPreviewNote('')
      setPreviewStorageUnconnected(false)
    } catch {
      setPreviewError(true)
    } finally {
      creatingLinkRef.current = false
      setCreatingLink(false)
    }
  }

  const handleCopyLink = async (item: PreviewLinkRecord) => {
    let copiedOk = false
    try {
      if (copyText) {
        await copyText(item.rawShareUrl)
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.rawShareUrl)
      } else {
        throw new Error('Clipboard unavailable')
      }
      copiedOk = true
    } catch {
      copiedOk = false
    }

    const baseMsg = copiedOk ? `${copy.previewPanel.copySuccess} (${item.displayRef})` : copy.previewPanel.copyFailed
    const nextMsg = baseMsg === lastCopyAnnouncedRef.current ? `${baseMsg}\u00A0` : baseMsg
    lastCopyAnnouncedRef.current = nextMsg

    setCopiedLinkRef(copiedOk ? item.displayRef : null)
    setCopyAnnouncement(nextMsg)
  }

  const handleConfirmRevoke = async () => {
    if (readOnlyLocked || revokingLinkRef.current || !revokeTarget) return
    revokingLinkRef.current = true
    setRevoking(true)
    setRevokeError(false)

    try {
      const targetId = revokeTarget.linkId
      const response = await fetch(SHARE_PREVIEW_API_ENDPOINTS.revokePreviewLink(siteIdRef.current, targetId), {
        method: 'DELETE',
      })

      if (response.status === 403) {
        setRevokeTarget(null)
        setReadOnlyLocked(true)
        return
      }
      if (!response.ok) {
        setRevokeError(true)
        return
      }

      setLinks((prev) => prev.filter((item) => item.linkId !== targetId))
      setRevokeTarget(null)
    } catch {
      setRevokeError(true)
    } finally {
      revokingLinkRef.current = false
      setRevoking(false)
    }
  }

  const handleAddRecipient = (event?: FormEvent) => {
    event?.preventDefault()
    if (readOnlyLocked) return
    const result = validateAndAddRecipients(recipients, recipientInput, MAX_WEEKLY_RECIPIENTS)
    if (!result.ok) {
      setRecipientErrorCode(result.reason)
      return
    }
    setRecipients(result.recipients)
    setRecipientInput('')
    setRecipientErrorCode(null)
    setSaveReceiptKind(null)
  }

  const handleRemoveRecipient = (emailToRemove: string) => {
    if (readOnlyLocked) return
    setRecipients((prev) => prev.filter((item) => item !== emailToRemove))
    setRecipientErrorCode(null)
    setSaveReceiptKind(null)
  }

  const handleSaveWeeklyConfig = async () => {
    if (readOnlyLocked || weeklyBusyRef.current) return
    weeklyBusyRef.current = true
    setWeeklyActionInFlight('save')
    setWeeklyError(false)
    setSaveReceiptKind(null)
    setNotMemberError(false)

    try {
      const response = await fetch(SHARE_PREVIEW_API_ENDPOINTS.weeklyReportConfig, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: weeklyEnabled,
          locale: reportLocale,
          recipients,
        }),
      })

      if (response.status === 403) {
        setReadOnlyLocked(true)
        return
      }
      if (response.status === 404 || response.status === 501 || response.status === 503) {
        setSaveReceiptKind('unconnected')
        setLastFailedWeeklyAction(null)
        return
      }
      if (response.status === 422) {
        setNotMemberError(true)
        return
      }
      if (!response.ok) {
        setLastFailedWeeklyAction('save')
        setWeeklyError(true)
        return
      }

      setSaveReceiptKind('saved')
      setLastFailedWeeklyAction(null)
    } catch {
      setLastFailedWeeklyAction('save')
      setWeeklyError(true)
    } finally {
      weeklyBusyRef.current = false
      setWeeklyActionInFlight(null)
    }
  }

  const handleSendTestWeekly = async () => {
    if (readOnlyLocked || weeklyBusyRef.current) return
    if (recipients.length === 0) {
      setRecipientErrorCode('REQUIRE_FOR_TEST')
      return
    }

    weeklyBusyRef.current = true
    setWeeklyActionInFlight('send-test')
    setWeeklyError(false)
    setRecipientErrorCode(null)
    setNotMemberError(false)

    try {
      const response = await fetch(SHARE_PREVIEW_API_ENDPOINTS.weeklyReportSendTest, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: weeklyEnabled,
          locale: reportLocale,
          recipients,
        }),
      })

      if (response.status === 422) {
        setNotMemberError(true)
        setTestSendOutcome(null)
        return
      }
      const payload = await response.json().catch(() => null)
      const outcome = resolveWeeklyTestSendOutcome(response.status, payload)

      if (outcome.kind === 'forbidden') {
        setReadOnlyLocked(true)
        return
      }
      if (outcome.kind === 'retryable_error') {
        setLastFailedWeeklyAction('send-test')
        setWeeklyError(true)
        setTestSendOutcome(null)
        return
      }

      setLastFailedWeeklyAction(null)
      setTestSendOutcome(outcome)
    } catch {
      setLastFailedWeeklyAction('send-test')
      setWeeklyError(true)
      setTestSendOutcome(null)
    } finally {
      weeklyBusyRef.current = false
      setWeeklyActionInFlight(null)
    }
  }

  const resolveRecipientErrorText = (code: RecipientErrorCode | null): string | null => {
    if (!code) return null
    if (code === 'EMPTY') return copy.weeklyPanel.validation.empty
    if (code === 'INVALID_FORMAT') return copy.weeklyPanel.validation.invalidFormat
    if (code === 'DUPLICATE') return copy.weeklyPanel.validation.duplicate
    if (code === 'LIMIT_EXCEEDED') return copy.weeklyPanel.validation.limitExceeded
    return copy.weeklyPanel.validation.requireRecipientForTest
  }

  const recipientErrorText = resolveRecipientErrorText(recipientErrorCode)
  const isForcedMobile = viewportMode === 'mobile'

  return (
    <div data-workbench="share-preview-weekly" data-viewport-mode={viewportMode} className="w-full min-w-0 space-y-6">
      {/* 工作区与站点脱敏短标识摘要栏 */}
      <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="inline-flex min-w-0 items-center gap-2">
          <span className="type-caption text-ink-muted">{copy.workspaceMeta.workspaceLabel}:</span>
          <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption font-medium text-ink">
            {workspaceSummary.workspaceShortRef}
          </span>
        </div>
        <div className="inline-flex min-w-0 items-center gap-2">
          <span className="type-caption text-ink-muted">{copy.workspaceMeta.siteLabel}:</span>
          <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption font-medium text-ink">{siteBadgeRef}</span>
        </div>
        <div className="inline-flex min-w-0 items-center gap-2">
          <span className="type-caption text-ink-muted">{copy.workspaceMeta.operatorLabel}:</span>
          <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption font-medium text-ink">
            {workspaceSummary.operatorShortRef}
          </span>
        </div>
      </div>

      {/* 403 只读角色提示横幅 */}
      {readOnlyLocked ? (
        <section
          data-readonly-banner="true"
          role="status"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 shadow-[var(--shadow-card)]"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={16} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-caption font-medium text-warn">{copy.readOnlyBanner.badge}</p>
            <h2 className="type-h3 text-ink">{copy.readOnlyBanner.title}</h2>
            <p className="type-body text-ink-muted">{copy.readOnlyBanner.description}</p>
          </div>
        </section>
      ) : null}

      <div className={cn('grid min-w-0 grid-cols-1 gap-6', isForcedMobile ? 'grid-cols-1' : 'xl:grid-cols-2')}>
        {/* 面板一：网站限时预览分享链接 */}
        {canPreview ? (
          <section
            data-panel="preview-links"
            className="flex min-w-0 flex-col space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1.5">
              <p className="type-caption font-medium text-brand">{copy.previewPanel.badge}</p>
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.previewPanel.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.previewPanel.description}</p>
            </div>

            {/* 禁止收录与水印安全提示 */}
            <div
              data-preview-security-notice="true"
              className="flex items-start gap-3 rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3.5 py-3"
            >
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-info">
                <Icon name="clock" size={16} />
              </span>
              <p className="min-w-0 flex-1 type-body-strong text-ink [overflow-wrap:anywhere]">{copy.previewPanel.securityNotice}</p>
            </div>

            {/* 生成预览链接配置区 */}
            <div className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <fieldset className="min-w-0 space-y-2">
                <legend className="type-body-strong text-ink">{copy.previewPanel.scopeLabel}</legend>
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  {PREVIEW_TARGET_SCOPES.map((scope) => {
                    const active = targetScope === scope
                    return (
                      <Button
                        key={scope}
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        data-target-scope={scope}
                        aria-pressed={active ? 'true' : 'false'}
                        disabled={readOnlyLocked || creatingLink}
                        onClick={() => setTargetScope(scope)}
                        className="min-h-11 w-full justify-center"
                      >
                        {copy.previewPanel.scopes[scope]}
                      </Button>
                    )
                  })}
                </div>
              </fieldset>

              <fieldset className="min-w-0 space-y-2">
                <legend className="type-body-strong text-ink">{copy.previewPanel.expiryLabel}</legend>
                <div className="grid min-w-0 grid-cols-3 gap-2">
                  {PREVIEW_EXPIRY_PRESETS.map((preset) => {
                    const active = expiryPreset === preset
                    return (
                      <Button
                        key={preset}
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        data-expiry-preset={preset}
                        aria-pressed={active ? 'true' : 'false'}
                        disabled={readOnlyLocked || creatingLink}
                        onClick={() => setExpiryPreset(preset)}
                        className="min-h-11 w-full justify-center"
                      >
                        {copy.previewPanel.presets[preset]}
                      </Button>
                    )
                  })}
                </div>
              </fieldset>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={noteInputId} className="block type-body-strong text-ink">
                  {copy.previewPanel.noteLabel}
                </label>
                <input
                  id={noteInputId}
                  data-field="preview-note"
                  type="text"
                  autoComplete="off"
                  maxLength={120}
                  disabled={readOnlyLocked || creatingLink}
                  value={previewNote}
                  onChange={(event) => setPreviewNote(event.target.value)}
                  placeholder={copy.previewPanel.notePlaceholder}
                  aria-describedby={noteHintId}
                  className="ui-interactive block min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 type-body text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-50"
                />
                <p id={noteHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.previewPanel.noteHint}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Button
                  type="button"
                  variant="default"
                  data-action="generate-preview-link"
                  disabled={readOnlyLocked || creatingLink}
                  aria-busy={creatingLink ? 'true' : undefined}
                  onClick={() => void handleGenerateLink()}
                  className="min-h-11"
                >
                  {creatingLink ? copy.previewPanel.generatingButton : copy.previewPanel.generateButton}
                </Button>

                {/* 常驻 aria-live="polite" 复制回执播报区（置于按钮之外） */}
                <p
                  data-copy-live-region="true"
                  role="status"
                  aria-live="polite"
                  className={cn('min-w-0 type-caption font-medium [overflow-wrap:anywhere]', copyAnnouncement ? 'text-ok' : 'sr-only')}
                >
                  {copyAnnouncement}
                </p>
              </div>

              {needsPublish && targetScope === 'published' ? (
                <p role="alert" className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-caption [overflow-wrap:anywhere]">
                  {copy.previewPanel.needsPublishHint}
                </p>
              ) : null}

              {previewError ? (
                <div
                  role="alert"
                  data-preview-error="true"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                    <p className="type-body-strong text-danger">{copy.previewPanel.loadErrorTitle}</p>
                    <p className="type-caption text-ink">{copy.previewPanel.actionErrorDescription}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-action="retry-preview-action"
                    disabled={readOnlyLocked || creatingLink}
                    onClick={() => void handleGenerateLink()}
                    className="min-h-11"
                  >
                    {copy.previewPanel.retryButton}
                  </Button>
                </div>
              ) : null}

              {previewStorageUnconnected ? (
                <p
                  role="status"
                  className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-caption text-ink-muted [overflow-wrap:anywhere]"
                >
                  {copy.previewPanel.unconnectedHint}
                </p>
              ) : null}
            </div>

            {/* 预览链接清单 */}
            <div className="min-w-0 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="type-h3 text-ink">{copy.previewPanel.listHeading}</h3>
                <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption text-ink-muted">{links.length}</span>
              </div>

              {links.length === 0 ? (
                <div className="rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas px-4 py-6 text-center">
                  <p className="type-body-strong text-ink">{copy.previewPanel.emptyTitle}</p>
                  <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.previewPanel.emptyDescription}</p>
                </div>
              ) : (
                <ul className="min-w-0 space-y-3">
                  {links.map((item) => {
                    const expiresUtc = formatUtcTimestamp(item.expiresAtIso)
                    const createdUtc = formatUtcTimestamp(item.createdAtIso)
                    const isJustCopied = copiedLinkRef === item.displayRef

                    return (
                      <li
                        key={`${item.displayRef}:${item.displayUrl}`}
                        data-preview-link-item="true"
                        data-link-ref={item.displayRef}
                        data-link-expired={item.expired ? 'true' : 'false'}
                        className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono type-caption font-medium text-ink">
                              {item.displayRef}
                            </span>
                            <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
                              {item.targetScope === 'published' ? copy.previewPanel.scopeBadgePublished : copy.previewPanel.scopeBadgeDraft}
                            </span>
                            <span
                              data-link-status-badge="true"
                              className={cn(
                                'rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium',
                                item.expired ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok',
                              )}
                            >
                              {item.expired
                                ? copy.previewPanel.statusExpired
                                : `${copy.previewPanel.statusActive} · ${copy.previewPanel.remainingHoursPrefix} ${item.remainingHours} ${copy.previewPanel.remainingHoursUnit}`}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                              {copy.previewPanel.protectionTagNoindex}
                            </span>
                            <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                              {copy.previewPanel.protectionTagWatermark}
                            </span>
                            <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                              {copy.previewPanel.protectionTagNoAdmin}
                            </span>
                          </div>
                        </div>

                        <p className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono type-caption text-ink [overflow-wrap:anywhere]">
                          {item.displayUrl}
                        </p>

                        {item.note ? <p className="type-body text-ink [overflow-wrap:anywhere]">{item.note}</p> : null}

                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                          <div className="min-w-0 space-y-0.5 type-caption text-ink-muted [overflow-wrap:anywhere]">
                            {expiresUtc ? (
                              <p>
                                {copy.previewPanel.expiresAtLabel}: {expiresUtc}
                              </p>
                            ) : null}
                            {createdUtc ? (
                              <p>
                                {copy.previewPanel.createdAtLabel}: {createdUtc}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              data-action="copy-preview-link"
                              disabled={item.expired}
                              onClick={() => void handleCopyLink(item)}
                              className="min-h-11"
                            >
                              <Icon name={isJustCopied ? 'check' : 'arrowRight'} size={15} />
                              {isJustCopied ? copy.previewPanel.copiedButton : copy.previewPanel.copyButton}
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              data-action="open-revoke-dialog"
                              disabled={readOnlyLocked}
                              onClick={() => {
                                setRevokeError(false)
                                setRevokeTarget(item)
                              }}
                              className="min-h-11"
                            >
                              {copy.previewPanel.revokeButton}
                            </Button>
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </section>
        ) : (
          <p data-role-note="" className="type-body text-ink-muted [overflow-wrap:anywhere]">
            {locale === 'en'
              ? 'Only a workspace owner, an admin, or an editor granted publishing can create preview links.'
              : '只有工作区所有者、管理员，或获得发布授权的编辑可以生成预览链接。'}
          </p>
        )}

        {/* 面板二：经营周报收件人与发送配置 */}
        {canWeekly ? (
          <section
            data-panel="weekly-report"
            className="flex min-w-0 flex-col space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1.5">
              <p className="type-caption font-medium text-brand">{copy.weeklyPanel.badge}</p>
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.weeklyPanel.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.weeklyPanel.scheduleSummary}</p>
            </div>

            <div className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              {/* 启停开关（按钮本身 min-h-11 满足 44px 触控标准） */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                  <p className="type-body-strong text-ink">{copy.weeklyPanel.enableLabel}</p>
                  <p className="type-caption text-ink-muted">{weeklyEnabled ? copy.weeklyPanel.enableStateOn : copy.weeklyPanel.enableStateOff}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  data-field="weekly-enabled"
                  aria-checked={weeklyEnabled ? 'true' : 'false'}
                  aria-label={copy.weeklyPanel.enableLabel}
                  disabled={readOnlyLocked || weeklyActionInFlight !== null}
                  onClick={() => {
                    setWeeklyEnabled((prev) => !prev)
                    setSaveReceiptKind(null)
                  }}
                  className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center gap-2 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 type-caption font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-flex h-5 w-9 shrink-0 items-center rounded-[var(--radius-pill)] p-0.5',
                      weeklyEnabled ? 'justify-end bg-brand' : 'justify-start bg-surface-muted',
                    )}
                  >
                    <span className="block size-4 rounded-full bg-surface shadow-[var(--shadow-card)]" />
                  </span>
                  <span>{weeklyEnabled ? copy.weeklyPanel.enableStateOn : copy.weeklyPanel.enableStateOff}</span>
                </button>
              </div>

              {/* 报表语言选择（zh-CN / en） */}
              <fieldset className="min-w-0 space-y-2">
                <legend className="type-body-strong text-ink">{copy.weeklyPanel.localeLabel}</legend>
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  {WEEKLY_REPORT_LOCALES.map((locOption) => {
                    const selected = reportLocale === locOption
                    return (
                      <Button
                        key={locOption}
                        type="button"
                        variant={selected ? 'default' : 'outline'}
                        data-report-locale={locOption}
                        aria-pressed={selected ? 'true' : 'false'}
                        disabled={readOnlyLocked || weeklyActionInFlight !== null}
                        onClick={() => {
                          setReportLocale(locOption)
                          setSaveReceiptKind(null)
                        }}
                        className="min-h-11 w-full justify-center"
                      >
                        {copy.weeklyPanel.locales[locOption]}
                      </Button>
                    )
                  })}
                </div>
              </fieldset>

              {/* 收件人邮箱输入与上限 10 人管理 */}
              <form onSubmit={handleAddRecipient} noValidate className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={recipientInputId} className="type-body-strong text-ink">
                    {copy.weeklyPanel.recipientInputLabel}
                  </label>
                  <span
                    data-recipient-count="true"
                    className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono type-caption font-medium text-ink"
                  >
                    {recipients.length} / {MAX_WEEKLY_RECIPIENTS}
                  </span>
                </div>

                <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                  <input
                    id={recipientInputId}
                    data-field="recipient-email"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    disabled={readOnlyLocked || weeklyActionInFlight !== null}
                    value={recipientInput}
                    onChange={(event) => {
                      setRecipientInput(event.target.value)
                      if (recipientErrorCode) setRecipientErrorCode(null)
                    }}
                    placeholder={copy.weeklyPanel.recipientInputPlaceholder}
                    aria-invalid={recipientErrorText ? 'true' : 'false'}
                    aria-describedby={recipientErrorText ? `${recipientHintId} ${recipientErrorId}` : recipientHintId}
                    className="ui-interactive block min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 type-body text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger disabled:cursor-not-allowed disabled:opacity-50"
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    data-action="add-recipient"
                    disabled={readOnlyLocked || weeklyActionInFlight !== null}
                    className="min-h-11"
                  >
                    {copy.weeklyPanel.addRecipientButton}
                  </Button>
                </div>

                <p id={recipientHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.weeklyPanel.recipientsLimitHint}
                </p>

                {recipientErrorText ? (
                  <p
                    id={recipientErrorId}
                    role="alert"
                    data-recipient-error="true"
                    className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 type-caption font-medium text-danger [overflow-wrap:anywhere]"
                  >
                    {recipientErrorText}
                  </p>
                ) : null}
              </form>

              {/* 已配置收件人邮箱芯片清单 */}
              <div className="min-w-0 space-y-2">
                <h3 className="type-caption font-medium text-ink-muted">{copy.weeklyPanel.recipientsHeading}</h3>
                {recipients.length === 0 ? (
                  <p className="rounded-[var(--radius-control)] border border-dashed border-line-strong bg-surface px-3.5 py-3 type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.weeklyPanel.emptyRecipients}
                  </p>
                ) : (
                  <ul className="flex min-w-0 flex-wrap gap-2">
                    {recipients.map((email) => (
                      <li
                        key={email}
                        data-recipient-chip="true"
                        data-email={email}
                        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface py-0.5 pr-1 pl-3"
                      >
                        <Icon name="mail" size={14} className="shrink-0 text-ink-muted" />
                        <span className="min-w-0 font-mono type-caption text-ink [overflow-wrap:anywhere]">{email}</span>
                        <button
                          type="button"
                          data-action="remove-recipient"
                          disabled={readOnlyLocked || weeklyActionInFlight !== null}
                          aria-label={`${copy.weeklyPanel.removeRecipientAriaPrefix} ${email}`}
                          onClick={() => handleRemoveRecipient(email)}
                          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-danger disabled:pointer-events-none disabled:opacity-45"
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 保存配置与立即发送测试周报动作栏 */}
              <div className="flex flex-wrap items-center gap-2.5 border-t border-line pt-3">
                <Button
                  type="button"
                  variant="outline"
                  data-action="save-weekly-config"
                  disabled={readOnlyLocked || weeklyActionInFlight !== null}
                  aria-busy={weeklyActionInFlight === 'save' ? 'true' : undefined}
                  onClick={() => void handleSaveWeeklyConfig()}
                  className="min-h-11"
                >
                  {weeklyActionInFlight === 'save' ? copy.weeklyPanel.savingButton : copy.weeklyPanel.saveButton}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  data-action="send-test-weekly"
                  disabled={readOnlyLocked || weeklyActionInFlight !== null}
                  aria-busy={weeklyActionInFlight === 'send-test' ? 'true' : undefined}
                  onClick={() => void handleSendTestWeekly()}
                  className="min-h-11"
                >
                  <Icon name="mail" size={15} />
                  {weeklyActionInFlight === 'send-test' ? copy.weeklyPanel.sendingTestButton : copy.weeklyPanel.sendTestButton}
                </Button>
              </div>

              {saveReceiptKind ? (
                <p
                  role="status"
                  data-weekly-save-receipt={saveReceiptKind}
                  className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 type-caption font-medium text-ok [overflow-wrap:anywhere]"
                >
                  {saveReceiptKind === 'saved' ? copy.weeklyPanel.savedReceipt : copy.weeklyPanel.saveUnconnectedReceipt}
                </p>
              ) : null}

              {/* 500 故障保留草稿与重试横幅 */}
              {weeklyError ? (
                <div
                  role="alert"
                  data-weekly-error="true"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                    <p className="type-body-strong text-danger">{copy.weeklyPanel.errorTitle}</p>
                    <p className="type-caption text-ink">{copy.weeklyPanel.errorDescription}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-action="retry-weekly-action"
                    disabled={readOnlyLocked || weeklyActionInFlight !== null}
                    onClick={() => {
                      if (lastFailedWeeklyAction === 'save') {
                        void handleSaveWeeklyConfig()
                      } else {
                        void handleSendTestWeekly()
                      }
                    }}
                    className="min-h-11"
                  >
                    {copy.weeklyPanel.retryButton}
                  </Button>
                </div>
              ) : null}

              {notMemberError ? (
                <p role="alert" data-weekly-not-member="true" className="type-body text-danger [overflow-wrap:anywhere]">
                  {copy.weeklyPanel.notMember}
                </p>
              ) : null}

              {/* 测试周报发送回执：发信未接通（404/501/503 或未配置）诚实降级 vs 已接通真实回执 */}
              {testSendOutcome?.kind === 'unconnected_preview' ? (
                <div
                  role="status"
                  data-test-send-outcome="unconnected_preview"
                  className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
                >
                  <div className="flex items-start gap-2.5">
                    <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                      <Icon name="alertTriangle" size={16} />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                      <p className="type-body-strong text-warn">{copy.weeklyPanel.honestUnconnectedTitle}</p>
                      <p className="type-body text-ink">{copy.weeklyPanel.honestUnconnectedBody}</p>
                    </div>
                  </div>

                  {testSendOutcome.summary ? (
                    <dl className="grid min-w-0 grid-cols-2 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 sm:grid-cols-4">
                      <div className="min-w-0">
                        <dt className="type-caption text-ink-muted">{copy.weeklyPanel.metricPeriod}</dt>
                        <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">
                          {testSendOutcome.summary.periodLabel ?? copy.weeklyPanel.metricFallback}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="type-caption text-ink-muted">{copy.weeklyPanel.metricInquiries}</dt>
                        <dd className="type-body-strong font-mono text-ink">{testSendOutcome.summary.inquiriesCount ?? copy.weeklyPanel.metricFallback}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="type-caption text-ink-muted">{copy.weeklyPanel.metricVisitors}</dt>
                        <dd className="type-body-strong font-mono text-ink">{testSendOutcome.summary.visitorsCount ?? copy.weeklyPanel.metricFallback}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="type-caption text-ink-muted">{copy.weeklyPanel.metricQuotes}</dt>
                        <dd className="type-body-strong font-mono text-ink">
                          {testSendOutcome.summary.quoteConversionsCount ?? copy.weeklyPanel.metricFallback}
                        </dd>
                      </div>
                    </dl>
                  ) : null}
                </div>
              ) : testSendOutcome?.kind === 'sent' ? (
                <div
                  role="status"
                  data-test-send-outcome="sent"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 [overflow-wrap:anywhere]"
                >
                  <p className="type-body-strong text-ok">{copy.weeklyPanel.sentSuccessTitle}</p>
                  <p className="type-body text-ink">
                    {copy.weeklyPanel.sentSuccessBody}
                    <span className="font-mono font-medium">{testSendOutcome.recipientCount || recipients.length}</span>
                    {testSendOutcome.sentAtIso ? ` (${formatUtcTimestamp(testSendOutcome.sentAtIso) ?? ''})` : ''}
                  </p>
                </div>
              ) : null}
            </div>
          </section>
        ) : (
          <p data-role-note="" className="type-body text-ink-muted [overflow-wrap:anywhere]">
            {locale === 'en' ? 'Only a workspace owner or admin can choose who receives the weekly report.' : '只有工作区所有者或管理员可以设置周报收件人。'}
          </p>
        )}
      </div>

      {/* 原生 <dialog> 预览链接吊销确认弹窗 */}
      <RevokePreviewDialog
        open={revokeTarget !== null}
        target={revokeTarget}
        scopeText={revokeTarget?.targetScope === 'published' ? copy.previewPanel.scopes.published : copy.previewPanel.scopes.draft}
        copy={copy.revokeDialog}
        submitting={revoking}
        errorActive={revokeError}
        viewportMode={viewportMode}
        onCancel={() => {
          if (!revoking) {
            setRevokeTarget(null)
            setRevokeError(false)
          }
        }}
        onConfirm={() => void handleConfirmRevoke()}
      />
    </div>
  )
}
