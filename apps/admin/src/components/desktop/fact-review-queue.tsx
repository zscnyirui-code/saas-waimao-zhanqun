'use client'

import Link from 'next/link'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { InternalFactLabel } from '@/components/internal-fact-label'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { evidenceHref, factLacksEvidence } from '@/lib/fact-evidence-rule'
// D36 事实复核队列工作台（UI-DX-09 · mwg: accessibility / dialog / forms / tabs）：
// - 按风险等级（HIGH > MEDIUM > LOW）与到期日升序排列真实待复核事实；
// - 单条核对提供 4 页签（出处摘录 / 证书持证人范围守卫 B2-09 / 临期与当天影响 B2-10 / 复核记录 B2-14）；
// - 高风险无证据禁止确认并提示 errorHighRisk；合格事实经原生 <dialog> 二次确认后调用真实 confirm API 并展示真实回执；
// - 驳回原生 <dialog> 使用语义 role="radiogroup" 枚举原因，未选原因禁用提交；严守 main#main 零原生表单元素锁测红线。
import { shownFactValue } from '@/lib/fact-value-text'
import type { FactSourceView } from '@/server/merchant-fact-review'
import type { MerchantFactRowView, MerchantFactsSnapshotView } from './catalog-facts'
import en from './fact-review-queue-messages.en.json'
import zhCN from './fact-review-queue-messages.zh-CN.json'

export type FactReviewQueueItem = MerchantFactRowView & {
  readonly hasVerifiedEvidence?: boolean
  readonly evidenceCount?: number
  readonly sourceFileName?: string | null
  readonly sourcePage?: number | null
  readonly sourceExcerpt?: string | null
  readonly certificateHolder?: string | null
  readonly companyName?: string | null
  readonly impactedPageCount?: number | null
  readonly reviewedBy?: string | null
  readonly reviewedAtIso?: string | null
}

export const REJECT_REASON_CODES = ['unverified_source', 'holder_mismatch', 'expired_document', 'scope_exceeded', 'duplicate_conflict'] as const
export type RejectReasonCode = (typeof REJECT_REASON_CODES)[number]

type InspectionTab = 'source' | 'certificate' | 'expiry' | 'history'
const INSPECTION_TABS: readonly InspectionTab[] = ['source', 'certificate', 'expiry', 'history']

function editErrorKey(status: number): 'invalid_value' | 'locked_value' | 'forbidden' | 'change_failed' {
  if (status === 400) return 'invalid_value'
  if (status === 409) return 'locked_value'
  return status === 403 ? 'forbidden' : 'change_failed'
}

function riskRank(riskLevel: string): number {
  const norm = riskLevel.toUpperCase()
  if (norm === 'HIGH' || norm === 'CRITICAL') return 0
  if (norm === 'MEDIUM') return 1
  return 2
}

export function sortFactsForReviewQueue(items: readonly FactReviewQueueItem[]): FactReviewQueueItem[] {
  return [...items].sort((a, b) => {
    const rDiff = riskRank(a.riskLevel) - riskRank(b.riskLevel)
    if (rDiff !== 0) return rDiff
    const aExp = a.validUntil ?? '9999-12-31'
    const bExp = b.validUntil ?? '9999-12-31'
    const dDiff = aExp.localeCompare(bExp)
    if (dDiff !== 0) return dDiff
    return a.id.localeCompare(b.id)
  })
}

export function isHighRiskEvidenceBlocked(item: FactReviewQueueItem): boolean {
  if (riskRank(item.riskLevel) !== 0) return false
  if (item.hasVerifiedEvidence === false) return true
  if (typeof item.evidenceCount === 'number' && item.evidenceCount <= 0) return true
  return false
}

export function isCertificateHolderMismatch(item: FactReviewQueueItem): boolean {
  const holder = item.certificateHolder?.trim()
  const company = item.companyName?.trim()
  if (!holder || !company) return false
  return holder.toLowerCase() !== company.toLowerCase()
}

export function computeExpiryStatus(item: FactReviewQueueItem, utcToday: string): 'expired' | 'expiringSoon' | 'valid' | 'none' {
  if (!item.validUntil) return 'none'
  if (item.effectiveExpired || item.effectiveStatus === 'expired' || item.validUntil <= utcToday) return 'expired'
  const todayMs = Date.parse(`${utcToday}T00:00:00Z`)
  const validMs = Date.parse(`${item.validUntil}T00:00:00Z`)
  if (Number.isFinite(todayMs) && Number.isFinite(validMs)) {
    const daysLeft = Math.ceil((validMs - todayMs) / (24 * 60 * 60 * 1000))
    if (daysLeft <= 30) return 'expiringSoon'
  }
  return 'valid'
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function NativeModalDialog({
  open,
  onClose,
  dialogId,
  title,
  subtitle,
  children,
}: {
  open: boolean
  onClose: () => void
  dialogId: string
  title: string
  subtitle: string
  children: React.ReactNode
}) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!wasOpenRef.current) {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      wasOpenRef.current = true
      if (!dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') dialog.showModal()
        else dialog.setAttribute('open', '')
      }
      if (!dialog.contains(document.activeElement)) {
        const target = dialog.querySelector<HTMLElement>('[data-safe-cancel]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
        target?.focus()
      }
    } else {
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      }
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        const opener = openerRef.current
        openerRef.current = null
        if (opener && document.contains(opener) && document.activeElement !== opener) {
          opener.focus()
        }
      }
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      data-fact-dialog={dialogId}
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="m-auto w-[min(calc(100%-2rem),32rem)] max-w-full rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim"
    >
      <div className="space-y-4 p-5">
        <header className="space-y-1 border-b border-line pb-3">
          <h3 id={titleId} className="type-h2 text-ink">
            {title}
          </h3>
          <p id={descId} className="type-body text-ink-muted">
            {subtitle}
          </p>
        </header>
        {open ? children : null}
      </div>
    </dialog>
  )
}

export interface FactReviewQueueProps {
  /** false hides verify, reject and edit; the server refuses the same */
  readonly canWrite?: boolean
  locale: 'zh-CN' | 'en'
  snapshot: MerchantFactsSnapshotView | null
  liveEnabled: boolean
  busy: boolean
  onLoadLedger?: () => Promise<void> | void
  onConfirmFact?: (factId: string) => Promise<boolean> | boolean
  sources?: Readonly<Record<string, FactSourceView>> | undefined
  onRejectFact?: (factId: string, reason: RejectReasonCode) => Promise<boolean>
  /** resolves to the HTTP status; 0 when the request did not get through */
  onEditFact?: (factId: string, text: string, validUntil: string | null) => Promise<number>
  /** names of the known attribute keys */
  specNames?: Readonly<Record<string, string>>
  ownFields?: Readonly<Record<string, boolean>>
  onFieldSaved?: (attributeKey: string, shown: boolean) => void
}

const STATUS_NAMES: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  pending: ['待确认', 'Pending'],
  confirmed: ['已确认', 'Confirmed'],
  expired: ['已过期', 'Expired'],
  rejected: ['已拒绝', 'Rejected'],
}

export function FactReviewQueue({
  locale,
  snapshot,
  liveEnabled,
  busy,
  onLoadLedger,
  onConfirmFact,
  sources,
  onRejectFact,
  onEditFact,
  canWrite = true,
  specNames = {},
  ownFields = {},
  onFieldSaved,
}: FactReviewQueueProps) {
  const copy = locale === 'en' ? en : zhCN
  const utcToday = snapshot?.utcToday ?? new Date().toISOString().slice(0, 10)

  const queueItems = useMemo(() => {
    if (!snapshot) return []
    const rows = snapshot.items.map((item): FactReviewQueueItem => {
      const { sourceFileName, ...stored } = sources?.[item.id] ?? {}
      return { ...item, ...stored, ...(sourceFileName ? { sourceFileName } : {}) }
    })
    const candidates = rows.filter((item) => item.effectiveStatus === 'pending' || item.effectiveStatus === 'expired' || item.status === 'DRAFT')
    return sortFactsForReviewQueue(candidates)
  }, [snapshot, sources])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<InspectionTab>('source')
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false)
  const [selectedReason, setSelectedReason] = useState<RejectReasonCode | null>(null)
  const [rejectState, setRejectState] = useState<'saving' | 'failed' | null>(null)
  const [editDraft, setEditDraft] = useState<{ id: string; text: string; validUntil: string; failed: number | null } | null>(null)
  const [confirmReceiptId, setConfirmReceiptId] = useState<string | null>(null)

  const selected = queueItems.find((item) => item.id === selectedId) ?? queueItems[0] ?? null
  const highRiskBlocked = selected ? isHighRiskEvidenceBlocked(selected) : false
  const holderMismatch = selected ? isCertificateHolderMismatch(selected) : false
  const expiryStatus = selected ? computeExpiryStatus(selected, utcToday) : 'none'
  const needsEvidence = Boolean(selected && selected.status === 'DRAFT' && factLacksEvidence(selected))
  const canConfirm = Boolean(selected && selected.status === 'DRAFT' && !highRiskBlocked && !needsEvidence && !busy && liveEnabled && onConfirmFact)

  const riskBadgeText = (risk: string) => {
    const key = risk.toUpperCase()
    if (key === 'HIGH' || key === 'CRITICAL') return copy.riskLabels.HIGH
    if (key === 'MEDIUM') return copy.riskLabels.MEDIUM
    return copy.riskLabels.LOW
  }

  const source = selected ? sources?.[selected.id] : undefined

  async function handleRejectSubmit() {
    if (!selected || !selectedReason) return
    setRejectState('saving')
    if (await onRejectFact?.(selected.id, selectedReason)) setRejectDialogOpen(false)
    else setRejectState('failed')
  }

  async function handleEditSubmit() {
    if (!editDraft || !onEditFact) return
    const status = await onEditFact(editDraft.id, editDraft.text, editDraft.validUntil || null)
    setEditDraft(status === 200 ? null : { ...editDraft, failed: status })
  }

  async function handleConfirmSubmit() {
    if (!selected || !onConfirmFact || highRiskBlocked || busy) return
    const ok = await onConfirmFact(selected.id)
    if (ok) {
      setConfirmReceiptId(selected.id)
      setConfirmDialogOpen(false)
    }
  }

  return (
    <div data-fact-review-queue="" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="type-h3 text-ink">{copy.queueHeading}</h3>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.queueSubtitle}</p>
        </div>
        {liveEnabled && onLoadLedger ? (
          <Button
            type="button"
            variant="outline"
            data-fact-queue-action="sync"
            disabled={busy}
            onClick={() => void onLoadLedger()}
            className="ui-press-outline min-h-11"
          >
            {copy.loadAction}
          </Button>
        ) : null}
      </div>

      {confirmReceiptId ? (
        <p
          role="status"
          aria-live="polite"
          data-fact-confirm-receipt={confirmReceiptId}
          className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 type-caption font-medium text-ok"
        >
          {copy.actions.confirmReceipt}
        </p>
      ) : null}

      {!snapshot ? (
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="type-body-strong text-ink">{copy.emptyTitle}</p>
          <p className="mt-1 type-caption text-ink-muted">{copy.emptyBody}</p>
        </div>
      ) : queueItems.length === 0 ? (
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="type-body-strong text-ink">{copy.allClearedTitle}</p>
          <p className="mt-1 type-caption text-ink-muted">{copy.allClearedBody}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
          {/* 左侧：按风险与到期日排序的队列清单 */}
          <ul className="min-w-0 space-y-2">
            {queueItems.map((item) => {
              const active = selected?.id === item.id
              const exp = computeExpiryStatus(item, utcToday)
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-fact-queue-item={item.id}
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedId(item.id)
                    }}
                    className={`ui-interactive flex min-h-11 w-full flex-col gap-1.5 rounded-[var(--radius-control)] border p-3 text-left ${
                      active ? 'border-brand bg-brand-soft' : 'border-line bg-canvas hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono type-caption font-medium text-ink [overflow-wrap:anywhere]">
                        {specNames[item.attributeKey] ?? item.attributeKey}
                        <InternalFactLabel
                          attributeKey={item.attributeKey}
                          name={specNames[item.attributeKey]}
                          locale={locale}
                          shown={ownFields[item.attributeKey]}
                        />
                      </span>
                      <span
                        className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 type-caption font-medium ${
                          riskRank(item.riskLevel) === 0
                            ? 'bg-danger-soft text-danger'
                            : riskRank(item.riskLevel) === 1
                              ? 'bg-warn-soft text-warn'
                              : 'bg-surface-muted text-ink-muted'
                        }`}
                      >
                        {riskBadgeText(item.riskLevel)}
                      </span>
                    </div>
                    {item.subjectProduct ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.subjectProduct}</p> : null}
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{shownFactValue(item.valueDisplay, locale)}</p>
                    <div className="flex flex-wrap items-center gap-2 type-caption text-ink-muted">
                      <span>{copy.expiryLabels[exp]}</span>
                      {item.validUntil ? <span className="tabular-nums">UTC {item.validUntil}</span> : null}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>

          {/* 右侧：单条核对工作台 */}
          {selected ? (
            <div className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
                <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                  <p className="font-mono type-caption text-ink-muted">{specNames[selected.attributeKey] ?? selected.attributeKey}</p>
                  <InternalFactLabel
                    key={selected.attributeKey}
                    attributeKey={selected.attributeKey}
                    name={specNames[selected.attributeKey]}
                    locale={locale}
                    shown={ownFields[selected.attributeKey]}
                    canWrite={canWrite}
                    onSaved={onFieldSaved}
                  />
                  <p className="type-body-strong text-ink">{shownFactValue(selected.valueDisplay, locale)}</p>
                  {selected.subjectProduct ? <p className="type-caption text-ink-muted">{selected.subjectProduct}</p> : null}
                </div>
                {canWrite ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="default"
                      data-fact-queue-action="open-confirm"
                      disabled={!canConfirm}
                      onClick={() => setConfirmDialogOpen(true)}
                      className="ui-press-primary min-h-11"
                    >
                      {copy.actions.confirmTrigger}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-fact-queue-action="open-reject"
                      disabled={busy}
                      onClick={() => {
                        setSelectedReason(null)
                        setRejectState(null)
                        setRejectDialogOpen(true)
                      }}
                      className="ui-press-outline min-h-11"
                    >
                      {copy.actions.rejectTrigger}
                    </Button>
                    {onEditFact && source && source.editableText !== null ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-fact-queue-action="open-edit"
                        disabled={busy}
                        onClick={() => setEditDraft({ id: selected.id, text: source.editableText ?? '', validUntil: selected.validUntil ?? '', failed: null })}
                        className="ui-press-outline min-h-11"
                      >
                        {copy.editDialog.trigger}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {highRiskBlocked || needsEvidence ? (
                <div
                  role="alert"
                  data-fact-high-risk-blocked=""
                  className="flex items-start gap-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-danger"
                >
                  <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="type-caption">{highRiskBlocked ? copy.actions.highRiskBlocked : copy.actions.evidenceNeeded}</p>
                    {canWrite && selected.status === 'DRAFT' ? (
                      <Link href={evidenceHref(selected.id)} className="inline-flex min-h-11 items-center type-caption font-medium underline">
                        {copy.actions.addEvidence}
                      </Link>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* 四视图页签（mwg: tabs，不额外占用 SegmentedControl 槽位） */}
              <div role="tablist" aria-label={copy.tabsLabel} className="flex gap-1 overflow-x-auto border-b border-line pb-2">
                {INSPECTION_TABS.map((tabKey) => {
                  const isSelected = activeTab === tabKey
                  return (
                    <button
                      key={tabKey}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      data-fact-tab={tabKey}
                      onClick={() => setActiveTab(tabKey)}
                      className={`ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border-b-2 px-3 py-2 type-caption font-medium whitespace-nowrap ${
                        isSelected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink'
                      }`}
                    >
                      {copy.tabs[tabKey]}
                    </button>
                  )
                })}
              </div>

              {activeTab === 'source' ? (
                <div role="tabpanel" data-fact-panel="source" className="space-y-3">
                  <p className="type-body-strong text-ink">{copy.source.heading}</p>
                  <DataRow
                    label={copy.source.fileLabel}
                    value={selected.sourceFileName ?? (source?.origin === 'EXTRACTED' ? copy.source.deletedValue : copy.source.pendingValue)}
                  />
                  <DataRow
                    label={copy.source.pageLabel}
                    value={selected.sourcePage || selected.evidencePage ? `p.${selected.sourcePage || selected.evidencePage}` : '—'}
                  />
                  <DataRow label={copy.source.excerptLabel} value={selected.sourceExcerpt ?? selected.evidenceSnippet ?? copy.source.pendingHint} />
                </div>
              ) : null}

              {activeTab === 'certificate' ? (
                <div role="tabpanel" data-fact-panel="certificate" className="space-y-3">
                  <p className="type-body-strong text-ink">{copy.certificate.heading}</p>
                  <DataRow label={copy.certificate.holderLabel} value={selected.certificateHolder ?? '—'} />
                  <DataRow label={copy.certificate.companyLabel} value={selected.companyName ?? '—'} />
                  {holderMismatch ? (
                    <div data-fact-cert-mismatch="" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-warn">
                      <p className="type-body-strong">{copy.certificate.holderMismatchTitle}</p>
                      <p className="mt-1 type-caption text-ink">{copy.certificate.holderMismatchBody}</p>
                    </div>
                  ) : (
                    <p className="type-caption text-ink-muted">{copy.certificate.holderMatchBody}</p>
                  )}
                </div>
              ) : null}

              {activeTab === 'expiry' ? (
                <div role="tabpanel" data-fact-panel="expiry" className="space-y-3">
                  <p className="type-body-strong text-ink">{copy.expiry.heading}</p>
                  <DataRow
                    label={copy.expiry.validUntilLabel}
                    value={selected.validUntil ? `${selected.validUntil} (${copy.expiryLabels[expiryStatus]})` : copy.expiryLabels.none}
                  />
                  <DataRow
                    label={copy.expiry.impactPagesLabel}
                    value={typeof selected.impactedPageCount === 'number' ? String(selected.impactedPageCount) : copy.expiry.impactPending}
                  />
                  <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5">
                    <p className="type-body-strong text-warn">{copy.expiry.sameDayImpactTitle}</p>
                    <p className="mt-1 type-caption text-ink">{copy.expiry.sameDayImpactBody}</p>
                  </div>
                </div>
              ) : null}

              {activeTab === 'history' ? (
                <div role="tabpanel" data-fact-panel="history" className="space-y-3">
                  <p className="type-body-strong text-ink">{copy.history.heading}</p>
                  <DataRow label={copy.history.reviewerLabel} value={selected.reviewedBy ?? '—'} />
                  <DataRow
                    label={copy.history.reviewedAtLabel}
                    value={selected.reviewedAtIso ? <ReaderTime value={`${selected.reviewedAtIso.slice(0, 19).replace('T', ' ')} UTC`} /> : '—'}
                  />
                  <DataRow
                    label={copy.history.statusLabel}
                    value={STATUS_NAMES[selected.effectiveStatus]?.[locale === 'en' ? 1 : 0] ?? selected.effectiveStatus}
                  />
                  <p className="type-caption text-ink-muted">{copy.history.pendingNotice}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {/* 原生 <dialog> 二次确认弹窗 */}
      <NativeModalDialog
        open={confirmDialogOpen}
        onClose={() => setConfirmDialogOpen(false)}
        dialogId="confirm"
        title={copy.confirmDialog.title}
        subtitle={copy.confirmDialog.subtitle}
      >
        {selected ? (
          <div className="space-y-3">
            <DataRow label={copy.confirmDialog.attributeLabel} value={specNames[selected.attributeKey] ?? selected.attributeKey} />
            <DataRow label={copy.confirmDialog.valueLabel} value={shownFactValue(selected.valueDisplay, locale)} />
            <DataRow label={copy.confirmDialog.riskLabel} value={riskBadgeText(selected.riskLevel)} />
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <Button type="button" variant="outline" data-safe-cancel="" onClick={() => setConfirmDialogOpen(false)} className="ui-press-outline min-h-11">
                {copy.confirmDialog.cancel}
              </Button>
              <Button
                type="button"
                variant="default"
                data-fact-dialog-action="confirm-submit"
                disabled={busy || highRiskBlocked}
                onClick={() => void handleConfirmSubmit()}
                className="ui-press-primary min-h-11"
              >
                {busy ? copy.confirmDialog.submitting : copy.confirmDialog.submit}
              </Button>
            </div>
          </div>
        ) : null}
      </NativeModalDialog>

      <NativeModalDialog
        open={editDraft !== null}
        onClose={() => setEditDraft(null)}
        dialogId="edit"
        title={copy.editDialog.title}
        subtitle={copy.editDialog.subtitle}
      >
        {editDraft ? (
          <div className="space-y-3">
            <label className="flex flex-col gap-1 type-caption font-medium text-ink">
              <span>{copy.confirmDialog.valueLabel}</span>
              <input
                type="text"
                data-fact-field="editValue"
                value={editDraft.text}
                onChange={(e) => setEditDraft({ ...editDraft, text: e.target.value })}
                className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
              />
            </label>
            <label className="flex flex-col gap-1 type-caption font-medium text-ink">
              <span>{copy.expiry.validUntilLabel}</span>
              <input
                type="date"
                data-fact-field="editValidUntil"
                value={editDraft.validUntil}
                onChange={(e) => setEditDraft({ ...editDraft, validUntil: e.target.value })}
                className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
              />
            </label>
            {editDraft.failed !== null ? (
              <p role="alert" className="type-caption text-danger">
                {copy.editDialog.errors[editErrorKey(editDraft.failed)]}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <Button type="button" variant="outline" data-safe-cancel="" onClick={() => setEditDraft(null)} className="ui-press-outline min-h-11">
                {copy.confirmDialog.cancel}
              </Button>
              <Button
                type="button"
                variant="default"
                data-fact-dialog-action="edit-submit"
                disabled={busy || !editDraft.text.trim()}
                onClick={() => void handleEditSubmit()}
                className="ui-press-primary min-h-11"
              >
                {copy.editDialog.submit}
              </Button>
            </div>
          </div>
        ) : null}
      </NativeModalDialog>

      {/* 原生 <dialog> 驳回原因枚举弹窗 */}
      <NativeModalDialog
        open={rejectDialogOpen}
        onClose={() => setRejectDialogOpen(false)}
        dialogId="reject"
        title={copy.rejectDialog.title}
        subtitle={copy.rejectDialog.subtitle}
      >
        <div className="space-y-4">
          <div role="radiogroup" aria-label={copy.rejectDialog.reasonGroupLabel} className="space-y-2">
            {REJECT_REASON_CODES.map((code) => {
              const checked = selectedReason === code
              return (
                // biome-ignore lint/a11y/useSemanticElements: 兼容既有 /facts 锁测（main 内禁止原生 input），使用原生 button + role="radio" 与 aria-checked
                <button
                  key={code}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-fact-reject-reason={code}
                  onClick={() => {
                    setSelectedReason(code)
                    setRejectState(null)
                  }}
                  className={`ui-interactive flex min-h-11 w-full items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-left type-body ${
                    checked ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-4 shrink-0 items-center justify-center rounded-full border ${
                      checked ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-surface'
                    }`}
                  />
                  <span className="[overflow-wrap:anywhere]">{copy.rejectDialog.reasons[code]}</span>
                </button>
              )
            })}
          </div>

          {rejectState ? (
            <p
              role="status"
              data-fact-reject-pending=""
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 type-caption text-ink"
            >
              {rejectState === 'saving' ? copy.rejectDialog.saving : copy.rejectDialog.failed}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" data-safe-cancel="" onClick={() => setRejectDialogOpen(false)} className="ui-press-outline min-h-11">
              {copy.rejectDialog.cancel}
            </Button>
            <Button
              type="button"
              variant="default"
              data-fact-dialog-action="reject-submit"
              disabled={!selectedReason}
              onClick={() => void handleRejectSubmit()}
              className="ui-press-primary min-h-11"
            >
              {copy.rejectDialog.submit}
            </Button>
          </div>
        </div>
      </NativeModalDialog>
    </div>
  )
}
