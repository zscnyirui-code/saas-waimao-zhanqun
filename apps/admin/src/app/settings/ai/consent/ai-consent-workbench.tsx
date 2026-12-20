'use client'

import { type UIEvent, useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import { useToast } from '@/components/ui/toast-viewport'
import {
  type AiConsentSnapshot,
  applyAuthoritativeSignedConsent,
  applyAuthoritativeWithdrawnConsent,
  buildDefaultAiConsentSnapshot,
  canSignAiConsent,
  computeConsentScrollPercent,
  isScrolledToConsentBottom,
  normalizeRemoteAiConsentSnapshot,
} from './ai-consent-model'
import { ConsentReaderCard } from './consent-reader-card'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { VersionDiffMemberPanel } from './version-diff-member-panel'
import { WithdrawalImpactPanel } from './withdrawal-impact-panel'

export interface AiConsentWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly initialSnapshot?: AiConsentSnapshot
  readonly autoFetch?: boolean
}

async function readAuthoritativeJsonObject(res: Response): Promise<unknown | null> {
  if (!res.ok) return null
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.includes('text/html') || contentType.includes('xml')) {
    return null
  }
  try {
    const rawText = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json())
    const trimmed = rawText.trim()
    if (!trimmed.startsWith('{')) return null
    const parsed: unknown = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function AiConsentWorkbench({ locale, initialSnapshot, autoFetch = false }: AiConsentWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()

  const [snapshot, setSnapshot] = useState<AiConsentSnapshot>(() =>
    initialSnapshot ? normalizeRemoteAiConsentSnapshot(initialSnapshot, buildDefaultAiConsentSnapshot(initialSnapshot)) : buildDefaultAiConsentSnapshot(),
  )
  const [scrolledToBottom, setScrolledToBottom] = useState(false)
  const [scrollPercent, setScrollPercent] = useState(0)
  const [acknowledged, setAcknowledged] = useState(false)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [memberConfirmNotice, setMemberConfirmNotice] = useState<string | null>(null)

  const withdrawTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!autoFetch || typeof fetch !== 'function') return
    let cancelled = false
    const loadRemote = async () => {
      try {
        const res = await fetch('/api/merchant/consents/ai-processing', { cache: 'no-store' })
        const payload = await readAuthoritativeJsonObject(res)
        if (!payload) return
        if (!cancelled) {
          setSnapshot((prev) => normalizeRemoteAiConsentSnapshot(payload, prev))
        }
      } catch {
        // 后端端点未挂载或网络暂不可达时，诚实保留初始 B-010 状态快照
      }
    }
    void loadRemote()
    return () => {
      cancelled = true
    }
  }, [autoFetch])

  const handleReaderScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const metrics = {
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }
    const percent = computeConsentScrollPercent(metrics)
    setScrollPercent((prev) => Math.max(prev, percent))
    if (isScrolledToConsentBottom(metrics)) {
      setScrolledToBottom(true)
      setScrollPercent(100)
    }
  }

  const handleRequestSign = () => {
    setActionError(null)
    if (
      !canSignAiConsent({
        legalTemplateFinalized: snapshot.legalTemplateFinalized,
        scrolledToBottom,
        acknowledged,
        isOwner: snapshot.isOwner,
        status: snapshot.status,
        submitting,
      })
    ) {
      return
    }
    setStepUpOpen(true)
  }

  const handleStepUpVerified = async (totpCode: string) => {
    if (
      !canSignAiConsent({
        legalTemplateFinalized: snapshot.legalTemplateFinalized,
        scrolledToBottom,
        acknowledged,
        isOwner: snapshot.isOwner,
        status: snapshot.status,
        submitting,
      })
    ) {
      setStepUpOpen(false)
      return
    }

    setStepUpOpen(false)
    setSubmitting(true)
    setActionError(null)

    try {
      if (typeof fetch !== 'function') {
        setActionError(copy.toasts.signUnconfirmed)
        pushToast({ tone: 'danger', message: copy.toasts.signUnconfirmed })
        return
      }

      const res = await fetch('/api/merchant/consents/ai-processing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: snapshot.currentVersion,
          totpCode,
        }),
      })

      const remotePayload = await readAuthoritativeJsonObject(res)
      const confirmedSnapshot = remotePayload !== null ? applyAuthoritativeSignedConsent(snapshot, { locale, remotePayload }) : null
      if (!confirmedSnapshot) {
        setActionError(copy.toasts.signUnconfirmed)
        pushToast({ tone: 'danger', message: copy.toasts.signUnconfirmed })
        return
      }

      setSnapshot((prev) => applyAuthoritativeSignedConsent(prev, { locale, remotePayload }) ?? prev)
      pushToast({ tone: 'success', message: copy.toasts.signedSuccess })
    } catch {
      setActionError(copy.toasts.signUnconfirmed)
      pushToast({ tone: 'danger', message: copy.toasts.signUnconfirmed })
    } finally {
      setSubmitting(false)
    }
  }

  const handleRequestWithdraw = () => {
    if (!snapshot.isOwner || snapshot.status !== 'SIGNED' || submitting) return
    setActionError(null)
    setWithdrawDialogOpen(true)
  }

  const handleConfirmWithdraw = async () => {
    if (!snapshot.isOwner || snapshot.status !== 'SIGNED') return

    if (typeof fetch !== 'function') {
      setActionError(copy.toasts.withdrawUnconfirmed)
      throw new Error(copy.toasts.withdrawUnconfirmed)
    }

    let remotePayload: unknown | null = null
    try {
      const res = await fetch('/api/merchant/consents/ai-processing/withdraw', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: snapshot.currentVersion,
        }),
      })
      remotePayload = await readAuthoritativeJsonObject(res)
    } catch {
      setActionError(copy.toasts.withdrawUnconfirmed)
      throw new Error(copy.toasts.withdrawUnconfirmed)
    }

    const confirmedSnapshot = remotePayload !== null ? applyAuthoritativeWithdrawnConsent(snapshot, { locale, remotePayload }) : null
    if (!confirmedSnapshot) {
      setActionError(copy.toasts.withdrawUnconfirmed)
      throw new Error(copy.toasts.withdrawUnconfirmed)
    }

    setSnapshot((prev) => applyAuthoritativeWithdrawnConsent(prev, { locale, remotePayload }) ?? prev)
    setActionError(null)
    setAcknowledged(false)
    pushToast({ tone: 'warn', message: copy.toasts.withdrawnNotice })
  }

  const handleConfirmMember = (_memberCode: string) => {
    if (snapshot.status !== 'SIGNED') return
    // 无服务端成员独立确认持久化时，本地点击绝不改写确认状态、不写入确认时间、不增加人数、不发新请求，也不提示成功。
    setMemberConfirmNotice(copy.memberProgress.unpersistedConfirmNotice)
  }

  const pausedConsequences = snapshot.impactEntries
    .filter((entry) => entry.outcome === 'PAUSED_ON_WITHDRAW')
    .map((entry) => `${copy.impactMatrix.items[entry.id].title}: ${copy.impactMatrix.items[entry.id].desc}`)

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <ConsentReaderCard
          copy={copy}
          snapshot={snapshot}
          scrolledToBottom={scrolledToBottom}
          scrollPercent={scrollPercent}
          acknowledged={acknowledged}
          submitting={submitting}
          actionError={actionError}
          modalOpen={stepUpOpen || withdrawDialogOpen}
          withdrawTriggerRef={withdrawTriggerRef}
          onReaderScroll={handleReaderScroll}
          onAcknowledgeChange={setAcknowledged}
          onRequestSign={handleRequestSign}
          onRequestWithdraw={handleRequestWithdraw}
        />

        <VersionDiffMemberPanel copy={copy} snapshot={snapshot} memberConfirmNotice={memberConfirmNotice} onConfirmMember={handleConfirmMember} />
      </div>

      <WithdrawalImpactPanel copy={copy} snapshot={snapshot} />

      <StepUpDialog
        open={stepUpOpen}
        locale={locale}
        actionTitle={copy.stepUp.actionTitle}
        riskSummary={copy.stepUp.riskSummary}
        onClose={() => setStepUpOpen(false)}
        onVerified={(totpCode) => {
          void handleStepUpVerified(totpCode)
        }}
      />

      <ConfirmDialog
        open={withdrawDialogOpen}
        onOpenChange={setWithdrawDialogOpen}
        locale={locale}
        tone="danger"
        title={copy.withdrawDialog.title}
        description={copy.withdrawDialog.description}
        summaryItems={[
          { label: copy.withdrawDialog.summaryVersionLabel, value: snapshot.currentVersion },
          { label: copy.withdrawDialog.summaryScopeLabel, value: copy.withdrawDialog.summaryScopeValue },
          { label: copy.withdrawDialog.summaryManualLabel, value: copy.withdrawDialog.summaryManualValue },
        ]}
        consequences={pausedConsequences}
        confirmLabel={copy.withdrawDialog.confirmLabel}
        confirmingLabel={copy.withdrawDialog.confirmingLabel}
        cancelLabel={copy.withdrawDialog.cancelLabel}
        returnFocusRef={withdrawTriggerRef}
        onConfirm={handleConfirmWithdraw}
      />
    </div>
  )
}
