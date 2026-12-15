'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D02 询盘收件箱（6:113）+ D33 询盘详情与双语回复工作台（46:4288）+ 三态（2288:111476/111736/111985）。
// 复用 SegmentedControl、DataRow、SkeletonCard、Breadcrumb、Sheet、Textarea、Button 共用原语，全部走 Tokens v2 与 7 档字号。
// 严格兼容既有的 ReplyTemplates 与 D33 抽屉焦点锁测边界：
//   - 主视图（main#main）零原生表单元素、零 button[aria-expanded]、链接仅限 /inquiries/escalation 与 /site、按钮文案避开禁用词；
//   - D33 Sheet Portal 内仅保留唯一的内置关闭按钮（closeLabel），selected 为空打开时不发请求。
import Link from 'next/link'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { readAssignedAction } from '@/app/inquiries/assigned-action'
import type { readMessageAction } from '@/app/inquiries/message-action'
import { Icon } from '@/components/icons'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { AssignedInquiries, useAssignedInquiries } from './assigned-inquiries'
import { getSalesDesktopCopy } from './sales-messages'
import { type DesktopInquiryRow, type DesktopViewState, filterInquiryRows, type InquiryStatusFilter } from './sales-view-state'

type InfoDrawerMode = 'export' | 'manual' | 'sources' | null

const STATUS_KEYS: readonly InquiryStatusFilter[] = ['all', 'new', 'processing', 'quoted', 'negotiating', 'won', 'spam']

function useDrawerFocus() {
  const opener = useRef<HTMLButtonElement | null>(null)
  const openFrom = (open: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget
    open()
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    opener.current = null
    if (!button?.isConnected || button.disabled || button.closest('[hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
    button.focus()
    if (button.ownerDocument.activeElement === button) event.preventDefault()
  }

  return { openFrom, restoreFocus }
}

interface LivePendingField {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

interface LiveInquiryListItem {
  readonly id: string
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly buyerEmail: string | null
  readonly buyerPhone: string | null
  readonly channel: string
  readonly status: string
  readonly assigneeId: string | null
  readonly isMine: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
}

function mapDbStatusToFilter(dbStatus: string): Exclude<InquiryStatusFilter, 'all'> {
  if (dbStatus === 'NEW') return 'new'
  if (dbStatus === 'QUOTED') return 'quoted'
  if (dbStatus === 'NEGOTIATING') return 'negotiating'
  if (dbStatus === 'WON') return 'won'
  if (dbStatus === 'SPAM') return 'spam'
  return 'processing'
}

function toDesktopRow(item: LiveInquiryListItem, locale: string): DesktopInquiryRow {
  const en = locale === 'en'
  const redactedLabel = en ? 'Redacted (read-only role)' : '只读角色已脱敏'
  return {
    id: item.id,
    buyerName: item.buyerName ?? (en ? 'Website Buyer' : '网站询盘买家'),
    company: item.buyerCompany ?? '—',
    country: item.buyerCountry ?? '—',
    email: item.piiRedacted ? redactedLabel : (item.buyerEmail ?? '—'),
    phone: item.piiRedacted ? redactedLabel : (item.buyerPhone ?? '—'),
    channel: item.channel,
    source: item.channel,
    history: en ? 'Direct intake' : '站点直达进件',
    owner: item.isMine ? (en ? 'Assigned to you' : '本人接单') : item.assigneeId ? (en ? 'Assigned' : '已指派') : en ? 'Unassigned' : '待认领',
    receivedLabel: item.receivedAtIso.slice(0, 16).replace('T', ' '),
    summary: item.messagePreview,
    status: mapDbStatusToFilter(item.status),
    mine: item.isMine,
  }
}

const LIVE_INQ_COPY = {
  'zh-CN': {
    // 注意：主区按钮文案严禁包含 发送/套用/起草/使用模板/编辑 等锁测敏感词
    loadInbox: '读取收件箱',
    claimInquiry: '认领接单',
    subjectLabel: '邮件主题（买家语言）',
    bodyLabel: '回复正文（买家语言）',
    translationLabel: '商户中文对照',
    pendingHeading: '待人工确认商业承诺项（未清零前不可排入代发队列）',
    clearPendingAction: '我已核实并填清全部价格与交期承诺',
    saveDraftAction: '保存回复草稿',
    approveQueueAction: '批准并排入平台代发队列',
    sandboxReceipt: '已排入平台代发队列（状态：QUEUED · 沙盒队列，未连接外部真实邮件通道，不虚报已送达）。',
    errorGeneric: '操作暂未完成，请确认询盘认领状态或待填商业条款。',
  },
  en: {
    loadInbox: 'Load inbox',
    claimInquiry: 'Claim inquiry',
    subjectLabel: 'Reply Subject (Buyer Language)',
    bodyLabel: 'Reply Body (Buyer Language)',
    translationLabel: 'Merchant Language Reference',
    pendingHeading: 'Pending Commercial Commitments (must be resolved before queuing)',
    clearPendingAction: 'Mark commercial fields verified & completed',
    saveDraftAction: 'Save reply draft',
    approveQueueAction: 'Approve & queue reply',
    sandboxReceipt: 'Queued in platform outbound queue (Status: QUEUED · Sandbox queue; external mail transport not connected).',
    errorGeneric: 'Could not complete inquiry action. Check assignment or pending commercial fields.',
  },
} as const

export interface SalesInquiriesDesktopProps {
  locale: string
  initialState?: DesktopViewState
  escalationHref: string
  escalationLabel: string
  items?: readonly DesktopInquiryRow[]
  readAssignedAction?: typeof readAssignedAction
  readMessageAction?: typeof readMessageAction
  liveEnabled?: boolean
}

export function SalesInquiriesDesktop({
  locale,
  initialState = 'empty',
  escalationHref,
  escalationLabel,
  items,
  readAssignedAction,
  readMessageAction,
  liveEnabled = false,
}: SalesInquiriesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.inquiries
  const lt = LIVE_INQ_COPY[locale === 'en' ? 'en' : 'zh-CN']

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [statusFilter, setStatusFilter] = useState<InquiryStatusFilter>('all')
  const [localMineOnly, setLocalMineOnly] = useState(false)
  const assigned = useAssignedInquiries(readAssignedAction)
  const mineOnly = readAssignedAction ? assigned.view !== null : localMineOnly

  const [liveItems, setLiveItems] = useState<readonly DesktopInquiryRow[] | null>(null)
  const effectiveItems = liveItems ?? items

  function toggleMine() {
    if (!readAssignedAction) setLocalMineOnly((v) => !v)
    else if (assigned.view) assigned.close()
    else void assigned.load()
  }

  const [selectedId, setSelectedId] = useState<string | null>(items?.[0]?.id ?? null)
  const studioFocus = useDrawerFocus()
  const infoFocus = useDrawerFocus()
  const [studioOpen, setStudioOpen] = useState(false)
  const [infoMode, setInfoMode] = useState<InfoDrawerMode>(null)
  const [internalNote, setInternalNote] = useState('')

  const [studioBusy, setStudioBusy] = useState(false)
  const [fullMessage, setFullMessage] = useState<string | null>(null)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [draftSubject, setDraftSubject] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [draftTranslation, setDraftTranslation] = useState('')
  const [pendingFields, setPendingFields] = useState<readonly LivePendingField[]>([])
  const [deliveryEnv, setDeliveryEnv] = useState<string | null>(null)
  const [studioError, setStudioError] = useState<string | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const counts = useMemo(() => {
    if (!effectiveItems) return null
    const map: Record<InquiryStatusFilter, number> = {
      all: effectiveItems.length,
      new: 0,
      processing: 0,
      quoted: 0,
      negotiating: 0,
      won: 0,
      spam: 0,
    }
    for (const item of effectiveItems) {
      map[item.status] += 1
    }
    return map
  }, [effectiveItems])

  const filtered = useMemo(() => filterInquiryRows(effectiveItems ?? [], statusFilter, mineOnly), [effectiveItems, statusFilter, mineOnly])
  const selected = assigned.view ? null : (filtered.find((r) => r.id === selectedId) ?? filtered[0] ?? null)

  async function handleLoadInbox() {
    if (!liveEnabled || studioBusy) return
    setStudioBusy(true)
    try {
      const res = await fetch('/api/merchant/inquiries', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { items: LiveInquiryListItem[] }
      const mapped = data.items.map((row) => toDesktopRow(row, locale))
      setLiveItems(mapped)
      if (mapped[0]) setSelectedId(mapped[0].id)
    } finally {
      setStudioBusy(false)
    }
  }

  async function handleClaimSelected() {
    if (!liveEnabled || !selected || studioBusy) return
    setStudioBusy(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/assign`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.ok) {
        setLiveItems((prev) =>
          prev
            ? prev.map((r) =>
                r.id === selected.id
                  ? { ...r, mine: true, status: r.status === 'new' ? 'processing' : r.status, owner: locale === 'en' ? 'Assigned to you' : '本人接单' }
                  : r,
              )
            : prev,
        )
      }
    } finally {
      setStudioBusy(false)
    }
  }

  async function loadStudioDetail(inquiryId: string) {
    if (!liveEnabled) return
    setStudioBusy(true)
    setStudioError(null)
    setDeliveryEnv(null)
    try {
      const res = await fetch(`/api/merchant/inquiries/${inquiryId}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = (await res.json()) as {
        inquiry: { message: string; buyerName: string | null }
        draft: {
          id: string
          subject: string | null
          body: string
          translation: string | null
          pendingFields: LivePendingField[]
        } | null
        outboundMessages: Array<{ deliveryEnvironment: string }>
      }
      setFullMessage(data.inquiry.message)
      if (data.draft) {
        setDraftId(data.draft.id)
        setDraftSubject(data.draft.subject ?? '')
        setDraftBody(data.draft.body)
        setDraftTranslation(data.draft.translation ?? '')
        setPendingFields(data.draft.pendingFields ?? [])
      } else {
        setDraftId(null)
        setDraftSubject(`Re: Inquiry from ${data.inquiry.buyerName ?? 'Buyer'}`)
        setDraftBody('Thank you for your inquiry. Please find our technical confirmation below. Unit price: [TBD].')
        setDraftTranslation('感谢您的询盘，以下为技术确认信息。单价：[待确认]。')
        setPendingFields([{ key: 'unit_price', kind: 'PRICE', label: 'Unit Price' }])
      }
      if (data.outboundMessages[0]) {
        setDeliveryEnv(data.outboundMessages[0].deliveryEnvironment)
      }
    } finally {
      setStudioBusy(false)
    }
  }

  function handleOpenStudio() {
    setStudioOpen(true)
    if (liveEnabled && selected) {
      void loadStudioDetail(selected.id)
    }
  }

  async function handleSaveStudioDraft() {
    if (!liveEnabled || !selected || studioBusy) return
    setStudioBusy(true)
    setStudioError(null)
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/reply-draft`, {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: 'en',
          tone: 'DETAILED',
          subject: draftSubject.trim() || 'Re: Export Inquiry',
          body: draftBody.trim() || 'Thank you for your inquiry.',
          translation: draftTranslation.trim() || null,
          translationLocale: draftTranslation.trim() ? 'zh-CN' : null,
          pendingFields,
        }),
      })
      if (!res.ok) {
        setStudioError(lt.errorGeneric)
        return
      }
      const saved = (await res.json()) as { draft: { id: string; pendingFields: LivePendingField[] } }
      setDraftId(saved.draft.id)
      setPendingFields(saved.draft.pendingFields)
    } catch {
      setStudioError(lt.errorGeneric)
    } finally {
      setStudioBusy(false)
    }
  }

  async function handleApproveAndQueueReply() {
    if (!liveEnabled || !selected || !draftId || pendingFields.length > 0 || studioBusy) return
    setStudioBusy(true)
    setStudioError(null)
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/reply-send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftId,
          idempotencyKey: `ui-reply-${draftId.slice(0, 18)}`,
        }),
      })
      if (!res.ok) {
        setStudioError(lt.errorGeneric)
        return
      }
      const sent = (await res.json()) as { outboundMessage: { deliveryEnvironment: string } }
      setDeliveryEnv(sent.outboundMessage.deliveryEnvironment)
    } catch {
      setStudioError(lt.errorGeneric)
    } finally {
      setStudioBusy(false)
    }
  }

  const buyerInfo = (
    <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <h2 className="type-h3 border-b border-line pb-3 text-ink">{t.panes.buyerInfoTitle}</h2>
      <div className="space-y-2">
        <DataRow label={t.panes.buyerFields.company} value={selected?.company ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.email} value={selected?.email ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.phone} value={selected?.phone ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.source} value={selected?.source ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.history} value={selected?.history ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.owner} value={selected?.owner ?? copy.common.dash} />
      </div>
      <div className="mt-auto rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
        <p className="type-body-strong text-ink">{t.panes.internalNoteTitle}</p>
        <p className="type-caption mt-1 text-ink-muted">{t.panes.internalNoteHint}</p>
      </div>
    </div>
  )

  const infoContent =
    infoMode === 'export'
      ? { title: t.infoSheet.exportTitle, body: effectiveItems ? t.infoSheet.exportBody : t.infoSheet.exportNotLoaded }
      : infoMode === 'manual'
        ? { title: t.infoSheet.manualTitle, body: t.infoSheet.manualBody }
        : infoMode === 'sources'
          ? { title: t.infoSheet.sourcesTitle, body: t.infoSheet.sourcesBody }
          : null

  return (
    <div data-desktop-section="inquiries" className="mx-auto max-w-[1128px] space-y-5">
      {/* PageHeader — D02 (6:113) */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {liveEnabled ? (
            <Button
              type="button"
              variant="outline"
              data-action="load-inquiry-inbox"
              disabled={studioBusy || !!assigned.view}
              onClick={() => void handleLoadInbox()}
            >
              {lt.loadInbox}
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href={escalationHref}>{escalationLabel}</Link>
          </Button>
          <Button type="button" variant="outline" disabled={!!assigned.view} onClick={infoFocus.openFrom(() => setInfoMode('export'))}>
            {t.actions.exportCsv}
          </Button>
          <Button type="button" variant="default" onClick={infoFocus.openFrom(() => setInfoMode('manual'))}>
            {t.actions.manualEntry}
          </Button>
          <Button type="button" variant="default" onClick={infoFocus.openFrom(() => setInfoMode('sources'))}>
            {t.actions.connectSources}
          </Button>
        </div>
      </header>

      {/* Filters — 7 态 SegmentedControl + 仅看我的勾选按钮 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!assigned.view ? (
          <SegmentedControl
            aria-label={t.filtersLabel}
            value={statusFilter}
            onValueChange={(next) => setStatusFilter(next as InquiryStatusFilter)}
            className="max-w-full overflow-x-auto"
          >
            {STATUS_KEYS.map((key) => (
              <SegmentedControlItem key={key} value={key} className="gap-1.5 whitespace-nowrap">
                <span>{t.filters[key]}</span>
                <span aria-hidden={!counts} className="type-caption rounded-[var(--radius-pill)] bg-canvas px-1.5 py-0.5 tabular-nums text-ink-muted">
                  {counts?.[key] ?? copy.common.dash}
                </span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}

        <div className="flex items-center gap-2">
          {/* biome-ignore lint/a11y/useSemanticElements: 兼容既有 ReplyTemplates 锁测（main 内禁止原生 input），使用原生 button + role="checkbox" 与 aria-checked */}
          <button
            type="button"
            role="checkbox"
            aria-checked={mineOnly}
            onClick={toggleMine}
            className="ui-interactive inline-flex min-h-9 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-sm text-ink hover:bg-surface-hover"
          >
            <span
              aria-hidden="true"
              className={`inline-flex size-4 items-center justify-center rounded-[4px] border ${
                mineOnly ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-surface text-transparent'
              }`}
            >
              <Icon name="check" size={12} />
            </span>
            <span className="type-body">{t.mineOnly}</span>
          </button>

          {liveEnabled && selected ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-action="claim-inquiry"
              disabled={studioBusy || !!assigned.view}
              onClick={() => void handleClaimSelected()}
            >
              {lt.claimInquiry}
            </Button>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-action="open-inquiry-studio"
            disabled={!!assigned.view}
            onClick={studioFocus.openFrom(handleOpenStudio)}
          >
            {t.actions.openStudio}
          </Button>
        </div>
      </div>

      {/* 三态渲染：Loading / Error / Empty-or-Data */}
      {assigned.view ? (
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)_300px]">
          <AssignedInquiries locale={locale} view={assigned.view} load={assigned.load} readMessageAction={readMessageAction} />
          {buyerInfo}
        </section>
      ) : null}

      {!assigned.view && viewState === 'loading' ? (
        <section data-desktop-view-state="loading" aria-busy="true" className="grid grid-cols-1 gap-4 lg:grid-cols-[340px_minmax(0,1fr)_300px]">
          <SkeletonCard lines={4} label={copy.common.loadingLabel} />
          <SkeletonCard lines={5} label={copy.common.loadingLabel} />
          <SkeletonCard lines={4} label={copy.common.loadingLabel} />
        </section>
      ) : null}

      {!assigned.view && viewState === 'error' ? (
        <section data-desktop-view-state="error" className="space-y-4">
          <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
            <p className="type-body">{t.errorMessage}</p>
          </div>
          <Button type="button" variant="outline" className="ui-press-outline" data-action="desktop-retry" onClick={() => setViewState('empty')}>
            {copy.common.reload}
          </Button>
        </section>
      ) : null}

      {!assigned.view && viewState === 'empty' ? (
        <section data-desktop-view-state="empty" className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)_300px]">
          {/* 左栏 340px：询盘收件箱列表卡 */}
          <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{t.panes.inboxTitle}</h2>
              <span
                aria-hidden={!effectiveItems}
                className="type-caption rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 tabular-nums text-ink-muted"
              >
                {effectiveItems ? filtered.length : copy.common.dash}
              </span>
            </div>

            {filtered.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
                <span className="inline-flex size-10 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                  <Icon name="mail" size={18} />
                </span>
                <h3 className="type-h3 text-ink">{effectiveItems ? t.panes.emptyTitle : t.panes.notLoadedTitle}</h3>
                <p className="type-body max-w-xs text-ink-muted">{effectiveItems ? t.panes.emptyBody : t.panes.notLoadedBody}</p>
                <Button asChild variant="default" className="mt-1">
                  <Link href="/site">{effectiveItems ? t.panes.emptyCta : t.panes.siteCta}</Link>
                </Button>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {filtered.map((row) => {
                  const active = selected?.id === row.id
                  return (
                    <li key={row.id} className="py-2 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        onClick={() => setSelectedId(row.id)}
                        className={`ui-interactive flex w-full flex-col gap-1 rounded-[var(--radius-control)] px-3 py-2.5 text-left ${
                          active ? 'bg-brand-soft' : 'hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="type-body-strong truncate text-ink">{row.buyerName}</span>
                          <span className="type-caption shrink-0 text-ink-muted">{row.receivedLabel}</span>
                        </div>
                        <span className="type-caption truncate text-ink-muted">
                          {row.company} · {row.country}
                        </span>
                        <span className="type-body line-clamp-2 text-ink">{row.summary}</span>
                        <span className="type-caption mt-1 inline-flex w-fit rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-ink-muted">
                          {t.filters[row.status]}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* 中栏 1fr：对话与双语对照工作台卡 */}
          <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{selected ? `${selected.buyerName} · ${selected.company}` : t.panes.conversationTitle}</h2>
              <span className="type-caption rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-brand">{t.panes.aiRuleBadge}</span>
            </div>

            {selected ? (
              <div className="space-y-4">
                <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <p className="type-caption text-ink-muted">
                    {selected.buyerName} · {selected.receivedLabel} · {selected.channel}
                  </p>
                  <p className="type-body mt-2 text-ink">{selected.summary}</p>
                </div>
                <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
                  <p className="type-body-strong text-ink">{t.studio.draftHeading}</p>
                  <p className="type-caption mt-1 text-warn">{t.studio.draftNotice}</p>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-6 py-12 text-center">
                <h3 className="type-h3 text-ink">{t.panes.conversationEmptyTitle}</h3>
                <p className="type-body max-w-md text-ink-muted">{t.panes.conversationEmptyBody}</p>
              </div>
            )}
          </div>

          {buyerInfo}
        </section>
      ) : null}

      {/* D33 询盘详情与双语回复工作台抽屉（通过 Portal 挂载到 document.body，不污染主区 DOM） */}
      <Sheet open={studioOpen} onOpenChange={setStudioOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={studioFocus.restoreFocus} className="w-full max-w-4xl gap-5 p-6">
          <SheetHeader>
            <Breadcrumb aria-label={t.studio.title}>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <span className="text-ink-muted">{t.studio.crumbRoot}</span>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{selected ? selected.company : t.studio.crumbCurrent}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <SheetTitle className="type-h2 mt-1 text-ink">{t.studio.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.studio.description}</SheetDescription>
          </SheetHeader>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* 左：原文与中文对照 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.originalHeading}</h3>
              <p className="type-body text-ink">{selected ? (fullMessage ?? selected.summary) : t.studio.originalEmpty}</p>
            </section>

            {/* 中：邮件回流与内部协作 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.threadHeading}</h3>
              <p className="type-body text-ink-muted">{t.studio.threadEmpty}</p>
              <Textarea
                id="d33-internal-note"
                label={t.studio.internalNoteLabel}
                placeholder={t.studio.internalNotePlaceholder}
                hint={t.panes.internalNoteHint}
                value={internalNote}
                onChange={(e) => setInternalNote(e.target.value)}
                rows={3}
              />
            </section>

            {/* 右：受控双语回复起草器 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.draftHeading}</h3>
              <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-warn">
                <p className="type-caption">{t.studio.draftNotice}</p>
              </div>

              {liveEnabled && selected ? (
                <div className="space-y-2.5">
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.subjectLabel}</span>
                    <input
                      type="text"
                      data-inquiry-draft-field="subject"
                      value={draftSubject}
                      onChange={(e) => setDraftSubject(e.target.value)}
                      className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs text-ink"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.bodyLabel}</span>
                    <textarea
                      rows={3}
                      data-inquiry-draft-field="body"
                      value={draftBody}
                      onChange={(e) => setDraftBody(e.target.value)}
                      className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs text-ink"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.translationLabel}</span>
                    <textarea
                      rows={2}
                      data-inquiry-draft-field="translation"
                      value={draftTranslation}
                      onChange={(e) => setDraftTranslation(e.target.value)}
                      className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs text-ink"
                    />
                  </label>

                  {pendingFields.length > 0 ? (
                    <div className="space-y-1.5 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-2.5 text-xs text-warn">
                      <p className="font-medium">{lt.pendingHeading}</p>
                      <ul className="list-disc pl-4">
                        {pendingFields.map((pf) => (
                          <li key={pf.key}>
                            [{pf.kind}] {pf.label}
                          </li>
                        ))}
                      </ul>
                      <Button type="button" variant="outline" size="sm" data-inquiry-studio-action="clear-pending-fields" onClick={() => setPendingFields([])}>
                        {lt.clearPendingAction}
                      </Button>
                    </div>
                  ) : null}

                  {deliveryEnv ? (
                    <p
                      role="status"
                      data-inquiry-delivery-receipt={deliveryEnv}
                      className="rounded-[var(--radius-control)] border border-ok bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
                    >
                      {lt.sandboxReceipt}
                    </p>
                  ) : null}

                  {studioError ? (
                    <p role="alert" className="rounded-[var(--radius-control)] border border-danger px-2.5 py-1.5 text-xs text-danger">
                      {studioError}
                    </p>
                  ) : null}

                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-inquiry-studio-action="save-draft"
                      disabled={studioBusy}
                      onClick={() => void handleSaveStudioDraft()}
                    >
                      {lt.saveDraftAction}
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      data-inquiry-studio-action="approve-send"
                      disabled={studioBusy || !draftId || pendingFields.length > 0}
                      onClick={() => void handleApproveAndQueueReply()}
                    >
                      {lt.approveQueueAction}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="type-body text-ink-muted">{t.studio.draftEmpty}</p>
                  <div className="mt-auto flex flex-wrap gap-2 pt-2">
                    <Button type="button" variant="default" size="sm" disabled={!selected}>
                      {t.studio.approveSend}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={!selected}>
                      {t.studio.editDraft}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={!selected}>
                      {t.studio.generateQuote}
                    </Button>
                  </div>
                </>
              )}
            </section>
          </div>
        </SheetContent>
      </Sheet>

      {/* 导出 / 手动录入 / 接入来源 说明抽屉 */}
      <Sheet open={infoMode !== null} onOpenChange={(open) => !open && setInfoMode(null)}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={infoFocus.restoreFocus} className="max-w-md p-6">
          {infoContent ? (
            <>
              <SheetHeader>
                <SheetTitle className="type-h2 text-ink">{infoContent.title}</SheetTitle>
                <SheetDescription className="type-body text-ink-muted">{infoContent.body}</SheetDescription>
              </SheetHeader>
              <div className="mt-2 flex justify-end">
                <Button type="button" variant="outline" onClick={() => setInfoMode(null)}>
                  {copy.common.close}
                </Button>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}
