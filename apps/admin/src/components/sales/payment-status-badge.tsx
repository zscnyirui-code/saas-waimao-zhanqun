'use client'

// 收款请求状态与诚实结算环境徽章（Tokens v2 色彩令牌 + 非颜色形状圆点指示，严禁将沙盒回执渲染为真实资金到账）。
import { cn } from '@/lib/utils'
import type { PaymentCopy } from './payment-messages'
import { normalizePaymentStatus, resolveSettlementEnvironment, type SettlementEnvironmentKey } from './payment-model'

export function PaymentStatusBadge({
  status,
  method,
  livemode,
  copy,
  className,
}: {
  status: string
  method: string
  livemode: boolean | null
  copy: PaymentCopy
  className?: string
}) {
  const normalized = normalizePaymentStatus(status)
  const env = resolveSettlementEnvironment(method, livemode)

  let label = copy.statusBadges[normalized]
  let toneClass = 'border-line bg-surface-muted text-ink-muted'

  if (normalized === 'SUCCEEDED') {
    if (env === 'PSP_SANDBOX') {
      label = copy.statusBadges.SUCCEEDED_SANDBOX
      toneClass = 'border-warn/30 bg-warn-soft text-warn'
    } else if (env === 'OFFLINE_MANUAL') {
      label = copy.statusBadges.SUCCEEDED_OFFLINE
      toneClass = 'border-info/30 bg-info-soft text-info'
    } else {
      label = copy.statusBadges.SUCCEEDED
      toneClass = 'border-ok/30 bg-ok-soft text-ok'
    }
  } else if (normalized === 'PENDING') {
    toneClass = 'border-warn/30 bg-warn-soft text-warn'
  } else if (normalized === 'PROCESSING') {
    toneClass = 'border-info/30 bg-info-soft text-info'
  } else if (normalized === 'FAILED' || normalized === 'DISPUTED') {
    toneClass = 'border-danger/30 bg-danger-soft text-danger'
  } else {
    toneClass = 'border-line bg-surface-muted text-ink-muted'
  }

  return (
    <span
      data-payment-status={normalized}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium leading-[1.125rem]',
        toneClass,
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      <span>{label}</span>
    </span>
  )
}

export function PaymentEnvironmentBadge({
  method,
  livemode,
  copy,
  className,
}: {
  method: string
  livemode: boolean | null
  copy: PaymentCopy
  className?: string
}) {
  const env: SettlementEnvironmentKey = resolveSettlementEnvironment(method, livemode)

  let label = copy.envBadges.OFFLINE_WIRE
  let toneClass = 'border-info/30 bg-info-soft text-info'

  if (env === 'PSP_SANDBOX') {
    label = copy.envBadges.PSP_SANDBOX
    toneClass = 'border-warn/30 bg-warn-soft text-warn'
  } else if (env === 'PSP_LIVE') {
    label = copy.envBadges.PSP_LIVE
    toneClass = 'border-ok/30 bg-ok-soft text-ok'
  } else if (method === 'PAYMENT_LINK') {
    label = copy.envBadges.OFFLINE_LINK
    toneClass = 'border-info/30 bg-info-soft text-info'
  }

  return (
    <span
      data-payment-settlement-env={env}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium leading-[1.125rem]',
        toneClass,
        className,
      )}
    >
      <span>{label}</span>
    </span>
  )
}
