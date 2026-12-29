'use client'

// UI-OV-05 / ADM-MOBILE-BOTTOM-SHEETS：OG08 充值金额档位 / OG09 快捷分享 / OG10 询盘更多操作三枚手机底部弹层。
import { useRef, useState } from 'react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import en from './messages/action-sheets.en.json'
import zhCN from './messages/action-sheets.zh-CN.json'

const TOPUP_TIERS_MINOR = [
  { amountMinor: 10000, label: 'USD 100' },
  { amountMinor: 30000, label: 'USD 300' },
  { amountMinor: 50000, label: 'USD 500' },
  { amountMinor: 100000, label: 'USD 1,000' },
] as const

export interface MobileTopupActionSheetProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly locale: string
  readonly initialAmountMinor?: number
  readonly onSelectAmount?: (amountMinor: number) => void
  readonly onContinueBankTransfer?: (amountMinor: number) => void
}

export function MobileTopupActionSheet({
  open,
  onOpenChange,
  locale,
  initialAmountMinor = 10000,
  onSelectAmount,
  onContinueBankTransfer,
}: MobileTopupActionSheetProps) {
  const c = locale === 'en' ? en : zhCN
  const [selectedMinor, setSelectedMinor] = useState(initialAmountMinor)

  function handleTierSelect(amountMinor: number) {
    setSelectedMinor(amountMinor)
    onSelectAmount?.(amountMinor)
  }

  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={c.topup.title}
      description={c.topup.description}
      closeLabel={c.common.close}
      cancelLabel={c.common.cancel}
    >
      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-ink-muted">{c.topup.tierGroupLabel}</legend>
        <div className="grid grid-cols-2 gap-2">
          {TOPUP_TIERS_MINOR.map((tier) => {
            const active = selectedMinor === tier.amountMinor
            return (
              <button
                key={tier.amountMinor}
                type="button"
                data-topup-tier={String(tier.amountMinor)}
                aria-pressed={active}
                onClick={() => handleTierSelect(tier.amountMinor)}
                className={`ui-interactive min-h-11 rounded-[var(--radius-control)] border px-3 py-2 text-sm font-medium tabular-nums ${
                  active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                }`}
              >
                {tier.label}
              </button>
            )
          })}
        </div>
      </fieldset>

      <p
        data-topup-channel-notice=""
        className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn"
      >
        {c.topup.channelNotice}
      </p>

      <Button type="button" data-topup-action="bank-transfer" className="min-h-11 w-full" onClick={() => onContinueBankTransfer?.(selectedMinor)}>
        {c.topup.continueBankTransfer}
      </Button>
    </ActionSheet>
  )
}

export interface MobileShareActionSheetProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly locale: string
  readonly shareUrl: string
  readonly shareTitle: string
  readonly shareText?: string
}

export function MobileShareActionSheet({ open, onOpenChange, locale, shareUrl, shareTitle, shareText }: MobileShareActionSheetProps) {
  const c = locale === 'en' ? en : zhCN
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<'ok' | 'error'>('ok')
  const lastAnnouncementRef = useRef('')

  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  function announce(message: string, tone: 'ok' | 'error') {
    const next = message === lastAnnouncementRef.current ? `${message}\u00A0` : message
    lastAnnouncementRef.current = next
    setStatusTone(tone)
    setStatusMessage(next)
  }

  async function handleCopyLink() {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        announce(c.share.copyFailedStatus, 'error')
        return
      }
      await navigator.clipboard.writeText(shareUrl)
      announce(c.share.copiedStatus, 'ok')
    } catch {
      announce(c.share.copyFailedStatus, 'error')
    }
  }

  async function handleNativeShare() {
    if (!canNativeShare) return
    try {
      await navigator.share({
        title: shareTitle,
        ...(shareText ? { text: shareText } : {}),
        url: shareUrl,
      })
      announce(c.share.nativeShareSuccess, 'ok')
    } catch {
      announce(c.share.nativeShareFailed, 'error')
    }
  }

  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={c.share.title}
      description={c.share.description}
      closeLabel={c.common.close}
      cancelLabel={c.common.cancel}
    >
      <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
        <p className="type-caption text-ink-muted">{c.share.urlLabel}</p>
        <p className="font-mono text-xs text-ink [overflow-wrap:anywhere]">{shareUrl}</p>
      </div>

      <div className="flex flex-col gap-2">
        <Button type="button" data-share-action="copy" className="min-h-11 w-full" onClick={() => void handleCopyLink()}>
          {c.share.copyLink}
        </Button>

        {canNativeShare ? (
          <Button type="button" variant="outline" data-share-action="native-share" className="min-h-11 w-full" onClick={() => void handleNativeShare()}>
            {c.share.nativeShare}
          </Button>
        ) : (
          <p data-share-native-unsupported="" className="rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 text-xs text-ink-muted">
            {c.share.nativeUnsupported}
          </p>
        )}
      </div>

      {/* mwg: copy-button — live region 放在按钮外部，始终保持可见树节点不以 display:none 隐藏 */}
      <p
        role="status"
        aria-live="polite"
        className={`min-h-5 text-xs ${statusMessage ? (statusTone === 'ok' ? 'text-ok' : 'text-danger') : 'text-transparent'}`}
      >
        {statusMessage}
      </p>

      <div data-share-qr-notice="" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
        <p className="font-medium text-ink">{c.share.qrHeading}</p>
        <p className="leading-relaxed text-ink-muted">{c.share.qrNotice}</p>
      </div>
    </ActionSheet>
  )
}

export interface MobileInquiryMoreSheetProps {
  /** false: only what a member who may not reply can do */
  readonly canReply?: boolean
  /** false once somebody holds the inquiry */
  readonly claimOffered?: boolean
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly locale: string
  readonly onAssign: () => void
  readonly onMarkSpam: () => void
  readonly onExport: () => void
  readonly onCopyLink: () => void
}

export function MobileInquiryMoreSheet({
  canReply = true,
  claimOffered = true,
  open,
  onOpenChange,
  locale,
  onAssign,
  onMarkSpam,
  onExport,
  onCopyLink,
}: MobileInquiryMoreSheetProps) {
  const c = locale === 'en' ? en : zhCN

  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={c.inquiryMore.title}
      description={c.inquiryMore.description}
      closeLabel={c.common.close}
      cancelLabel={c.common.cancel}
      options={[
        ...(canReply && claimOffered ? [{ id: 'assign', label: c.inquiryMore.assign, description: c.inquiryMore.assignDesc, onSelect: onAssign }] : []),
        { id: 'copy-link', label: c.inquiryMore.copyLink, description: c.inquiryMore.copyLinkDesc, onSelect: onCopyLink },
        { id: 'export', label: c.inquiryMore.export, description: c.inquiryMore.exportDesc, onSelect: onExport },
        ...(canReply
          ? [{ id: 'mark-spam', label: c.inquiryMore.markSpam, description: c.inquiryMore.markSpamDesc, variant: 'danger' as const, onSelect: onMarkSpam }]
          : []),
      ]}
    />
  )
}
