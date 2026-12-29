'use client'

import Link from 'next/link'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { BuyerPaymentMail } from '@/components/sales/buyer-payment-mail'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { merchantMoney } from '@/lib/money'
// 收款请求无障碍详情抽屉（基于 Radix DialogPrimitive：提供 role="dialog"、焦点围栏、Esc 退出与关闭精准归焦，全部交互目标 >= 44px）。
import { FULL_PAYMENT_LABEL, shownPaymentLabel } from '@/lib/payment-label'
import { cn } from '@/lib/utils'
import type { PaymentCopy } from './payment-messages'
import { formatUtcTimestamp, type PaymentRequestViewItem, resolveSettlementEnvironment, shownPaymentStatus } from './payment-model'
import { PaymentEnvironmentBadge, PaymentStatusBadge } from './payment-status-badge'

export interface VerifiedLiveStatusPatch {
  readonly status: string
  readonly livemode: boolean | null
  readonly expiresAtIso: string
  readonly statusChangedAtIso: string
}

export interface PaymentDetailDrawerProps {
  readonly item: PaymentRequestViewItem | null
  readonly copy: PaymentCopy
  readonly onOpenChange: (open: boolean) => void
  readonly onReturnFocus: () => void
  readonly onStatusVerified: (requestId: string, patch: VerifiedLiveStatusPatch) => void
  readonly locale?: string
}

function resolveMilestoneKindLabel(kind: string, copy: PaymentCopy): string {
  const upper = kind.trim().toUpperCase()
  if (upper === 'SAMPLE_FEE') return copy.milestones.SAMPLE_FEE
  if (upper === 'DEPOSIT') return copy.milestones.DEPOSIT
  if (upper === 'BALANCE') return copy.milestones.BALANCE
  return copy.milestones.CUSTOM
}

function resolveMethodLabel(method: string, provider: string | null, copy: PaymentCopy): string {
  if (method === 'PSP') {
    return provider ? `${copy.methods.PSP} (${provider})` : copy.methods.PSP
  }
  if (method === 'BANK_TRANSFER') return copy.methods.BANK_TRANSFER
  return copy.methods.PAYMENT_LINK
}

export function PaymentDetailDrawer({ item, copy, locale = 'zh-CN', onOpenChange, onReturnFocus, onStatusVerified }: PaymentDetailDrawerProps) {
  const [verifyingForId, setVerifyingForId] = useState<string | null>(null)
  const [feedbackState, setFeedbackState] = useState<{
    readonly forId: string
    readonly kind: 'ok' | 'error'
  } | null>(null)

  const open = item !== null
  const verifying = item !== null && verifyingForId === item.id
  const activeFeedback = item && feedbackState?.forId === item.id ? feedbackState : null
  const env = item ? resolveSettlementEnvironment(item.method, item.livemode) : 'OFFLINE_MANUAL'

  async function handleVerifyLiveStatus() {
    if (!item || verifying) return
    const targetId = item.id
    setVerifyingForId(targetId)
    setFeedbackState(null)
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(targetId)}/status`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        setFeedbackState({ forId: targetId, kind: 'error' })
        return
      }
      const data = (await res.json()) as {
        paymentRequest?: {
          status?: string
          livemode?: boolean | null
          expiresAt?: string
          statusChangedAt?: string
        }
      }
      const pr = data.paymentRequest
      if (!pr || typeof pr.status !== 'string') {
        setFeedbackState({ forId: targetId, kind: 'error' })
        return
      }
      onStatusVerified(targetId, {
        status: pr.status,
        livemode: pr.livemode ?? item.livemode,
        expiresAtIso: typeof pr.expiresAt === 'string' ? pr.expiresAt : item.expiresAtIso,
        statusChangedAtIso: typeof pr.statusChangedAt === 'string' ? pr.statusChangedAt : new Date().toISOString(),
      })
      setFeedbackState({ forId: targetId, kind: 'ok' })
    } catch {
      setFeedbackState({ forId: targetId, kind: 'error' })
    } finally {
      setVerifyingForId((cur) => (cur === targetId ? null : cur))
    }
  }

  const honestyBody =
    env === 'PSP_SANDBOX'
      ? copy.drawer.honestyBody.PSP_SANDBOX
      : env === 'PSP_LIVE'
        ? copy.drawer.honestyBody.PSP_LIVE
        : item?.method === 'PAYMENT_LINK'
          ? copy.drawer.honestyBody.OFFLINE_LINK
          : copy.drawer.honestyBody.OFFLINE_WIRE

  const honestyToneClass =
    env === 'PSP_SANDBOX'
      ? 'border-warn/30 bg-warn-soft text-warn'
      : env === 'PSP_LIVE'
        ? 'border-ok/30 bg-ok-soft text-ok'
        : 'border-info/30 bg-info-soft text-info'

  const livemodeText =
    item?.livemode === true
      ? copy.drawer.livemodeValues.live
      : item?.livemode === false
        ? copy.drawer.livemodeValues.sandbox
        : copy.drawer.livemodeValues.offlineNull

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="payment-drawer-overlay"
          className="fixed inset-0 z-50 bg-scrim motion-safe:data-[state=closed]:animate-[adm-fade-out_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        />
        <DialogPrimitive.Content
          data-payment-detail-drawer=""
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            onReturnFocus()
          }}
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] sm:max-w-lg',
            'max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:h-auto max-sm:max-h-[88dvh] max-sm:rounded-t-[var(--radius-card)] max-sm:border-l-0 max-sm:border-t',
            'motion-safe:data-[state=closed]:animate-[adm-slide-out-right_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-slide-in-right_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
          )}
        >
          {item ? (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 space-y-1">
                  <DialogPrimitive.Title className="type-h2 text-ink">
                    {copy.drawer.titlePrefix} · {item.quoteNumber ?? copy.table.unnumberedQuote}
                  </DialogPrimitive.Title>
                  <DialogPrimitive.Description className="type-body text-ink-muted">{copy.drawer.subtitle}</DialogPrimitive.Description>
                </div>
                <DialogPrimitive.Close
                  type="button"
                  data-payment-action="close-drawer-icon"
                  aria-label={copy.actions.closeDrawerAria}
                  className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <Icon name="x" size={18} />
                </DialogPrimitive.Close>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <section data-payment-drawer-honesty={env} className={cn('space-y-1.5 rounded-[var(--radius-card)] border p-4', honestyToneClass)}>
                  <div className="flex flex-wrap items-center gap-2">
                    <PaymentStatusBadge status={shownPaymentStatus(item)} method={item.method} livemode={item.livemode} copy={copy} />
                    <PaymentEnvironmentBadge method={item.method} livemode={item.livemode} copy={copy} />
                  </div>
                  <h3 className="type-h3 pt-1 text-current">{copy.drawer.honestyHeading[env]}</h3>
                  <p className="text-xs leading-5 text-ink">{honestyBody}</p>
                </section>

                <div className="space-y-2.5">
                  <DataRow
                    label={copy.drawer.fields.exactAmount}
                    value={<span className="font-semibold tabular-nums">{merchantMoney(item.amountMinor, item.currency)}</span>}
                  />
                  <DataRow
                    label={copy.drawer.fields.quoteNumber}
                    value={item.quoteNumber ?? copy.table.unnumberedQuote}
                    trailing={
                      <Button asChild variant="outline" size="sm" className="ui-press-outline min-h-11">
                        <Link href="/quotes">{copy.actions.goToQuotes}</Link>
                      </Button>
                    }
                  />
                  <DataRow
                    label={copy.drawer.fields.milestone}
                    value={
                      item.label === FULL_PAYMENT_LABEL
                        ? `#${item.milestoneSeq} · ${shownPaymentLabel(item.label, locale)}`
                        : `#${item.milestoneSeq} · ${resolveMilestoneKindLabel(item.milestoneKind, copy)} · ${item.label}`
                    }
                  />
                  <DataRow label={copy.drawer.fields.method} value={resolveMethodLabel(item.method, item.provider, copy)} />
                  <DataRow
                    label={copy.drawer.fields.settlementEnv}
                    value={<PaymentEnvironmentBadge method={item.method} livemode={item.livemode} copy={copy} />}
                  />
                  <DataRow label={copy.drawer.fields.livemodeState} value={livemodeText} />
                  <DataRow
                    label={copy.drawer.fields.status}
                    value={<PaymentStatusBadge status={shownPaymentStatus(item)} method={item.method} livemode={item.livemode} copy={copy} />}
                  />
                  <DataRow label={copy.drawer.fields.expiresAt} value={<ReaderTime value={formatUtcTimestamp(item.expiresAtIso)} />} />
                  <DataRow
                    label={copy.drawer.fields.statusChangedAt}
                    value={<ReaderTime value={item.statusChangedAtIso ? formatUtcTimestamp(item.statusChangedAtIso) : copy.drawer.statusChangedPendingHint} />}
                  />
                  <DataRow
                    label={copy.drawer.fields.requestId}
                    value={<span className="font-mono text-xs break-all">{item.id}</span>}
                    trailing={
                      <Button asChild variant="outline" size="sm" className="ui-press-outline min-h-11">
                        <Link href={`/quotes/payments/${item.id}`}>{copy.actions.openRecord}</Link>
                      </Button>
                    }
                  />
                </div>

                <BuyerPaymentMail key={item.id} locale={locale} requestId={item.id} />

                {activeFeedback ? (
                  <p
                    role={activeFeedback.kind === 'error' ? 'alert' : 'status'}
                    className={cn(
                      'rounded-[var(--radius-control)] border px-3.5 py-2.5 text-xs font-medium',
                      activeFeedback.kind === 'error' ? 'border-danger/30 bg-danger-soft text-danger' : 'border-ok/30 bg-ok-soft text-ok',
                    )}
                  >
                    {activeFeedback.kind === 'error' ? copy.drawer.statusVerifyError : copy.drawer.statusVerifySuccess}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-5 py-4">
                <Button
                  type="button"
                  variant="outline"
                  data-payment-action="verify-status"
                  aria-busy={verifying || undefined}
                  disabled={verifying}
                  onClick={() => void handleVerifyLiveStatus()}
                  className="ui-press-outline min-h-11"
                >
                  {verifying ? copy.actions.verifyingLiveStatus : copy.actions.verifyLiveStatus}
                </Button>
                <DialogPrimitive.Close asChild>
                  <Button type="button" variant="secondary" data-payment-action="close-drawer-footer" className="min-h-11">
                    {copy.actions.closeDrawer}
                  </Button>
                </DialogPrimitive.Close>
              </div>
            </>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
