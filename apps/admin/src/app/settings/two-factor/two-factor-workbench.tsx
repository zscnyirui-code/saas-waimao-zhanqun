'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonLine } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type StepUpIntent, TwoFactorRecoveryCodesDialog, TwoFactorStepUpDialog } from './two-factor-dialogs'
import {
  evaluateAttemptLockout,
  formatBoundTimestamp,
  formatRecoveryCodesTxtContent,
  generateQrCodeMatrix,
  normalizeOneTimeRecoveryCodes,
  normalizeTotpEnrollment,
  RECOVERY_CODE_TOTAL,
  redactRawUuids,
  resolveTwoFactorStatusFromHttp,
  type TotpEnrollmentPayload,
  TWO_FACTOR_API_ENDPOINTS,
  type TwoFactorAccountSummary,
  type TwoFactorStatusSnapshot,
  validateSixDigitTotpCode,
  validateStepUpCode,
} from './two-factor-model'

export interface TwoFactorWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: TwoFactorAccountSummary
  readonly initialStatus?: TwoFactorStatusSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

function sanitizeSnapshot(input: TwoFactorStatusSnapshot | null | undefined): TwoFactorStatusSnapshot {
  if (!input) {
    return {
      status: 'disabled',
      boundAtIso: null,
      recoveryCodesRemaining: null,
      accountLabel: null,
    }
  }
  return {
    status: input.status,
    boundAtIso: input.boundAtIso,
    recoveryCodesRemaining: input.recoveryCodesRemaining,
    accountLabel: input.accountLabel ? redactRawUuids(input.accountLabel, 'ACT') : null,
  }
}

export function TwoFactorWorkbench({ locale, accountSummary, initialStatus = null, autoFetch = true, viewportMode = 'auto' }: TwoFactorWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const uid = useId()
  const confirmFormHeadingId = `totp-confirm-heading-${uid}`
  const confirmInputId = `totp-confirm-input-${uid}`
  const confirmHintId = `totp-confirm-hint-${uid}`
  const confirmErrorId = `totp-confirm-error-${uid}`

  const safeWorkspaceRef = redactRawUuids(accountSummary.workspaceShortRef, 'ORG')
  const safeAccountRef = redactRawUuids(accountSummary.accountShortRef, 'ACT')

  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(() => autoFetch && !initialStatus)
  const [snapshot, setSnapshot] = useState<TwoFactorStatusSnapshot>(() => sanitizeSnapshot(initialStatus))
  const latestScopeRef = useRef(accountSummary.scopeKey)
  latestScopeRef.current = accountSummary.scopeKey

  // 开启流程状态
  const [enrollBusy, setEnrollBusy] = useState(false)
  const [enrollBannerError, setEnrollBannerError] = useState<string | null>(null)
  const [enrollment, setEnrollment] = useState<TotpEnrollmentPayload | null>(null)
  const [manualKeyCopied, setManualKeyCopied] = useState(false)

  // 第 2 步 6 位动态码核验与连错 5 次锁定
  const [confirmCode, setConfirmCode] = useState('')
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [failedConfirmAttempts, setFailedConfirmAttempts] = useState(0)
  const [confirmLocked, setConfirmLocked] = useState(false)
  const confirmInputRef = useRef<HTMLInputElement>(null)

  // 第 3 步 / 重新生成后的 10 个一次性恢复码（关闭后彻底置 null 清除）
  const [oneTimeRecoveryCodes, setOneTimeRecoveryCodes] = useState<readonly string[] | null>(null)
  const [acknowledgedRecoveryCodes, setAcknowledgedRecoveryCodes] = useState(false)
  const [recoveryCodesCopied, setRecoveryCodesCopied] = useState(false)

  // 高敏操作（重新生成恢复码 / 关闭两步验证）原生 <dialog> 二次验证状态
  const [stepUpIntent, setStepUpIntent] = useState<StepUpIntent | null>(null)
  const [stepUpCode, setStepUpCode] = useState('')
  const [stepUpBusy, setStepUpBusy] = useState(false)
  const [stepUpError, setStepUpError] = useState<string | null>(null)
  const [stepUpFailedAttempts, setStepUpFailedAttempts] = useState(0)
  const [stepUpLocked, setStepUpLocked] = useState(false)

  // 操作回执与无障碍播报
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const announce = useCallback((message: string) => {
    setLiveAnnouncement(redactRawUuids(message, 'ACT'))
  }, [])

  // 非自动请求模式下，外部传入 initialStatus 变化时同步干净快照
  useEffect(() => {
    if (autoFetch || !initialStatus) return
    setSnapshot(sanitizeSnapshot(initialStatus))
    setIsLoadingStatus(false)
    setEnrollment(null)
    setEnrollBannerError(null)
  }, [autoFetch, initialStatus])

  const fetchTwoFactorStatus = useCallback(async (requestedScope: string, signal?: AbortSignal) => {
    setIsLoadingStatus(true)
    setEnrollBannerError(null)
    setEnrollment(null)
    try {
      const res = await fetch(TWO_FACTOR_API_ENDPOINTS.status, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal,
      })
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      const payload: unknown = await res.json().catch(() => ({}))
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      setSnapshot(resolveTwoFactorStatusFromHttp(res.status, payload))
    } catch (err) {
      if (signal?.aborted || latestScopeRef.current !== requestedScope || (err instanceof Error && err.name === 'AbortError')) return
      setSnapshot({
        status: 'load_error',
        boundAtIso: null,
        recoveryCodesRemaining: null,
        accountLabel: null,
      })
    } finally {
      if (!signal?.aborted && latestScopeRef.current === requestedScope) {
        setIsLoadingStatus(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    void fetchTwoFactorStatus(accountSummary.scopeKey, controller.signal)
    return () => {
      controller.abort()
    }
  }, [autoFetch, accountSummary.scopeKey, fetchTwoFactorStatus])

  const qrMatrix = useMemo(() => {
    if (!enrollment) return null
    return generateQrCodeMatrix(enrollment.otpauthUri, 2)
  }, [enrollment])

  const handleStartEnroll = async () => {
    if (enrollBusy) return
    setEnrollBusy(true)
    setEnrollBannerError(null)
    setFeedbackBanner(null)
    try {
      const res = await fetch(TWO_FACTOR_API_ENDPOINTS.enroll, {
        method: 'POST',
        headers: { accept: 'application/json' },
      })
      const payload: unknown = await res.json().catch(() => ({}))
      if (res.status === 404 || res.status === 501) {
        setEnrollment(null)
        setSnapshot({ status: 'unconnected', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }
      if (res.status === 403) {
        setEnrollment(null)
        setSnapshot({ status: 'forbidden', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }
      if (!res.ok) {
        setEnrollBannerError(copy.enroll.errors.enrollFailed)
        return
      }
      const normalized = normalizeTotpEnrollment(payload)
      if (!normalized) {
        setEnrollBannerError(copy.enroll.errors.enrollFailed)
        return
      }
      setEnrollment(normalized)
      setManualKeyCopied(false)
      setConfirmCode('')
      setConfirmError(null)
      setFailedConfirmAttempts(0)
      setConfirmLocked(false)
    } catch {
      setEnrollBannerError(copy.enroll.errors.enrollFailed)
    } finally {
      setEnrollBusy(false)
    }
  }

  const handleCancelEnroll = () => {
    setEnrollment(null)
    setManualKeyCopied(false)
    setConfirmCode('')
    setConfirmError(null)
    setFailedConfirmAttempts(0)
    setConfirmLocked(false)
  }

  const handleCopyManualKey = async () => {
    if (!enrollment) return
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(enrollment.manualKey)
        setManualKeyCopied(true)
        announce(copy.feedback.manualKeyCopied)
      } else {
        setEnrollBannerError(copy.feedback.clipboardUnavailable)
      }
    } catch {
      setEnrollBannerError(copy.feedback.clipboardUnavailable)
    }
  }

  const handleConfirmInputChange = (nextValue: string) => {
    setConfirmCode(nextValue)
    if (confirmError && !confirmLocked) {
      setConfirmError(null)
    }
  }

  const handleConfirmSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (confirmBusy || confirmLocked || !enrollment) return

    const validation = validateSixDigitTotpCode(confirmCode)
    if (!validation.ok) {
      const msg = validation.reason === 'REQUIRED' ? copy.enroll.errors.required : copy.enroll.errors.invalidFormat
      setConfirmError(msg)
      announce(msg)
      confirmInputRef.current?.focus()
      return
    }

    setConfirmBusy(true)
    try {
      const res = await fetch(TWO_FACTOR_API_ENDPOINTS.confirm, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ code: validation.code }),
      })
      const payload: unknown = await res.json().catch(() => ({}))

      if (res.status === 404 || res.status === 501) {
        setEnrollment(null)
        setSnapshot({ status: 'unconnected', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }
      if (res.status === 403) {
        setEnrollment(null)
        setSnapshot({ status: 'forbidden', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }

      if (res.status === 400 || res.status === 401 || res.status === 422 || res.status === 429) {
        const nextCount = failedConfirmAttempts + 1
        setFailedConfirmAttempts(nextCount)
        const lockState = evaluateAttemptLockout(nextCount, res.status)
        if (lockState.locked) {
          setConfirmLocked(true)
          setConfirmError(copy.enroll.errors.locked)
          announce(copy.enroll.errors.locked)
        } else {
          const msg = copy.enroll.errors.verifyFailed.replace('{remaining}', String(lockState.remainingAttempts))
          setConfirmError(msg)
          announce(msg)
          confirmInputRef.current?.focus()
        }
        return
      }

      if (!res.ok) {
        setConfirmError(copy.enroll.errors.serverError)
        announce(copy.enroll.errors.serverError)
        return
      }

      const recObj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
      const plainCodes = normalizeOneTimeRecoveryCodes(recObj.recoveryCodes ?? recObj.recoveryCodesPlainOnce)
      const resolvedBoundAt =
        typeof recObj.boundAt === 'string' ? recObj.boundAt : typeof recObj.boundAtIso === 'string' ? recObj.boundAtIso : new Date().toISOString()
      const resolvedRemaining =
        typeof recObj.recoveryCodesRemaining === 'number' ? recObj.recoveryCodesRemaining : plainCodes ? plainCodes.length : RECOVERY_CODE_TOTAL

      // 立即清除开启阶段的密钥与 URI，刷新状态卡为已开启
      setEnrollment(null)
      setManualKeyCopied(false)
      setConfirmCode('')
      setConfirmError(null)
      setFailedConfirmAttempts(0)
      setConfirmLocked(false)
      setSnapshot({
        status: 'enabled',
        boundAtIso: resolvedBoundAt,
        recoveryCodesRemaining: resolvedRemaining,
        accountLabel: snapshot.accountLabel,
      })
      setFeedbackBanner(copy.feedback.enabledSuccess)
      announce(copy.feedback.enabledSuccess)

      if (plainCodes) {
        setAcknowledgedRecoveryCodes(false)
        setRecoveryCodesCopied(false)
        setOneTimeRecoveryCodes(plainCodes)
      }
    } catch {
      setConfirmError(copy.enroll.errors.serverError)
      announce(copy.enroll.errors.serverError)
    } finally {
      setConfirmBusy(false)
    }
  }

  const handleCopyAllRecoveryCodes = async () => {
    if (!oneTimeRecoveryCodes) return
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(oneTimeRecoveryCodes.join('\n'))
        setRecoveryCodesCopied(true)
        announce(copy.feedback.recoveryCodesCopied)
      } else {
        setFeedbackBanner(copy.feedback.clipboardUnavailable)
      }
    } catch {
      setFeedbackBanner(copy.feedback.clipboardUnavailable)
    }
  }

  const handleDownloadRecoveryCodesTxt = () => {
    if (!oneTimeRecoveryCodes) return
    const txtContent = formatRecoveryCodesTxtContent({
      codes: oneTimeRecoveryCodes,
      locale,
      accountShortRef: safeAccountRef,
      generatedAtIso: new Date().toISOString(),
    })
    const blob = new Blob([txtContent], { type: 'text/plain;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = `two-factor-recovery-codes-${safeAccountRef.toLowerCase()}.txt`
      link.rel = 'noopener'
      document.body.append(link)
      link.click()
      link.remove()
      announce(copy.recoveryDialog.downloadedTxtNotice)
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  const handlePurgeOneTimeRecoveryCodes = useCallback(() => {
    setOneTimeRecoveryCodes(null)
    setAcknowledgedRecoveryCodes(false)
    setRecoveryCodesCopied(false)
  }, [])

  const openStepUpDialog = (intent: StepUpIntent) => {
    setStepUpIntent(intent)
    setStepUpCode('')
    setStepUpError(null)
  }

  const closeStepUpDialog = useCallback(() => {
    setStepUpIntent(null)
    setStepUpCode('')
    setStepUpError(null)
  }, [])

  const handleStepUpCodeChange = (nextVal: string) => {
    setStepUpCode(nextVal)
    if (stepUpError && !stepUpLocked) {
      setStepUpError(null)
    }
  }

  const handleStepUpSubmit = async () => {
    if (!stepUpIntent || stepUpBusy || stepUpLocked) return

    const validation = validateStepUpCode(stepUpCode)
    if (!validation.ok) {
      const msg = validation.reason === 'REQUIRED' ? copy.stepUpDialog.errors.required : copy.stepUpDialog.errors.invalidFormat
      setStepUpError(msg)
      announce(msg)
      return
    }

    const activeIntent = stepUpIntent
    const endpoint = activeIntent === 'regenerate' ? TWO_FACTOR_API_ENDPOINTS.recoveryCodes : TWO_FACTOR_API_ENDPOINTS.disable
    const method = activeIntent === 'regenerate' ? 'POST' : 'DELETE'

    setStepUpBusy(true)
    try {
      const res = await fetch(endpoint, {
        method,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ code: validation.code }),
      })
      const payload: unknown = await res.json().catch(() => ({}))

      if (res.status === 404 || res.status === 501) {
        closeStepUpDialog()
        setSnapshot({ status: 'unconnected', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }
      if (res.status === 403) {
        closeStepUpDialog()
        setSnapshot({ status: 'forbidden', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null })
        return
      }

      if (res.status === 400 || res.status === 401 || res.status === 422 || res.status === 429) {
        const nextCount = stepUpFailedAttempts + 1
        setStepUpFailedAttempts(nextCount)
        const lockState = evaluateAttemptLockout(nextCount, res.status)
        if (lockState.locked) {
          setStepUpLocked(true)
          setStepUpError(copy.stepUpDialog.errors.locked)
          announce(copy.stepUpDialog.errors.locked)
        } else {
          const msg = copy.stepUpDialog.errors.verifyFailed.replace('{remaining}', String(lockState.remainingAttempts))
          setStepUpError(msg)
          announce(msg)
        }
        return
      }

      if (!res.ok) {
        setStepUpError(copy.stepUpDialog.errors.serverError)
        announce(copy.stepUpDialog.errors.serverError)
        return
      }

      // 核验成功：重置二次验证计数并关闭二次验证弹窗
      setStepUpFailedAttempts(0)
      setStepUpLocked(false)
      closeStepUpDialog()

      if (activeIntent === 'regenerate') {
        const recObj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
        const freshCodes = normalizeOneTimeRecoveryCodes(recObj.recoveryCodes ?? recObj.recoveryCodesPlainOnce)
        const nextRemaining =
          typeof recObj.recoveryCodesRemaining === 'number' ? recObj.recoveryCodesRemaining : freshCodes ? freshCodes.length : RECOVERY_CODE_TOTAL

        setSnapshot((prev) => ({
          ...prev,
          status: 'enabled',
          recoveryCodesRemaining: nextRemaining,
        }))
        setFeedbackBanner(copy.feedback.regeneratedSuccess)
        announce(copy.feedback.regeneratedSuccess)

        if (freshCodes) {
          setAcknowledgedRecoveryCodes(false)
          setRecoveryCodesCopied(false)
          setOneTimeRecoveryCodes(freshCodes)
        }
      } else {
        setOneTimeRecoveryCodes(null)
        setAcknowledgedRecoveryCodes(false)
        setRecoveryCodesCopied(false)
        setEnrollment(null)
        setSnapshot((prev) => ({
          status: 'disabled',
          boundAtIso: null,
          recoveryCodesRemaining: null,
          accountLabel: prev.accountLabel,
        }))
        setFeedbackBanner(copy.feedback.disabledSuccess)
        announce(copy.feedback.disabledSuccess)
      }
    } catch {
      setStepUpError(copy.stepUpDialog.errors.serverError)
      announce(copy.stepUpDialog.errors.serverError)
    } finally {
      setStepUpBusy(false)
    }
  }

  const effectiveStatusAttr = isLoadingStatus ? 'loading' : snapshot.status
  const formattedBoundAt = formatBoundTimestamp(snapshot.boundAtIso, locale)
  const remainingCount = snapshot.recoveryCodesRemaining ?? 0
  const hasConfirmError = Boolean(confirmError)

  const stepUpCopy = stepUpIntent === 'disable' ? copy.stepUpDialog.disable : copy.stepUpDialog.regenerate

  return (
    <div data-testid="two-factor-workbench" data-viewport-mode={viewportMode} className="min-w-0 space-y-6">
      <output aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </output>

      {/* 账号与工作区脱敏摘要栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="type-caption text-ink-muted">
            {copy.accountBar.workspaceLabel}: <strong className="font-mono text-ink">{safeWorkspaceRef}</strong>
          </span>
          <span className="type-caption text-ink-muted">
            {copy.accountBar.accountLabel}: <strong className="font-mono text-ink">{safeAccountRef}</strong>
          </span>
          {snapshot.accountLabel ? <span className="type-caption font-medium text-ink [overflow-wrap:anywhere]">{snapshot.accountLabel}</span> : null}
        </div>
        <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-1 type-caption font-medium text-ink-muted">
          {copy.accountBar.protectionScope}
        </span>
      </div>

      {/* 操作成功非阻断反馈横幅 */}
      {feedbackBanner ? (
        <div
          role="status"
          data-testid="two-factor-feedback-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3 text-ok"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0">
            <Icon name="check" size={16} />
          </span>
          <p className="min-w-0 flex-1 type-body font-medium [overflow-wrap:anywhere]">{redactRawUuids(feedbackBanner, 'ACT')}</p>
        </div>
      ) : null}

      {/* 状态主卡片：完整区分 loading / disabled / enabled / load_error / forbidden / unconnected */}
      <section
        data-testid="two-factor-status-card"
        data-two-factor-status={effectiveStatusAttr}
        aria-busy={isLoadingStatus ? 'true' : undefined}
        className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
      >
        {isLoadingStatus ? (
          <div className="space-y-4">
            <p role="status" className="sr-only">
              {copy.statusCard.loadingTitle}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SkeletonLine className="h-6 w-48 max-w-full motion-reduce:animate-none" />
              <SkeletonLine className="h-6 w-24 rounded-full motion-reduce:animate-none" />
            </div>
            <SkeletonLine className="h-4 w-full max-w-xl motion-reduce:animate-none" />
            <SkeletonLine className="h-11 w-40 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          </div>
        ) : snapshot.status === 'load_error' ? (
          <div role="alert" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="type-h2 text-ink">{copy.statusCard.heading}</h2>
              <span
                data-status-badge="load_error"
                className="inline-flex items-center gap-1.5 rounded-full bg-danger-soft px-3 py-1 type-caption font-medium text-danger"
              >
                {copy.statusCard.badges.loadError}
              </span>
            </div>
            <div className="flex items-start gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-ink">{copy.statusCard.loadError.title}</p>
                <p className="type-body text-ink-muted">{copy.statusCard.loadError.description}</p>
              </div>
            </div>
            <div>
              <Button
                type="button"
                variant="default"
                data-action="retry-status"
                onClick={() => void fetchTwoFactorStatus(accountSummary.scopeKey)}
                className="ui-press-primary min-h-11"
              >
                {copy.statusCard.loadError.retryButton}
              </Button>
            </div>
          </div>
        ) : snapshot.status === 'forbidden' ? (
          <div data-testid="two-factor-forbidden" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="type-h2 text-ink">{copy.statusCard.heading}</h2>
              <span
                data-status-badge="forbidden"
                className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-3 py-1 type-caption font-medium text-warn"
              >
                {copy.statusCard.badges.forbidden}
              </span>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]">
              <p className="type-body-strong text-ink">{copy.statusCard.forbidden.title}</p>
              <p className="mt-1 type-body text-ink-muted">{copy.statusCard.forbidden.description}</p>
            </div>
          </div>
        ) : snapshot.status === 'unconnected' ? (
          <div data-testid="two-factor-unconnected" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="type-h2 text-ink">{copy.statusCard.heading}</h2>
              <span
                data-status-badge="unconnected"
                className="inline-flex items-center gap-1.5 rounded-full bg-info-soft px-3 py-1 type-caption font-medium text-info"
              >
                {copy.statusCard.badges.unconnected}
              </span>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]">
              <p className="type-body-strong text-ink">{copy.statusCard.unconnected.title}</p>
              <p className="mt-1 type-body text-ink-muted">{copy.statusCard.unconnected.description}</p>
            </div>
          </div>
        ) : snapshot.status === 'enabled' ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="type-h2 text-ink">{copy.statusCard.heading}</h2>
              <span data-status-badge="enabled" className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-3 py-1 type-caption font-medium text-ok">
                <Icon name="check" size={14} />
                <span>{copy.statusCard.badges.enabled}</span>
              </span>
            </div>

            <div className="space-y-1.5 [overflow-wrap:anywhere]">
              <p className="type-h3 text-ink">{copy.statusCard.enabled.title}</p>
              <p className="type-body text-ink-muted">{copy.statusCard.enabled.description}</p>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3">
                <dt className="type-caption text-ink-muted">{copy.statusCard.enabled.boundAtLabel}</dt>
                <dd data-testid="two-factor-bound-at" className="mt-1 type-body-strong font-mono text-ink [overflow-wrap:anywhere]">
                  {formattedBoundAt ?? copy.statusCard.enabled.boundAtUnknown}
                </dd>
              </div>
              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3">
                <dt className="type-caption text-ink-muted">{copy.statusCard.enabled.remainingCodesLabel}</dt>
                <dd data-testid="two-factor-remaining-codes" className="mt-1 type-body-strong font-mono text-ink">
                  {copy.statusCard.enabled.remainingCodesValue.replace('{remaining}', String(remainingCount)).replace('{total}', String(RECOVERY_CODE_TOTAL))}
                </dd>
              </div>
            </dl>

            {remainingCount <= 3 ? (
              <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-warn">
                <span aria-hidden="true" className="mt-0.5 shrink-0">
                  <Icon name="alertTriangle" size={16} />
                </span>
                <p className="type-caption font-medium [overflow-wrap:anywhere]">{copy.statusCard.enabled.lowCodesWarning}</p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
              <Button
                type="button"
                variant="outline"
                data-action="open-regenerate-dialog"
                onClick={() => openStepUpDialog('regenerate')}
                className="ui-press-outline min-h-11"
              >
                {copy.statusCard.enabled.regenerateButton}
              </Button>
              <Button type="button" variant="danger" data-action="open-disable-dialog" onClick={() => openStepUpDialog('disable')} className="min-h-11">
                {copy.statusCard.enabled.disableButton}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="type-h2 text-ink">{copy.statusCard.heading}</h2>
              <span
                data-status-badge="disabled"
                className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-3 py-1 type-caption font-medium text-ink-muted"
              >
                {copy.statusCard.badges.disabled}
              </span>
            </div>

            <div className="space-y-1.5 [overflow-wrap:anywhere]">
              <p className="type-h3 text-ink">{copy.statusCard.disabled.title}</p>
              <p className="type-body text-ink-muted">{copy.statusCard.disabled.description}</p>
            </div>

            {enrollBannerError ? (
              <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-danger">
                <p className="type-caption font-medium [overflow-wrap:anywhere]">{redactRawUuids(enrollBannerError, 'ACT')}</p>
              </div>
            ) : null}

            {!enrollment ? (
              <div>
                <Button
                  type="button"
                  variant="default"
                  disabled={enrollBusy}
                  aria-busy={enrollBusy ? 'true' : undefined}
                  data-action="start-enroll"
                  onClick={() => void handleStartEnroll()}
                  className="ui-press-primary min-h-11"
                >
                  {enrollBusy ? copy.statusCard.disabled.startingButton : copy.statusCard.disabled.startButton}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* 三步开启流程：纯本地内联 <svg> 二维码矩阵 + 手动密钥复制 + 6 位动态码表单校验 */}
      {!isLoadingStatus && snapshot.status === 'disabled' && enrollment && qrMatrix ? (
        <section
          data-testid="totp-enroll-flow"
          className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.enroll.heading}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.enroll.subheading}</p>
            </div>
            <Button type="button" variant="outline" data-action="cancel-enroll" onClick={handleCancelEnroll} className="ui-press-outline min-h-11">
              {copy.enroll.cancelButton}
            </Button>
          </div>

          <ol data-slot="totp-stepper" className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <li className="min-w-0 rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft p-3.5">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.enroll.steps.step1Title}</p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.enroll.steps.step1Description}</p>
            </li>
            <li className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.enroll.steps.step2Title}</p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.enroll.steps.step2Description}</p>
            </li>
            <li className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.enroll.steps.step3Title}</p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.enroll.steps.step3Description}</p>
            </li>
          </ol>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {/* 第 1 步：纯本地确定性 SVG 二维码与可复制手动密钥 */}
            <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                <div className="inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface p-3 text-ink shadow-[var(--shadow-card)]">
                  <svg
                    data-testid="totp-qr-svg"
                    role="img"
                    aria-label={copy.enroll.qrAriaLabel}
                    viewBox={`0 0 ${qrMatrix.viewBoxSize} ${qrMatrix.viewBoxSize}`}
                    shapeRendering="crispEdges"
                    className="size-40 max-w-full"
                  >
                    <title>{copy.enroll.qrAriaLabel}</title>
                    <path d={qrMatrix.svgPath} fill="currentColor" />
                  </svg>
                </div>

                <div className="min-w-0 flex-1 space-y-2 [overflow-wrap:anywhere]">
                  <p className="type-caption font-medium text-brand">{copy.enroll.qrLocalNotice}</p>
                  <div className="space-y-1">
                    <p className="type-caption text-ink-muted">
                      {copy.enroll.issuerLabel}: <strong className="text-ink">{enrollment.issuer}</strong>
                    </p>
                    <p className="type-caption text-ink-muted">
                      {copy.enroll.accountNameLabel}: <strong className="text-ink">{enrollment.accountName}</strong>
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-2 border-t border-line pt-3">
                <p className="type-caption font-medium text-ink-muted">{copy.enroll.manualKeyLabel}</p>
                <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5">
                  <code data-testid="totp-manual-key" className="block font-mono text-sm font-semibold tracking-wider text-ink [overflow-wrap:anywhere]">
                    {enrollment.formattedManualKey}
                  </code>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  data-action="copy-manual-key"
                  onClick={() => void handleCopyManualKey()}
                  className="ui-press-outline min-h-11"
                >
                  <Icon name="check" size={15} />
                  <span>{manualKeyCopied ? copy.enroll.copiedKeyButton : copy.enroll.copyKeyButton}</span>
                </Button>
              </div>
            </div>

            {/* 第 2 步：6 位动态验证码核验表单（连错 5 次进入锁定态禁用提交） */}
            <form
              data-testid="totp-confirm-form"
              method="POST"
              action={TWO_FACTOR_API_ENDPOINTS.confirm}
              noValidate
              aria-labelledby={confirmFormHeadingId}
              onSubmit={(e) => void handleConfirmSubmit(e)}
              className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
            >
              <div className="space-y-3">
                <h3 id={confirmFormHeadingId} className="type-h3 text-ink [overflow-wrap:anywhere]">
                  {copy.enroll.steps.step2Title}
                </h3>

                <div className="space-y-1.5">
                  <label htmlFor={confirmInputId} className="block type-body-strong text-ink">
                    {copy.enroll.codeLabel}
                  </label>
                  <p id={confirmHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.enroll.codeHint}
                  </p>
                  <input
                    ref={confirmInputRef}
                    id={confirmInputId}
                    name="totpCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    disabled={confirmBusy || confirmLocked}
                    placeholder={copy.enroll.codePlaceholder}
                    value={confirmCode}
                    aria-invalid={hasConfirmError ? 'true' : 'false'}
                    aria-describedby={hasConfirmError ? `${confirmHintId} ${confirmErrorId}` : confirmHintId}
                    onChange={(e) => handleConfirmInputChange(e.target.value)}
                    className={cn(
                      'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 font-mono text-base tracking-[0.28em] text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
                      hasConfirmError ? 'border-danger' : 'border-line-strong',
                    )}
                  />
                </div>

                {confirmError ? (
                  <p
                    id={confirmErrorId}
                    role="alert"
                    data-testid="totp-confirm-error"
                    className="type-caption font-medium text-danger [overflow-wrap:anywhere]"
                  >
                    {confirmError}
                  </p>
                ) : null}
              </div>

              <div>
                <Button
                  type="submit"
                  variant="default"
                  disabled={confirmBusy || confirmLocked}
                  aria-busy={confirmBusy ? 'true' : undefined}
                  data-action="confirm-totp"
                  className="ui-press-primary min-h-11 w-full sm:w-auto"
                >
                  {confirmBusy ? copy.enroll.confirmingButton : copy.enroll.confirmButton}
                </Button>
              </div>
            </form>
          </div>
        </section>
      ) : null}

      {/* 高敏操作（重新生成恢复码 / 关闭两步验证）原生 <dialog> 本人再验证门禁 */}
      <TwoFactorStepUpDialog
        open={stepUpIntent !== null}
        intent={stepUpIntent}
        viewportMode={viewportMode}
        title={stepUpCopy.title}
        description={stepUpCopy.description}
        closeAriaLabel={copy.stepUpDialog.closeAriaLabel}
        cancelLabel={copy.stepUpDialog.cancelButton}
        confirmLabel={stepUpCopy.confirmButton}
        processingLabel={copy.stepUpDialog.processingButton}
        codeLabel={copy.stepUpDialog.codeLabel}
        codeHint={copy.stepUpDialog.codeHint}
        codePlaceholder={copy.stepUpDialog.codePlaceholder}
        codeValue={stepUpCode}
        onCodeChange={handleStepUpCodeChange}
        errorMessage={stepUpError}
        busy={stepUpBusy}
        locked={stepUpLocked}
        formAction={stepUpIntent === 'disable' ? TWO_FACTOR_API_ENDPOINTS.disable : TWO_FACTOR_API_ENDPOINTS.recoveryCodes}
        onClose={closeStepUpDialog}
        onSubmitCode={() => void handleStepUpSubmit()}
      />

      {/* 10 个一次性恢复码严格单次展示模态框：关闭后立即置 null 并从 DOM 彻底卸载 */}
      {oneTimeRecoveryCodes ? (
        <TwoFactorRecoveryCodesDialog
          codes={oneTimeRecoveryCodes}
          viewportMode={viewportMode}
          title={copy.recoveryDialog.title}
          description={copy.recoveryDialog.description}
          securityWarning={copy.recoveryDialog.securityWarning}
          copyAllLabel={copy.recoveryDialog.copyAllButton}
          copiedAllLabel={copy.recoveryDialog.copiedAllButton}
          isCopied={recoveryCodesCopied}
          downloadTxtLabel={copy.recoveryDialog.downloadTxtButton}
          acknowledgeLabel={copy.recoveryDialog.acknowledgeLabel}
          closeLabel={copy.recoveryDialog.closeButton}
          acknowledged={acknowledgedRecoveryCodes}
          onAcknowledgeChange={setAcknowledgedRecoveryCodes}
          onCopyAll={() => void handleCopyAllRecoveryCodes()}
          onDownloadTxt={handleDownloadRecoveryCodesTxt}
          onConfirmSavedAndPurge={handlePurgeOneTimeRecoveryCodes}
        />
      ) : null}
    </div>
  )
}
