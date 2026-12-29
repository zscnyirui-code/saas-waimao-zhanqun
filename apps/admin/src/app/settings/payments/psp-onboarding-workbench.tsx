'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import payoutEn from './payout-messages.en.json'
import payoutZh from './payout-messages.zh-CN.json'
import {
  type CredentialErrorField,
  type CredentialValidationErrorCode,
  evaluateRd45GoLiveChecklist,
  evaluateSandboxWebhookDiagnostics,
  formatPspTimestamp,
  type NormalizedPspOnboardingSnapshot,
  normalizePspOnboardingSnapshot,
  PSP_PROVIDERS,
  type PspOnboardingSnapshotInput,
  type PspProviderCode,
  type PspWebhookEventCode,
  REQUIRED_PSP_WEBHOOK_EVENTS,
  SUPPORTED_WIRE_CURRENCIES,
  toShortPspRef,
  validateOx01TotpCode,
  validatePspCredentialDraft,
} from './psp-onboarding-model'
import { PspOnboardingOverlay } from './psp-onboarding-overlay'

export interface PspOnboardingWorkbenchProps {
  /** the page shows the receiving bank account form above: bank wire leads there and has no fields of its own */
  readonly bankFormAbove?: boolean
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PspOnboardingSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

type WorkbenchLoadState = 'loading' | 'ready' | 'error' | 'forbidden'

/** What the server asked for before it will store the credentials (R-125) */
type StepUpState = 'required' | 'failed' | 'locked' | 'setup'
const STEP_UP_REASONS: Readonly<Record<string, StepUpState>> = {
  step_up_required: 'required',
  step_up_failed: 'failed',
  step_up_locked: 'locked',
  two_factor_required: 'setup',
}

/** The only channel whose credentials can be stored today; the server refuses the others */
const isAvailableProvider = (code: PspProviderCode) => code === 'AIRWALLEX'

interface LiveCutoverReceipt {
  readonly receiptShortRef: string
  readonly providerCode: PspProviderCode
  readonly activatedAtDisplay: string
}

export function PspOnboardingWorkbench({
  locale,
  bankFormAbove = false,
  autoFetch,
  nowIso,
  viewportMode = 'auto',
  initialSnapshot,
  verifyTotpCode,
}: PspOnboardingWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const baseId = useId()

  const parsedNowMs = nowIso ? Date.parse(nowIso) : Number.NaN
  const effectiveNowIso = Number.isFinite(parsedNowMs) && nowIso ? nowIso : new Date().toISOString()

  const [loadState, setLoadState] = useState<WorkbenchLoadState>(() => (shouldAutoFetch && !initialSnapshot ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedPspOnboardingSnapshot>(() => normalizePspOnboardingSnapshot(initialSnapshot))

  // 受控表单草稿状态（敏感密钥严格只写不读，仅存于临时受控输入，保存后立即清零）
  const [provider, setProvider] = useState<PspProviderCode>(() => snapshot.provider)
  const [publicClientId, setPublicClientId] = useState(() => snapshot.publicClientId)
  const [apiSecretInput, setApiSecretInput] = useState('')
  const [webhookSecretInput, setWebhookSecretInput] = useState('')
  const [beneficiaryBankName, setBeneficiaryBankName] = useState(() => snapshot.beneficiaryBankName)
  const [accountHolder, setAccountHolder] = useState(() => snapshot.accountHolder)
  const [swiftBic, setSwiftBic] = useState(() => snapshot.swiftBic)
  const [currency, setCurrency] = useState<string>(() => snapshot.currency)
  const [wireAccountInput, setWireAccountInput] = useState('')
  const [returnUrlInput, setReturnUrlInput] = useState(() => snapshot.returnUrl)

  const [formErrors, setFormErrors] = useState<Partial<Record<CredentialErrorField | 'submit', CredentialValidationErrorCode>>>({})
  const [savingCredentials, setSavingCredentials] = useState(false)
  const [saveFeedbackMode, setSaveFeedbackMode] = useState<'saved' | 'draft' | null>(null)
  const [stepUp, setStepUp] = useState<StepUpState | null>(null)
  const [saveCode, setSaveCode] = useState('')
  const saveCodeRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (stepUp === 'required' || stepUp === 'failed') saveCodeRef.current?.focus()
  }, [stepUp])

  const [sandboxTesting, setSandboxTesting] = useState(false)
  const [sandboxRequestError, setSandboxRequestError] = useState(false)

  const [goLiveDialogOpen, setGoLiveDialogOpen] = useState(false)
  const [totpCode, setTotpCode] = useState('')
  const [ox01Failed, setOx01Failed] = useState(false)
  const [goLiveSubmitting, setGoLiveSubmitting] = useState(false)
  const [liveReceipt, setLiveReceipt] = useState<LiveCutoverReceipt | null>(null)

  const syncFormFromSnapshot = useCallback((next: NormalizedPspOnboardingSnapshot) => {
    setProvider(next.provider)
    setPublicClientId(next.publicClientId)
    setApiSecretInput('')
    setWebhookSecretInput('')
    setBeneficiaryBankName(next.beneficiaryBankName)
    setAccountHolder(next.accountHolder)
    setSwiftBic(next.swiftBic)
    setCurrency(next.currency)
    setWireAccountInput('')
    setReturnUrlInput(next.returnUrl)
    setFormErrors({})
  }, [])

  const prevInitialSnapshotRef = useRef<PspOnboardingSnapshotInput | undefined>(initialSnapshot)
  if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot !== undefined) {
    prevInitialSnapshotRef.current = initialSnapshot
    const normalized = normalizePspOnboardingSnapshot(initialSnapshot)
    setSnapshot(normalized)
    syncFormFromSnapshot(normalized)
    setSaveFeedbackMode(null)
    setLiveReceipt(null)
    if (loadState !== 'ready') {
      setLoadState('ready')
    }
  }

  const loadConnections = useCallback(async () => {
    setLoadState('loading')
    try {
      const res = await fetch('/api/merchant/psp/connections', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (res.status === 403) {
        setLoadState('forbidden')
        return
      }
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        const unconnected = normalizePspOnboardingSnapshot({
          backendConnected: false,
          b007SandboxAvailable: false,
          environment: 'DRAFT',
        })
        setSnapshot(unconnected)
        syncFormFromSnapshot(unconnected)
        setLoadState('ready')
        return
      }
      if (!res.ok) {
        setLoadState('error')
        return
      }
      const body = (await res.json()) as {
        connection?: PspOnboardingSnapshotInput
        connections?: readonly PspOnboardingSnapshotInput[]
      } & PspOnboardingSnapshotInput
      const rawConn = body.connection ?? body.connections?.[0] ?? body
      const normalized = normalizePspOnboardingSnapshot({
        ...rawConn,
        backendConnected: rawConn.backendConnected ?? true,
      })
      setSnapshot(normalized)
      syncFormFromSnapshot(normalized)
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [syncFormFromSnapshot])

  useEffect(() => {
    if (shouldAutoFetch && initialSnapshot === undefined) {
      void loadConnections()
    }
  }, [shouldAutoFetch, initialSnapshot, loadConnections])

  const handleProviderChange = (nextProvider: PspProviderCode) => {
    setProvider(nextProvider)
    setApiSecretInput('')
    setWebhookSecretInput('')
    setWireAccountInput('')
    setFormErrors({})
    setSaveFeedbackMode(null)
    setStepUp(null)
    setSaveCode('')
    // the page's own bank form is the one place bank details are saved
    if (nextProvider === 'OFFLINE_WIRE' && bankFormAbove) document.getElementById('payout-account')?.scrollIntoView()
  }

  const clearPlaintextInputs = () => {
    setApiSecretInput('')
    setWebhookSecretInput('')
    setWireAccountInput('')
  }

  const handleSaveCredentials = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (savingCredentials) return

    // Stored keys can only be kept for the same channel and the same client ID
    const keepsStoredKeys =
      snapshot.provider === provider && snapshot.backendConnected && (snapshot.publicClientId === '' || snapshot.publicClientId === publicClientId.trim())

    const validation = validatePspCredentialDraft({
      provider,
      publicClientId,
      apiSecretInput,
      existingApiSecretMask: keepsStoredKeys ? snapshot.apiSecretMask : null,
      webhookSecretInput,
      existingWebhookSecretMask: keepsStoredKeys ? snapshot.webhookSecretMask : null,
      returnUrlInput,
      beneficiaryBankName,
      accountHolder,
      swiftBic,
      currency,
      wireAccountInput,
      existingWireAccountMask: snapshot.provider === provider ? snapshot.wireAccountMask : null,
    })

    if (!validation.ok) {
      setFormErrors(validation.errors)
      setSaveFeedbackMode(null)
      return
    }

    setFormErrors({})
    setSavingCredentials(true)
    setSaveFeedbackMode(null)

    // Secrets and account numbers leave the browser only for a channel that can actually store them
    const payload: Record<string, unknown> = {
      provider: validation.provider,
      returnUrl: validation.normalizedReturnUrl,
    }
    if (validation.provider !== 'OFFLINE_WIRE') payload.publicClientId = validation.cleanClientId
    if (isAvailableProvider(validation.provider)) {
      if (apiSecretInput.trim().length > 0) payload.apiSecret = apiSecretInput.trim()
      if (webhookSecretInput.trim().length > 0) payload.webhookSecret = webhookSecretInput.trim()
    }
    const code = saveCode.trim()
    setSaveCode('')

    try {
      const res = await fetch('/api/merchant/psp/connections', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(code ? { 'X-Step-Up-Code': code } : {}) },
        body: JSON.stringify(payload),
      })

      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setStepUp(null)
        clearPlaintextInputs()
        setPublicClientId(validation.cleanClientId)
        setBeneficiaryBankName(validation.cleanBankName)
        setAccountHolder(validation.cleanAccountHolder)
        setSwiftBic(validation.cleanSwiftBic)
        setCurrency(validation.cleanCurrency)
        setReturnUrlInput(validation.normalizedReturnUrl)
        setSnapshot((prev) => ({
          ...prev,
          backendConnected: false,
          b007SandboxAvailable: false,
          provider: validation.provider,
          environment: 'DRAFT',
          publicClientId: validation.cleanClientId,
          apiSecretMask: validation.nextApiSecretMask,
          webhookSecretMask: validation.nextWebhookSecretMask,
          beneficiaryBankName: validation.cleanBankName,
          accountHolder: validation.cleanAccountHolder,
          swiftBic: validation.cleanSwiftBic,
          currency: validation.cleanCurrency,
          wireAccountMask: validation.nextWireAccountMask,
          returnUrl: validation.normalizedReturnUrl,
          sandboxDiagnostics: evaluateSandboxWebhookDiagnostics({
            b007SandboxAvailable: false,
            tested: false,
          }),
        }))
        setSaveFeedbackMode('draft')
        return
      }

      if (!res.ok) {
        const refusal = (await res.json().catch(() => ({}))) as { reason?: string }
        const asked = STEP_UP_REASONS[refusal.reason ?? '']
        setStepUp(asked ?? null)
        if (!asked) setFormErrors({ submit: refusal.reason === 'provider_not_available' ? 'PROVIDER_NOT_AVAILABLE' : 'SAVE_FAILED' })
        return
      }

      setStepUp(null)
      const body = (await res.json().catch(() => ({}))) as { connection?: PspOnboardingSnapshotInput } & PspOnboardingSnapshotInput
      const rawConn = body.connection ?? body
      const nextNormalized = normalizePspOnboardingSnapshot({
        id: rawConn.id ?? snapshot.rawConnectionId,
        backendConnected: rawConn.backendConnected ?? true,
        b007SandboxAvailable: rawConn.b007SandboxAvailable ?? snapshot.b007SandboxAvailable,
        provider: rawConn.provider ?? validation.provider,
        environment: rawConn.environment ?? (snapshot.b007SandboxAvailable ? 'SANDBOX' : 'DRAFT'),
        kybTier: rawConn.kybTier ?? snapshot.kybTier,
        complianceTermsSigned: rawConn.complianceTermsSigned ?? snapshot.complianceTermsSigned,
        publicClientId: rawConn.publicClientId ?? validation.cleanClientId,
        apiSecretMask: rawConn.apiSecretMask ?? validation.nextApiSecretMask,
        webhookSecretMask: rawConn.webhookSecretMask ?? validation.nextWebhookSecretMask,
        beneficiaryBankName: rawConn.beneficiaryBankName ?? validation.cleanBankName,
        accountHolder: rawConn.accountHolder ?? validation.cleanAccountHolder,
        swiftBic: rawConn.swiftBic ?? validation.cleanSwiftBic,
        currency: rawConn.currency ?? validation.cleanCurrency,
        wireAccountMask: rawConn.wireAccountMask ?? validation.nextWireAccountMask,
        returnUrl: rawConn.returnUrl ?? validation.normalizedReturnUrl,
        sandbox: rawConn.sandbox ?? {
          tested: snapshot.sandboxDiagnostics.state === 'RD46_INCOMPLETE' || snapshot.sandboxDiagnostics.state === 'RD47_VERIFIED',
          verifiedWebhooks: snapshot.sandboxDiagnostics.verifiedWebhooks,
          missingWebhooks: snapshot.sandboxDiagnostics.missingWebhooks,
          verifiedAtIso: snapshot.sandboxDiagnostics.verifiedAtIso,
        },
        liveActivatedAtIso: rawConn.liveActivatedAtIso ?? snapshot.liveActivatedAtIso,
      })

      clearPlaintextInputs()
      setSnapshot(nextNormalized)
      setPublicClientId(nextNormalized.publicClientId)
      setBeneficiaryBankName(nextNormalized.beneficiaryBankName)
      setAccountHolder(nextNormalized.accountHolder)
      setSwiftBic(nextNormalized.swiftBic)
      setCurrency(nextNormalized.currency)
      setReturnUrlInput(nextNormalized.returnUrl)
      setSaveFeedbackMode(nextNormalized.b007SandboxAvailable ? 'saved' : 'draft')
    } catch {
      setFormErrors({ submit: 'SAVE_FAILED' })
    } finally {
      setSavingCredentials(false)
    }
  }

  const handleRunSandboxTest = async () => {
    if (sandboxTesting || !snapshot.b007SandboxAvailable) return
    setSandboxTesting(true)
    setSandboxRequestError(false)
    try {
      const res = await fetch(`/api/merchant/psp/connections/${encodeURIComponent(snapshot.rawConnectionId)}/sandbox-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ provider: snapshot.provider }),
      })

      const body = (await res.json().catch(() => ({}))) as {
        b007SandboxAvailable?: boolean
        status?: string
        verifiedWebhooks?: readonly string[]
        missingWebhooks?: readonly string[]
        verifiedAtIso?: string | null
      }

      if (res.status === 404 || res.status === 501 || res.status === 503 || body.b007SandboxAvailable === false) {
        setSnapshot((prev) => ({
          ...prev,
          b007SandboxAvailable: false,
          sandboxDiagnostics: evaluateSandboxWebhookDiagnostics({
            b007SandboxAvailable: false,
            tested: false,
          }),
        }))
        return
      }

      if (!res.ok) {
        setSandboxRequestError(true)
        return
      }

      const nextDiagnostics = evaluateSandboxWebhookDiagnostics({
        b007SandboxAvailable: true,
        tested: true,
        verifiedWebhooks: body.verifiedWebhooks,
        missingWebhooks: body.missingWebhooks,
        verifiedAtIso: body.verifiedAtIso ?? effectiveNowIso,
      })

      setSnapshot((prev) => ({
        ...prev,
        environment: prev.environment === 'LIVE' ? 'LIVE' : 'SANDBOX',
        sandboxDiagnostics: nextDiagnostics,
      }))
    } catch {
      setSandboxRequestError(true)
    } finally {
      setSandboxTesting(false)
    }
  }

  const rd45 = evaluateRd45GoLiveChecklist({
    kybTier: snapshot.kybTier,
    sandboxState: snapshot.sandboxDiagnostics.state,
    complianceTermsSigned: snapshot.complianceTermsSigned,
  })

  const handleOpenGoLiveDialog = () => {
    if (!rd45.allPassed || snapshot.environment === 'LIVE') return
    setTotpCode('')
    setOx01Failed(false)
    setGoLiveDialogOpen(true)
  }

  const handleConfirmGoLiveStepUp = async (event?: FormEvent) => {
    event?.preventDefault()
    if (goLiveSubmitting) return

    const codeCheck = validateOx01TotpCode(totpCode)
    if (!codeCheck.ok) {
      setOx01Failed(true)
      return
    }

    if (verifyTotpCode) {
      try {
        const verified = await verifyTotpCode(codeCheck.code)
        if (!verified) {
          setOx01Failed(true)
          return
        }
      } catch {
        setOx01Failed(true)
        return
      }
    }

    setGoLiveSubmitting(true)
    try {
      const res = await fetch(`/api/merchant/psp/connections/${encodeURIComponent(snapshot.rawConnectionId)}/go-live`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Step-Up-Code': codeCheck.code,
        },
        body: JSON.stringify({
          provider: snapshot.provider,
          complianceTermsSigned: true,
        }),
      })

      if (res.status === 401 || res.status === 403 || !res.ok) {
        setOx01Failed(true)
        return
      }

      const body = (await res.json().catch(() => ({}))) as {
        receiptId?: string
        liveActivatedAtIso?: string
      }

      const activatedIso = body.liveActivatedAtIso ?? effectiveNowIso
      const receiptShortRef = toShortPspRef(body.receiptId ?? `${snapshot.rawConnectionId}-golive`, 'GLV')

      setSnapshot((prev) => ({
        ...prev,
        environment: 'LIVE',
        liveActivatedAtIso: activatedIso,
      }))
      setLiveReceipt({
        receiptShortRef,
        providerCode: snapshot.provider,
        activatedAtDisplay: formatPspTimestamp(activatedIso, locale),
      })
      setOx01Failed(false)
      setGoLiveDialogOpen(false)
    } catch {
      setOx01Failed(true)
    } finally {
      setGoLiveSubmitting(false)
    }
  }

  const formHeadingId = `${baseId}-form-heading`
  const clientIdInputId = `${baseId}-client-id`
  const clientIdErrorId = `${baseId}-client-id-err`
  const apiSecretInputId = `${baseId}-api-secret`
  const apiSecretHintId = `${baseId}-api-secret-hint`
  const apiSecretErrorId = `${baseId}-api-secret-err`
  const webhookSecretInputId = `${baseId}-wh-secret`
  const webhookSecretHintId = `${baseId}-wh-secret-hint`
  const webhookSecretErrorId = `${baseId}-wh-secret-err`
  const bankNameInputId = `${baseId}-bank-name`
  const bankNameErrorId = `${baseId}-bank-name-err`
  const accountHolderInputId = `${baseId}-account-holder`
  const accountHolderErrorId = `${baseId}-account-holder-err`
  const swiftInputId = `${baseId}-swift-bic`
  const swiftErrorId = `${baseId}-swift-bic-err`
  const currencySelectId = `${baseId}-wire-currency`
  const wireSecretInputId = `${baseId}-wire-api-secret`
  const wireAccountHintId = `${baseId}-wire-account-hint`
  const wireAccountErrorId = `${baseId}-wire-account-err`
  const returnUrlInputId = `${baseId}-return-url`
  const returnUrlHintId = `${baseId}-return-url-hint`
  const returnUrlErrorId = `${baseId}-return-url-err`
  const saveCodeInputId = `${baseId}-save-totp`
  const saveCodeHintId = `${baseId}-save-totp-hint`
  const b007PendingNoticeId = `${baseId}-b007-pending-reason`
  const termsCheckboxId = `${baseId}-compliance-terms`
  const goLiveBlockerId = `${baseId}-go-live-blockers`
  const ox01InputId = `${baseId}-ox01-totp`
  const ox01HintId = `${baseId}-ox01-hint`
  const ox01ErrorId = `${baseId}-ox01-error`

  // 显式透传关闭自动填充，满足外部支付机构只写密钥安全红线（非用户账号登录密码）
  const secretAutoCompleteOff = 'off' as string

  if (loadState === 'loading') {
    return (
      <section
        data-psp-state="loading"
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <p role="status" className="type-body-strong text-ink">
          {copy.states.loadingTitle}
        </p>
        <p className="type-caption text-ink-muted">{copy.states.loadingDescription}</p>
      </section>
    )
  }

  if (loadState === 'forbidden') {
    return (
      <section
        data-psp-state="forbidden"
        role="alert"
        className="space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <p className="type-caption font-semibold text-warn">{copy.states.forbiddenBadge}</p>
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenDescription}</p>
      </section>
    )
  }

  if (loadState === 'error') {
    return (
      <section
        data-psp-state="error"
        role="alert"
        className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1.5">
          <p className="type-caption font-semibold text-danger">{copy.states.errorBadge}</p>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.errorTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.errorDescription}</p>
        </div>
        <div>
          <Button type="button" data-action="retry-load" onClick={() => void loadConnections()} className="ui-press-primary min-h-11">
            {copy.states.retryLoad}
          </Button>
        </div>
      </section>
    )
  }

  const isWireChannel = provider === 'OFFLINE_WIRE'
  const payoutCopy = locale === 'en' ? payoutEn : payoutZh
  const activeApiMask = snapshot.provider === provider ? snapshot.apiSecretMask : null
  const activeWebhookMask = snapshot.provider === provider ? snapshot.webhookSecretMask : null
  const activeWireMask = snapshot.provider === provider ? snapshot.wireAccountMask : null
  const isLive = snapshot.environment === 'LIVE'
  const maskPrefix = snapshot.backendConnected ? copy.formSection.savedMaskPrefix : copy.formSection.unsavedMaskPrefix

  const describeWebhookEvent = (eventCode: string): string => {
    const map = copy.sandboxSection.webhookDescriptions as Record<string, string | undefined>
    return map[eventCode] ?? eventCode
  }

  return (
    <div data-psp-state="ready" className="min-w-0 space-y-6">
      {/* 后端未接入诚实横幅 */}
      {!snapshot.backendConnected ? (
        <div
          role="status"
          data-backend-status="unconnected"
          className="space-y-1.5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink"
        >
          <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.states.backendUnconnectedTitle}</p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.states.backendUnconnectedBody}</p>
        </div>
      ) : null}

      {/* 正式环境启用成功回执 */}
      {liveReceipt ? (
        <div
          role="status"
          data-slot="go-live-receipt"
          className="space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-5 text-ink shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-3 py-1 type-caption font-semibold text-ok">
              <Icon name="check" size={14} />
              {copy.goLiveSection.liveReceiptBadge}
            </span>
          </div>
          <div className="space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.goLiveSection.liveReceiptTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.goLiveSection.liveReceiptBody}</p>
          </div>
          <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-3">
            <DataRow label={copy.goLiveSection.liveReceiptRefLabel} value={liveReceipt.receiptShortRef} />
            <DataRow label={copy.goLiveSection.liveReceiptChannelLabel} value={copy.providers[liveReceipt.providerCode].name} />
            <DataRow label={copy.goLiveSection.liveReceiptActivatedAtLabel} value={<ReaderTime value={liveReceipt.activatedAtDisplay} />} />
          </div>
        </div>
      ) : null}

      {/* 模块 1：渠道选择与只写掩码凭据配置表单 */}
      <section className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={formHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.formSection.heading}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.formSection.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 font-mono type-caption text-ink-muted">
              {copy.formSection.connectionRefLabel}: {snapshot.connectionShortRef}
            </span>
            <span
              data-environment-badge={snapshot.environment}
              className={cn(
                'inline-flex items-center rounded-[var(--radius-pill)] px-3 py-1 type-caption font-semibold',
                isLive ? 'bg-ok-soft text-ok' : snapshot.environment === 'SANDBOX' ? 'bg-brand-soft text-brand-strong' : 'bg-surface-muted text-ink-muted',
              )}
            >
              {copy.formSection.environmentLabel}: {copy.environments[snapshot.environment]}
            </span>
          </div>
        </div>

        <form
          data-slot="psp-credentials-form"
          method="post"
          action="#"
          aria-labelledby={formHeadingId}
          onSubmit={(e) => void handleSaveCredentials(e)}
          noValidate
          className="min-w-0 space-y-5"
        >
          <fieldset className="min-w-0 space-y-3">
            <legend className="type-body-strong text-ink">{copy.formSection.providerLegend}</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {PSP_PROVIDERS.map((code) => {
                const providerCopy = copy.providers[code]
                const selected = provider === code
                const radioId = `${baseId}-provider-${code.toLowerCase()}`
                return (
                  <div
                    key={code}
                    data-provider-card={code}
                    className={cn(
                      'min-w-0 rounded-[var(--radius-control)] border p-3.5 ui-interactive',
                      selected ? 'border-brand bg-brand-soft' : 'border-line bg-canvas hover:bg-surface-hover',
                    )}
                  >
                    <div className="flex min-h-11 items-start gap-3">
                      <input
                        id={radioId}
                        type="radio"
                        name="pspProvider"
                        value={code}
                        checked={selected}
                        onChange={() => handleProviderChange(code)}
                        className="mt-1 size-4 shrink-0 cursor-pointer"
                      />
                      <label htmlFor={radioId} className="min-h-11 min-w-0 flex-1 cursor-pointer space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{providerCopy.name}</span>
                          <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 type-caption text-ink-muted">
                            {providerCopy.badge}
                          </span>
                          {!isAvailableProvider(code) ? (
                            <span
                              data-provider-unavailable=""
                              className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 type-caption font-semibold text-warn"
                            >
                              {code === 'OFFLINE_WIRE' ? payoutCopy.wireBadge : copy.formSection.notAvailableBadge}
                            </span>
                          ) : null}
                        </span>
                        <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">{providerCopy.summary}</span>
                      </label>
                    </div>
                  </div>
                )
              })}
            </div>
          </fieldset>

          {!isAvailableProvider(provider) && !(isWireChannel && bankFormAbove) ? (
            <p
              role="status"
              data-slot="provider-not-available"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 type-caption text-ink"
            >
              {isWireChannel ? payoutCopy.wireNotice : copy.formSection.notAvailableNotice}
            </p>
          ) : null}

          {isWireChannel && bankFormAbove ? (
            <p data-bank-form-above="" className="type-caption text-ink [overflow-wrap:anywhere]">
              {payoutCopy.wireAbove}{' '}
              <a href="#payout-account" className="inline-flex min-h-11 items-center underline">
                {payoutCopy.wireHereLink}
              </a>
            </p>
          ) : !isWireChannel ? (
            <div className="grid grid-cols-1 gap-4">
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={clientIdInputId} className="block type-body-strong text-ink">
                  {copy.formSection.clientIdLabel}
                </label>
                <input
                  id={clientIdInputId}
                  name="publicClientId"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={copy.formSection.clientIdPlaceholder}
                  value={publicClientId}
                  aria-invalid={formErrors.publicClientId ? 'true' : 'false'}
                  aria-describedby={formErrors.publicClientId ? clientIdErrorId : undefined}
                  onChange={(e) => {
                    setPublicClientId(e.target.value)
                    if (formErrors.publicClientId) setFormErrors((prev) => ({ ...prev, publicClientId: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                />
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.formSection.clientIdHint}</p>
                {formErrors.publicClientId ? (
                  <p id={clientIdErrorId} data-error-for="publicClientId" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.publicClientId]}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor={apiSecretInputId} className="block type-body-strong text-ink">
                      {copy.formSection.apiSecretFieldLabel}
                    </label>
                    <span
                      data-secret-mask="api-secret"
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 font-mono type-caption text-ink-muted"
                    >
                      {activeApiMask ? `${maskPrefix} ${activeApiMask}` : copy.formSection.unconfiguredMaskText}
                    </span>
                  </div>
                  <input
                    id={apiSecretInputId}
                    name="apiSecret"
                    type="password"
                    autoComplete={secretAutoCompleteOff}
                    spellCheck={false}
                    data-secret-input="api-secret"
                    placeholder={activeApiMask ? copy.formSection.apiSecretRotatePlaceholder : copy.formSection.apiSecretFieldPlaceholder}
                    value={apiSecretInput}
                    aria-invalid={formErrors.apiSecret ? 'true' : 'false'}
                    aria-describedby={formErrors.apiSecret ? `${apiSecretHintId} ${apiSecretErrorId}` : apiSecretHintId}
                    onChange={(e) => {
                      setApiSecretInput(e.target.value)
                      if (formErrors.apiSecret) setFormErrors((prev) => ({ ...prev, apiSecret: undefined }))
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                  />
                  <p id={apiSecretHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.formSection.apiSecretFieldHint}
                  </p>
                  {formErrors.apiSecret ? (
                    <p id={apiSecretErrorId} data-error-for="apiSecret" role="alert" className="type-caption font-medium text-danger">
                      {copy.formSection.errors[formErrors.apiSecret]}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor={webhookSecretInputId} className="block type-body-strong text-ink">
                      {copy.formSection.webhookSecretFieldLabel}
                    </label>
                    <span
                      data-secret-mask="webhook-secret"
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 font-mono type-caption text-ink-muted"
                    >
                      {activeWebhookMask ? `${maskPrefix} ${activeWebhookMask}` : copy.formSection.unconfiguredMaskText}
                    </span>
                  </div>
                  <input
                    id={webhookSecretInputId}
                    name="webhookSecret"
                    type="password"
                    autoComplete={secretAutoCompleteOff}
                    spellCheck={false}
                    data-secret-input="webhook-secret"
                    placeholder={activeWebhookMask ? copy.formSection.webhookSecretRotatePlaceholder : copy.formSection.webhookSecretFieldPlaceholder}
                    value={webhookSecretInput}
                    aria-invalid={formErrors.webhookSecret ? 'true' : 'false'}
                    aria-describedby={formErrors.webhookSecret ? `${webhookSecretHintId} ${webhookSecretErrorId}` : webhookSecretHintId}
                    onChange={(e) => {
                      setWebhookSecretInput(e.target.value)
                      if (formErrors.webhookSecret) setFormErrors((prev) => ({ ...prev, webhookSecret: undefined }))
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                  />
                  <p id={webhookSecretHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.formSection.webhookSecretFieldHint}
                  </p>
                  {formErrors.webhookSecret ? (
                    <p id={webhookSecretErrorId} data-error-for="webhookSecret" role="alert" className="type-caption font-medium text-danger">
                      {copy.formSection.errors[formErrors.webhookSecret]}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <p className="type-caption text-ink md:col-span-2 [overflow-wrap:anywhere]">
                {payoutCopy.wireHere}{' '}
                <a href="#payout-account" className="inline-flex min-h-11 items-center underline">
                  {payoutCopy.wireHereLink}
                </a>
              </p>
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={bankNameInputId} className="block type-body-strong text-ink">
                  {copy.formSection.bankNameLabel}
                </label>
                <input
                  id={bankNameInputId}
                  name="beneficiaryBankName"
                  type="text"
                  autoComplete="off"
                  placeholder={copy.formSection.bankNamePlaceholder}
                  value={beneficiaryBankName}
                  aria-invalid={formErrors.beneficiaryBankName ? 'true' : 'false'}
                  aria-describedby={formErrors.beneficiaryBankName ? bankNameErrorId : undefined}
                  onChange={(e) => {
                    setBeneficiaryBankName(e.target.value)
                    if (formErrors.beneficiaryBankName) setFormErrors((prev) => ({ ...prev, beneficiaryBankName: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
                />
                {formErrors.beneficiaryBankName ? (
                  <p id={bankNameErrorId} data-error-for="beneficiaryBankName" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.beneficiaryBankName]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={accountHolderInputId} className="block type-body-strong text-ink">
                  {copy.formSection.accountHolderLabel}
                </label>
                <input
                  id={accountHolderInputId}
                  name="accountHolder"
                  type="text"
                  autoComplete="organization"
                  placeholder={copy.formSection.accountHolderPlaceholder}
                  value={accountHolder}
                  aria-invalid={formErrors.accountHolder ? 'true' : 'false'}
                  aria-describedby={formErrors.accountHolder ? accountHolderErrorId : undefined}
                  onChange={(e) => {
                    setAccountHolder(e.target.value)
                    if (formErrors.accountHolder) setFormErrors((prev) => ({ ...prev, accountHolder: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
                />
                {formErrors.accountHolder ? (
                  <p id={accountHolderErrorId} data-error-for="accountHolder" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.accountHolder]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={swiftInputId} className="block type-body-strong text-ink">
                  {copy.formSection.swiftBicLabel}
                </label>
                <input
                  id={swiftInputId}
                  name="swiftBic"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={11}
                  placeholder={copy.formSection.swiftBicPlaceholder}
                  value={swiftBic}
                  aria-invalid={formErrors.swiftBic ? 'true' : 'false'}
                  aria-describedby={formErrors.swiftBic ? swiftErrorId : undefined}
                  onChange={(e) => {
                    setSwiftBic(e.target.value)
                    if (formErrors.swiftBic) setFormErrors((prev) => ({ ...prev, swiftBic: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono uppercase type-body text-ink"
                />
                <p className="type-caption text-ink-muted">{copy.formSection.swiftBicHint}</p>
                {formErrors.swiftBic ? (
                  <p id={swiftErrorId} data-error-for="swiftBic" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.swiftBic]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={currencySelectId} className="block type-body-strong text-ink">
                  {copy.formSection.currencyLabel}
                </label>
                <select
                  id={currencySelectId}
                  name="currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
                >
                  {SUPPORTED_WIRE_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 space-y-1.5 md:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={wireSecretInputId} className="block type-body-strong text-ink">
                    {copy.formSection.wireAccountFieldLabel}
                  </label>
                  <span
                    data-secret-mask="wire-account"
                    className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 font-mono type-caption text-ink-muted"
                  >
                    {activeWireMask ? `${maskPrefix} ${activeWireMask}` : copy.formSection.unconfiguredMaskText}
                  </span>
                </div>
                <input
                  id={wireSecretInputId}
                  name="wireApiKey"
                  type="password"
                  autoComplete={secretAutoCompleteOff}
                  spellCheck={false}
                  data-secret-input="wire-account"
                  placeholder={activeWireMask ? copy.formSection.wireAccountRotatePlaceholder : copy.formSection.wireAccountFieldPlaceholder}
                  value={wireAccountInput}
                  aria-invalid={formErrors.wireAccount ? 'true' : 'false'}
                  aria-describedby={formErrors.wireAccount ? `${wireAccountHintId} ${wireAccountErrorId}` : wireAccountHintId}
                  onChange={(e) => {
                    setWireAccountInput(e.target.value)
                    if (formErrors.wireAccount) setFormErrors((prev) => ({ ...prev, wireAccount: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                />
                <p id={wireAccountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.formSection.wireAccountFieldHint}
                </p>
                {formErrors.wireAccount ? (
                  <p id={wireAccountErrorId} data-error-for="wireAccount" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.wireAccount]}
                  </p>
                ) : null}
              </div>
            </div>
          )}

          {isWireChannel && bankFormAbove ? null : (
            <>
              {/* HTTPS 白名单回跳地址 */}
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={returnUrlInputId} className="block type-body-strong text-ink">
                  {copy.formSection.returnUrlLabel}
                </label>
                <input
                  id={returnUrlInputId}
                  name="returnUrl"
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  data-input="return-url"
                  placeholder={copy.formSection.returnUrlPlaceholder}
                  value={returnUrlInput}
                  aria-invalid={formErrors.returnUrl ? 'true' : 'false'}
                  aria-describedby={formErrors.returnUrl ? `${returnUrlHintId} ${returnUrlErrorId}` : returnUrlHintId}
                  onChange={(e) => {
                    setReturnUrlInput(e.target.value)
                    if (formErrors.returnUrl) setFormErrors((prev) => ({ ...prev, returnUrl: undefined }))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                />
                <p id={returnUrlHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.formSection.returnUrlHint}
                </p>
                {formErrors.returnUrl ? (
                  <p id={returnUrlErrorId} data-error-for="returnUrl" role="alert" className="type-caption font-medium text-danger">
                    {copy.formSection.errors[formErrors.returnUrl]}
                  </p>
                ) : null}
              </div>

              {stepUp === 'required' || stepUp === 'failed' ? (
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={saveCodeInputId} className="block type-body-strong text-ink">
                    {copy.stepUpDialog.totpFieldLabel}
                  </label>
                  <OneTimeCodeInput
                    ref={saveCodeRef}
                    id={saveCodeInputId}
                    name="saveStepUpCode"
                    autoComplete="one-time-code"
                    data-input="save-totp"
                    value={saveCode}
                    aria-invalid={stepUp === 'failed' ? 'true' : 'false'}
                    aria-describedby={saveCodeHintId}
                    onChange={setSaveCode}
                  />
                  <p
                    id={saveCodeHintId}
                    role="alert"
                    className={cn('type-caption [overflow-wrap:anywhere]', stepUp === 'failed' ? 'font-medium text-danger' : 'text-ink-muted')}
                  >
                    {stepUp === 'failed' ? copy.formSection.stepUpFailed : copy.formSection.stepUpRequired}
                  </p>
                </div>
              ) : null}

              {stepUp === 'locked' ? (
                <p role="alert" className="type-caption font-medium text-danger">
                  {copy.formSection.stepUpLocked}
                </p>
              ) : null}

              {stepUp === 'setup' ? (
                <div
                  role="alert"
                  data-slot="two-factor-required"
                  className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
                >
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.formSection.twoFactorRequired}</p>
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/settings/two-factor" className="min-h-11">
                      {copy.formSection.twoFactorLink}
                    </Link>
                  </Button>
                </div>
              ) : null}

              {formErrors.submit ? (
                <p role="alert" className="type-caption font-medium text-danger">
                  {copy.formSection.errors[formErrors.submit]}
                </p>
              ) : null}

              {saveFeedbackMode === 'saved' ? (
                <div
                  role="status"
                  data-slot="credentials-saved-notice"
                  className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-ink"
                >
                  <p className="type-body-strong text-ok [overflow-wrap:anywhere]">{copy.formSection.savedNoticeTitle}</p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.formSection.savedNoticeBody}</p>
                </div>
              ) : null}

              {saveFeedbackMode === 'draft' ? (
                <div
                  role="status"
                  data-slot="credentials-draft-notice"
                  className="space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 text-ink"
                >
                  <p className="type-body-strong text-info [overflow-wrap:anywhere]">
                    {snapshot.backendConnected ? copy.formSection.draftSavedNoticeTitle : copy.formSection.notSavedNoticeTitle}
                  </p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {snapshot.backendConnected ? copy.formSection.draftSavedNoticeBody : copy.formSection.notSavedNoticeBody}
                  </p>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <p className="min-w-0 flex-1 type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.formSection.writeOnlySecurityNote}</p>
                <Button type="submit" data-action="save-credentials" disabled={savingCredentials} className="ui-press-primary min-h-11">
                  {savingCredentials ? copy.formSection.savingBtn : copy.formSection.saveBtn}
                </Button>
              </div>
            </>
          )}
        </form>
      </section>

      {/* 模块 2：沙箱测试收款与 Webhook 完整性诊断（B-007 / RD46 / RD47） */}
      <section
        data-section="sandbox-diagnostics"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.sandboxSection.heading}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.sandboxSection.description}</p>
          </div>
          <Button
            type="button"
            variant={snapshot.b007SandboxAvailable ? 'default' : 'outline'}
            data-action="run-sandbox-test"
            disabled={!snapshot.b007SandboxAvailable || sandboxTesting}
            aria-describedby={!snapshot.b007SandboxAvailable ? b007PendingNoticeId : undefined}
            onClick={() => void handleRunSandboxTest()}
            className="min-h-11"
          >
            {!snapshot.b007SandboxAvailable
              ? copy.sandboxSection.pendingPlatformBtn
              : sandboxTesting
                ? copy.sandboxSection.testingBtn
                : copy.sandboxSection.runTestBtn}
          </Button>
        </div>

        {sandboxRequestError ? (
          <p role="alert" className="type-caption font-medium text-danger">
            {copy.sandboxSection.testErrorNotice}
          </p>
        ) : null}

        {snapshot.sandboxDiagnostics.state === 'B007_PENDING_PLATFORM' ? (
          <div
            id={b007PendingNoticeId}
            role="status"
            data-b007-state="pending-platform"
            className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4 text-ink"
          >
            <div className="flex items-center gap-2">
              <Icon name="clock" size={16} className="shrink-0 text-warn" />
              <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.sandboxSection.pendingPlatformTitle}</p>
            </div>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.sandboxSection.pendingPlatformBody}</p>
          </div>
        ) : null}

        {snapshot.sandboxDiagnostics.state === 'UNTESTED' ? (
          <div data-sandbox-state="untested" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.sandboxSection.untestedTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.sandboxSection.untestedBody}</p>
          </div>
        ) : null}

        {snapshot.sandboxDiagnostics.state === 'RD46_INCOMPLETE' ? (
          <div role="alert" data-rd-frame="RD46" className="space-y-4 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-ink">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-semibold text-danger">
                <Icon name="alertTriangle" size={14} />
                {copy.sandboxSection.incompleteBadge}
              </span>
              <h3 className="type-body-strong text-danger [overflow-wrap:anywhere]">{copy.sandboxSection.incompleteTitle}</h3>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.sandboxSection.incompleteBody}</p>
            </div>

            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <p className="type-caption font-semibold text-ink">{copy.sandboxSection.missingEventsHeading}</p>
              <ul data-slot="missing-webhook-list" className="space-y-2">
                {snapshot.sandboxDiagnostics.missingWebhooks.map((evt) => (
                  <li
                    key={evt}
                    data-webhook-event={evt}
                    className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-2 last:border-b-0 last:pb-0"
                  >
                    <code className="rounded bg-danger-soft px-2 py-0.5 font-mono text-xs font-semibold text-danger [overflow-wrap:anywhere]">{evt}</code>
                    <span className="min-w-0 flex-1 text-right type-caption text-ink-muted [overflow-wrap:anywhere]">{describeWebhookEvent(evt)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div data-slot="rd46-remediation" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <p className="type-caption font-semibold text-ink">{copy.sandboxSection.remediationTitle}</p>
              <ol className="list-decimal space-y-1 pl-5 type-caption text-ink-muted">
                {copy.sandboxSection.remediationSteps.map((step) => (
                  <li key={step} className="[overflow-wrap:anywhere]">
                    {step}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        ) : null}

        {snapshot.sandboxDiagnostics.state === 'RD47_VERIFIED' ? (
          <div role="status" data-rd-frame="RD47" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-ink">
            <div data-slot="rd47-verified-receipt" className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-semibold text-ok">
                  <Icon name="check" size={14} />
                  {copy.sandboxSection.verifiedBadge}
                </span>
                <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.sandboxSection.verifiedTitle}</h3>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.sandboxSection.verifiedBody}</p>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-right">
                <p className="type-caption text-ink-subtle">{copy.sandboxSection.verifiedAtLabel}</p>
                <p data-slot="rd47-verified-at" className="font-mono type-caption font-semibold text-ink">
                  <ReaderTime value={formatPspTimestamp(snapshot.sandboxDiagnostics.verifiedAtIso ?? effectiveNowIso, locale)} />
                </p>
              </div>
            </div>

            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="type-caption font-medium text-ink-muted">{copy.sandboxSection.verifiedEventsHeading}</p>
              <div className="flex flex-wrap gap-2">
                {(snapshot.sandboxDiagnostics.verifiedWebhooks.length > 0
                  ? snapshot.sandboxDiagnostics.verifiedWebhooks
                  : (REQUIRED_PSP_WEBHOOK_EVENTS as readonly PspWebhookEventCode[])
                ).map((evt) => (
                  <span
                    key={evt}
                    data-verified-webhook={evt}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 font-mono text-xs text-ok"
                  >
                    <Icon name="check" size={12} />
                    {evt}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 模块 3：RD45 切换正式环境三项门禁与 OX01 动态口令触发区 */}
      <section data-rd-frame="RD45" className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.goLiveSection.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.goLiveSection.description}</p>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {/* 门禁 1：KYB 信任等级 */}
          <div
            data-gate="kyb"
            data-gate-passed={rd45.kybPassed ? 'true' : 'false'}
            className={cn(
              'flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border p-4',
              rd45.kybPassed ? 'border-ok/30 bg-ok-soft' : 'border-line bg-canvas',
            )}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.goLiveSection.gates.kybTitle}</p>
                <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono type-caption font-semibold text-ink">
                  {copy.goLiveSection.gates.kybTierPrefix} {snapshot.kybTier}
                </span>
              </div>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {rd45.kybPassed ? copy.goLiveSection.gates.kybPassedHint : copy.goLiveSection.gates.kybBlockedHint}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!rd45.kybPassed ? (
                <Button asChild variant="outline" className="min-h-11">
                  <Link href="/settings/verification" className="min-h-11">
                    {copy.goLiveSection.gates.kybActionLink}
                  </Link>
                </Button>
              ) : null}
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-3 py-1 type-caption font-semibold',
                  rd45.kybPassed ? 'bg-surface text-ok' : 'bg-warn-soft text-warn',
                )}
              >
                <Icon name={rd45.kybPassed ? 'check' : 'alertTriangle'} size={14} />
                {rd45.kybPassed ? copy.goLiveSection.statusPassed : copy.goLiveSection.statusBlocked}
              </span>
            </div>
          </div>

          {/* 门禁 2：RD47 沙箱测试通过 */}
          <div
            data-gate="sandbox"
            data-gate-passed={rd45.sandboxPassed ? 'true' : 'false'}
            className={cn(
              'flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border p-4',
              rd45.sandboxPassed ? 'border-ok/30 bg-ok-soft' : 'border-line bg-canvas',
            )}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.goLiveSection.sandboxGate.title}</p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {rd45.sandboxPassed ? copy.goLiveSection.sandboxGate.passedHint : copy.goLiveSection.sandboxGate.blockedHint}
              </p>
            </div>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-3 py-1 type-caption font-semibold',
                rd45.sandboxPassed ? 'bg-surface text-ok' : 'bg-warn-soft text-warn',
              )}
            >
              <Icon name={rd45.sandboxPassed ? 'check' : 'alertTriangle'} size={14} />
              {rd45.sandboxPassed ? copy.goLiveSection.statusPassed : copy.goLiveSection.statusBlocked}
            </span>
          </div>

          {/* 门禁 3：跨境收款合规条款签署 */}
          <div
            data-gate="terms"
            data-gate-passed={rd45.termsPassed ? 'true' : 'false'}
            className={cn('space-y-2.5 rounded-[var(--radius-control)] border p-4', rd45.termsPassed ? 'border-ok/30 bg-ok-soft' : 'border-line bg-canvas')}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.goLiveSection.termsGate.title}</p>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {rd45.termsPassed ? copy.goLiveSection.termsGate.passedHint : copy.goLiveSection.termsGate.blockedHint}
                </p>
              </div>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-3 py-1 type-caption font-semibold',
                  rd45.termsPassed ? 'bg-surface text-ok' : 'bg-warn-soft text-warn',
                )}
              >
                <Icon name={rd45.termsPassed ? 'check' : 'alertTriangle'} size={14} />
                {rd45.termsPassed ? copy.goLiveSection.statusPassed : copy.goLiveSection.statusBlocked}
              </span>
            </div>

            <div className="flex min-h-11 items-start gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <input
                id={termsCheckboxId}
                name="complianceTermsSigned"
                type="checkbox"
                data-control="compliance-terms-checkbox"
                checked={snapshot.complianceTermsSigned}
                disabled={isLive}
                onChange={(e) => {
                  const checked = e.target.checked
                  setSnapshot((prev) => ({ ...prev, complianceTermsSigned: checked }))
                }}
                className="mt-1 size-4 shrink-0 cursor-pointer"
              />
              <label htmlFor={termsCheckboxId} className="min-h-11 min-w-0 flex-1 cursor-pointer type-caption text-ink [overflow-wrap:anywhere]">
                {copy.goLiveSection.termsGate.checkboxLabel}
              </label>
            </div>
          </div>
        </div>

        {/* 未通过门禁原因说明（与 Go Live 按钮 aria-describedby 严格绑定） */}
        {!isLive && !rd45.allPassed ? (
          <div
            id={goLiveBlockerId}
            data-slot="go-live-blocker-reasons"
            className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4 text-ink"
          >
            <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.goLiveSection.blockerSummaryHeading}</p>
            <ul className="list-disc space-y-1 pl-5 type-caption text-ink-muted">
              {rd45.blockers.map((blockerCode) => (
                <li key={blockerCode} data-blocker-code={blockerCode} className="[overflow-wrap:anywhere]">
                  {copy.goLiveSection.blockerReasons[blockerCode]}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
          <Button
            type="button"
            data-action="open-go-live-dialog"
            disabled={isLive || !rd45.allPassed}
            aria-describedby={!isLive && !rd45.allPassed ? goLiveBlockerId : undefined}
            onClick={handleOpenGoLiveDialog}
            className="ui-press-primary min-h-11"
          >
            {isLive ? copy.goLiveSection.alreadyLiveBtn : copy.goLiveSection.goLiveBtn}
          </Button>
        </div>
      </section>

      {/* OX01 原生 <dialog>：6 位数字 TOTP 二次验证切正式 */}
      <PspOnboardingOverlay
        id="psp-go-live-ox01-dialog"
        open={goLiveDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !goLiveSubmitting) {
            setGoLiveDialogOpen(false)
          }
        }}
        title={copy.stepUpDialog.title}
        description={copy.stepUpDialog.description}
        closeLabel={copy.stepUpDialog.closeLabel}
        preventDismiss={goLiveSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-stepup-protocol': 'OX01' }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={goLiveSubmitting} onClick={() => setGoLiveDialogOpen(false)} className="min-h-11">
              {copy.stepUpDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="confirm-ox01-go-live"
              disabled={goLiveSubmitting}
              onClick={() => void handleConfirmGoLiveStepUp()}
              className="ui-press-primary min-h-11"
            >
              {goLiveSubmitting ? copy.stepUpDialog.submittingBtn : copy.stepUpDialog.confirmBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          {ox01Failed ? (
            <div
              id={ox01ErrorId}
              role="alert"
              data-ox01-state="failed"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
            >
              <p className="type-caption font-semibold">{copy.stepUpDialog.failedBadge}</p>
              <p className="type-body-strong [overflow-wrap:anywhere]">{copy.stepUpDialog.failedTitle}</p>
              <p className="type-caption [overflow-wrap:anywhere]">{copy.stepUpDialog.failedBody}</p>
            </div>
          ) : (
            <div data-ox01-state="prompt" className="space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 text-info">
              <p className="type-caption font-semibold">{copy.stepUpDialog.promptBadge}</p>
              <p className="type-caption [overflow-wrap:anywhere]">{copy.stepUpDialog.promptBody}</p>
            </div>
          )}

          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <DataRow label={copy.stepUpDialog.summaryChannelLabel} value={copy.providers[snapshot.provider].name} />
            <DataRow label={copy.stepUpDialog.summaryRefLabel} value={snapshot.connectionShortRef} />
            {snapshot.returnUrl ? <DataRow label={copy.stepUpDialog.summaryReturnUrlLabel} value={snapshot.returnUrl} /> : null}
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={ox01InputId} className="block type-body-strong text-ink">
              {copy.stepUpDialog.totpFieldLabel}
            </label>
            <OneTimeCodeInput
              id={ox01InputId}
              name="totpCode"
              autoComplete="one-time-code"
              data-input="ox01-totp"
              placeholder={copy.stepUpDialog.totpFieldPlaceholder}
              value={totpCode}
              aria-invalid={ox01Failed ? 'true' : 'false'}
              aria-describedby={ox01Failed ? `${ox01HintId} ${ox01ErrorId}` : ox01HintId}
              onChange={(next) => {
                setTotpCode(next)
                if (ox01Failed) setOx01Failed(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleConfirmGoLiveStepUp()
                }
              }}
            />
            <p id={ox01HintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.stepUpDialog.totpFieldHint}
            </p>
          </div>
        </div>
      </PspOnboardingOverlay>
    </div>
  )
}
