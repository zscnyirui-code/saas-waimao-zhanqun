'use client'

import { type UIEvent, useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import { useToast } from '@/components/ui/toast-viewport'
import {
  AI_CONSENT_CURRENT_VERSION,
  type AiConsentSnapshot,
  buildDefaultAiConsentSnapshot,
  canSignAiConsent,
  computeConsentScrollPercent,
  confirmMemberVersionSnapshot,
  createSignedConsentSnapshot,
  createWithdrawnConsentSnapshot,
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

export function AiConsentWorkbench({ locale, initialSnapshot, autoFetch = false }: AiConsentWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()

  const [snapshot, setSnapshot] = useState<AiConsentSnapshot>(() =>
    initialSnapshot ? normalizeRemoteAiConsentSnapshot(initialSnapshot, buildDefaultAiConsentSnapshot()) : buildDefaultAiConsentSnapshot(),
  )
  const [scrolledToBottom, setScrolledToBottom] = useState(false)
  const [scrollPercent, setScrollPercent] = useState(0)
  const [acknowledged, setAcknowledged] = useState(false)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const withdrawTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!autoFetch || typeof fetch !== 'function') return
    let cancelled = false
    const loadRemote = async () => {
      try {
        const res = await fetch('/api/merchant/consents/ai-processing', { cache: 'no-store' })
        if (!res.ok) return
        const contentType = res.headers.get('content-type') ?? ''
        if (!contentType.includes('application/json')) return
        const payload = (await res.json()) as unknown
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
    const nowIso = new Date().toISOString()

    try {
      let remotePayload: unknown = null
      if (typeof fetch === 'function') {
        const res = await fetch('/api/merchant/consents/ai-processing', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            version: AI_CONSENT_CURRENT_VERSION,
            totpCode,
            acknowledgedAt: nowIso,
          }),
        })
        if (!res.ok && res.status !== 404) {
          setActionError(copy.toasts.requestFailed)
          pushToast({ tone: 'danger', message: copy.toasts.requestFailed })
          return
        }
        if (res.ok && (res.headers.get('content-type') ?? '').includes('application/json')) {
          remotePayload = await res.json()
        }
      }

      setSnapshot((prev) =>
        createSignedConsentSnapshot(prev, {
          signedAtIso: nowIso,
          locale,
          remotePayload,
        }),
      )
      pushToast({ tone: 'success', message: copy.toasts.signedSuccess })
    } catch {
      setActionError(copy.toasts.requestFailed)
      pushToast({ tone: 'danger', message: copy.toasts.requestFailed })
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
    if (!snapshot.isOwner) return
    const nowIso = new Date().toISOString()
    let remotePayload: unknown = null

    if (typeof fetch === 'function') {
      const res = await fetch('/api/merchant/consents/ai-processing/withdraw', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: AI_CONSENT_CURRENT_VERSION,
          withdrawnAt: nowIso,
        }),
      })
      if (!res.ok && res.status !== 404) {
        throw new Error(copy.toasts.requestFailed)
      }
      if (res.ok && (res.headers.get('content-type') ?? '').includes('application/json')) {
        remotePayload = await res.json()
      }
    }

    setSnapshot((prev) =>
      createWithdrawnConsentSnapshot(prev, {
        withdrawnAtIso: nowIso,
        locale,
        remotePayload,
      }),
    )
    setAcknowledged(false)
    pushToast({ tone: 'warn', message: copy.toasts.withdrawnNotice })
  }

  const handleConfirmMember = (memberCode: string) => {
    if (snapshot.status !== 'SIGNED') return
    const nowIso = new Date().toISOString()
    setSnapshot((prev) => confirmMemberVersionSnapshot(prev, memberCode, nowIso))
    pushToast({ tone: 'info', message: copy.toasts.memberConfirmed })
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
          withdrawTriggerRef={withdrawTriggerRef}
          onReaderScroll={handleReaderScroll}
          onAcknowledgeChange={setAcknowledged}
          onRequestSign={handleRequestSign}
          onRequestWithdraw={handleRequestWithdraw}
        />

        <VersionDiffMemberPanel copy={copy} snapshot={snapshot} onConfirmMember={handleConfirmMember} />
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
