'use client'

import { detectMessageLanguage } from '@platform/crm-inquiries/inquiry-insight'
import type { EnabledAdminLocale } from '@platform/i18n'
import { useRouter } from 'next/navigation'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { draftQuoteName, toShortQuoteRef } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { AiCheckTick } from '@/components/ai/ai-check-tick'
import { forgetAiAnswer } from '@/components/ai/metered-text-box'
import type { InquiryNotificationState } from '@/components/desktop/inquiries-notification-messages'
import { InquiryNotificationRecoveryPanel } from '@/components/desktop/inquiries-notification-recovery'
import { Icon } from '@/components/icons'
import { AiReplyBox, type AiReplyText, aiReplyKey } from '@/components/inquiries/ai-reply-box'
import { LiveInquiryThread } from '@/components/inquiries/live-inquiry-thread'
import {
  changedMeanwhile,
  lastReplyHeader,
  newerReply,
  newestReplyId,
  replySaveWords,
  replySubject,
  type SeenReply,
  seenHeader,
  seenReply,
} from '@/components/inquiries/saved-reply'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { assignedWord, CLAIM_ONLY_IF_FREE, claimRefusal } from '@/lib/claim-only-if-free'
import { inquiryChannelText } from '@/lib/inquiry-channel-label'
import { refusedSendText } from '@/lib/refused-send-text'
import { rightsRefusal } from '@/lib/rights-changed'
import { cn } from '@/lib/utils'
import { InquiryStudioDialog } from './inquiry-studio-dialog'
import {
  buildIdempotencyKey,
  canActorMutateInquiry,
  filterStudioInquiries,
  INQUIRY_API_ENDPOINTS,
  type InquiryActorRole,
  type InquiryDeliveryRecordInput,
  type InquiryLifecycleEventInput,
  type InquiryReplyDraftInput,
  type InquiryStudioItemInput,
  type InquiryStudioSnapshotInput,
  type InquiryStudioState,
  inquiryFailureText,
  inquiryMailRefusal,
  type NormalizedInquiryAttachment,
  type NormalizedInquiryDeliveryRecord,
  type NormalizedInquiryStudioItem,
  type NormalizedInquiryStudioSnapshot,
  normalizeInquiryDeliveries,
  normalizeInquiryEvents,
  normalizeInquiryReplyDraft,
  normalizeInquiryStudioItem,
  normalizeInquiryStudioSnapshot,
  quoteRefusalReason,
  type ReplyDraftTone,
  type ReplyDraftValidationErrorCode,
  redactRawUuids,
  resolveInquiryStudioState,
  validateInternalNoteInput,
  validateReplyDraftInput,
} from './inquiry-studio-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { placeTemplate, TemplatePicker } from './template-picker'

export interface InquiryStudioWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: InquiryStudioSnapshotInput | null
  readonly autoFetch?: boolean
  readonly fetchTelemetry?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onNavigate?: (href: string) => void
}

type StudioFilterKey = 'all' | 'actionable' | 'quoted' | 'flagged'

type StudioFeedbackState =
  | { readonly kind: 'none' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string; readonly claimInquiryId?: string }

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

async function safeReadJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await res.json()
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return data as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function substateBadgeStyle(state: InquiryStudioState): string {
  switch (state) {
    case 'spam':
    case 'quarantine':
    case 'blocked':
    case 'send_failed_retry':
      return 'border-danger/30 bg-danger-soft text-danger'
    case 'needs_approval':
    case 'internal_note':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'sent_receipt':
    case 'converted_quote':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'attachment_preview':
      return 'border-brand/30 bg-brand-soft text-brand'
    case 'readonly_non_assignee':
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function deliveryStatusBadgeStyle(status: NormalizedInquiryDeliveryRecord['status']): string {
  switch (status) {
    case 'delivered':
    case 'sent':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'failed':
    case 'complained':
      return 'border-danger/30 bg-danger-soft text-danger'
    case 'queued':
    case 'retrying':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'unconfigured':
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function deriveNotificationRecoveryState(deliveries: readonly NormalizedInquiryDeliveryRecord[]): InquiryNotificationState {
  const emailItem = deliveries.find((d) => d.channel === 'email')
  if (emailItem?.status === 'failed') return 'recovery_temp_rejected'
  if (emailItem?.status === 'retrying') return 'recovery_waiting'
  if (emailItem?.status === 'delivered' || emailItem?.status === 'sent') return 'recovery_accepted'
  const inAppItem = deliveries.find((d) => d.channel === 'in_app')
  if (inAppItem?.status === 'queued') return 'in_app_queued'
  return 'presales_assigned'
}

export function InquiryStudioRoutedWorkbench(props: Omit<InquiryStudioWorkbenchProps, 'onNavigate'>) {
  const router = useRouter()
  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href)
    },
    [router],
  )
  return <InquiryStudioWorkbench {...props} onNavigate={handleNavigate} />
}

export function InquiryStudioWorkbench({ locale, initialSnapshot, autoFetch, fetchTelemetry, viewportMode = 'auto', onNavigate }: InquiryStudioWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()

  const blockedHeadingRef = useRef<HTMLHeadingElement>(null)
  const draftSubjectRef = useRef<HTMLInputElement>(null)
  const draftBodyRef = useRef<HTMLTextAreaElement>(null)
  // where the cursor was when the body was last left, for a template inserted afterwards
  const draftCaretRef = useRef<{ inquiryId: string; at: number } | null>(null)
  const internalNoteRef = useRef<HTMLTextAreaElement>(null)
  const attemptSeqRef = useRef(0)

  const shouldAutoFetchList = autoFetch ?? !initialSnapshot
  const shouldFetchTelemetry = fetchTelemetry ?? autoFetch ?? true

  const initialNormalized = useMemo<NormalizedInquiryStudioSnapshot | null>(
    () => (initialSnapshot ? normalizeInquiryStudioSnapshot(initialSnapshot) : null),
    [initialSnapshot],
  )

  const [fetchPhase, setFetchPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected'>(
    initialNormalized ? 'ready' : shouldAutoFetchList ? 'loading' : 'unconnected',
  )
  const [forbidden403, setForbidden403] = useState(false)
  const [actorRole, setActorRole] = useState<InquiryActorRole>(() => initialNormalized?.actorRole ?? 'member')
  const [channelConfigured, setChannelConfigured] = useState<boolean>(() => initialNormalized?.channelConfigured ?? false)
  const [inquiries, setInquiries] = useState<readonly NormalizedInquiryStudioItem[]>(() => initialNormalized?.inquiries ?? [])
  const [selectedInquiryId, setSelectedInquiryId] = useState<string | null>(() => initialNormalized?.initialSelectedInquiryId ?? null)

  // the row the member clicked; the workbench also selects one by itself
  const [openedInquiryId, setOpenedInquiryId] = useState<string | null>(null)

  // 列表筛选与 390 窄屏分屏切换状态
  const [filterKey, setFilterKey] = useState<StudioFilterKey>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [mobileActivePane, setMobileActivePane] = useState<'list' | 'detail'>(() => (initialNormalized?.initialSelectedInquiryId ? 'detail' : 'list'))

  // 子状态叠加层（附件预览 / 内部备注）与焦点信号
  const [activeOverlayState, setActiveOverlayState] = useState<'internal_note' | 'attachment_preview' | null>(null)
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null)
  const [blockedFocusTick, setBlockedFocusTick] = useState(0)
  const [focusDraftBodyTick, setFocusDraftBodyTick] = useState(0)

  // 受控双语回复草稿状态
  const [isEditingDraft, setIsEditingDraft] = useState(false)
  const [draftTone, setDraftTone] = useState<ReplyDraftTone>('DETAILED')
  const [draftSubject, setDraftSubject] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [draftTranslation, setDraftTranslation] = useState('')
  const [draftValidationCode, setDraftValidationCode] = useState<ReplyDraftValidationErrorCode | null>(null)

  // 内部备注表单状态
  const [noteText, setNoteText] = useState('')
  const [noteInvalid, setNoteInvalid] = useState(false)

  // 原生 <dialog> 确认状态与在途锁定
  const [spamDialogOpen, setSpamDialogOpen] = useState(false)
  const [quarantineDialogOpen, setQuarantineDialogOpen] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [sendingReply, setSendingReply] = useState(false)
  const [creatingQuote, setCreatingQuote] = useState(false)
  const spentDraftIds = useRef(new Set<string>())
  /** per inquiry: the saved draft as this screen last saw it, and the drafts this screen wrote itself */
  const seenReplies = useRef(new Map<string, SeenReply>())
  /** per inquiry, the newest reply this screen knew of when it first loaded it, or sent itself */
  const lastReplies = useRef(new Map<string, string | null>())
  const writtenDraftIds = useRef(new Set<string>())
  /** the inquiry whose model-written reply the member ticked as checked */
  const [aiCheckedFor, setAiCheckedFor] = useState<string | null>(null)
  const [savingNote, setSavingNote] = useState(false)
  const [patchingStatus, setPatchingStatus] = useState(false)
  const [retryingDeliveryId, setRetryingDeliveryId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<StudioFeedbackState>({ kind: 'none' })

  const selectedInquiry = useMemo<NormalizedInquiryStudioItem | null>(
    () => (selectedInquiryId ? (inquiries.find((item) => item.id === selectedInquiryId) ?? null) : null),
    [inquiries, selectedInquiryId],
  )

  const visibleInquiries = useMemo(() => filterStudioInquiries(inquiries, { stateFilter: filterKey, query: searchQuery }), [inquiries, filterKey, searchQuery])

  const canMutateSelected = useMemo(
    () => (selectedInquiry ? canActorMutateInquiry({ actorRole, isMine: selectedInquiry.isMine, forbidden403 }) : false),
    [actorRole, forbidden403, selectedInquiry],
  )

  const activeInqState = useMemo<InquiryStudioState | null>(
    () =>
      selectedInquiry
        ? resolveInquiryStudioState({
            inquiry: selectedInquiry,
            actorRole,
            forbidden403,
            activeOverlayState,
          })
        : null,
    [activeOverlayState, actorRole, forbidden403, selectedInquiry],
  )

  const isReadonlyNonAssignee = activeInqState === 'readonly_non_assignee'
  // an erased buyer has nobody to answer: no state card, draft or reply action
  const buyerErased = selectedInquiry?.buyerErased === true
  const cardState = buyerErased ? null : activeInqState

  // 当外部 initialSnapshot 更新时同步
  useEffect(() => {
    if (initialSnapshot) {
      const normalized = normalizeInquiryStudioSnapshot(initialSnapshot)
      setActorRole(normalized.actorRole)
      setChannelConfigured(normalized.channelConfigured)
      setInquiries(normalized.inquiries)
      setSelectedInquiryId(normalized.initialSelectedInquiryId)
      setMobileActivePane(normalized.initialSelectedInquiryId ? 'detail' : 'list')
      setActiveOverlayState(null)
      setIsEditingDraft(false)
      setForbidden403(false)
      setFetchPhase('ready')
    }
  }, [initialSnapshot])

  // 切换选中询盘时同步草稿输入与内部备注（仅在切换 inquiryId 时初始化，避免失败重试时丢失已编辑草稿）
  const syncedInquiryIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!selectedInquiry) {
      syncedInquiryIdRef.current = null
      setDraftSubject('')
      setDraftBody('')
      setDraftTranslation('')
      setNoteText('')
      setDraftValidationCode(null)
      setNoteInvalid(false)
      return
    }
    if (syncedInquiryIdRef.current !== selectedInquiry.id) {
      syncedInquiryIdRef.current = selectedInquiry.id
      setDraftTone(selectedInquiry.draft?.tone ?? 'DETAILED')
      setDraftSubject(selectedInquiry.draft?.subject ?? '')
      setDraftBody(selectedInquiry.draft?.body ?? '')
      const matchesCurrentLocale = !selectedInquiry.draft?.translationLocale || selectedInquiry.draft.translationLocale === locale
      setDraftTranslation(matchesCurrentLocale ? (selectedInquiry.draft?.translation ?? '') : '')
      setNoteText(selectedInquiry.internalNote ?? '')
      setDraftValidationCode(null)
      setNoteInvalid(false)
      setPreviewAttachmentId(selectedInquiry.attachments[0]?.id ?? null)
    }
  }, [locale, selectedInquiry])

  // 内容被拦截时自动将焦点移至拦截卡片标题
  useEffect(() => {
    if (activeInqState === 'blocked' && blockedFocusTick >= 0) {
      blockedHeadingRef.current?.focus()
    }
  }, [activeInqState, blockedFocusTick])

  // 点击「改写后再发」时将焦点平滑移至正文输入框
  useEffect(() => {
    if (focusDraftBodyTick > 0 && isEditingDraft) {
      draftBodyRef.current?.focus()
    }
  }, [focusDraftBodyTick, isEditingDraft])

  const updateInquiryById = useCallback((inquiryId: string, updater: (prev: NormalizedInquiryStudioItem) => NormalizedInquiryStudioItem) => {
    setInquiries((prev) => prev.map((item) => (item.id === inquiryId ? updater(item) : item)))
  }, [])

  const loadInboxList = useCallback(async () => {
    if (typeof fetch !== 'function') {
      setFetchPhase('unconnected')
      return
    }
    setFetchPhase('loading')
    try {
      const res = await fetch(INQUIRY_API_ENDPOINTS.list, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      const payload = await safeReadJsonObject(res)
      if (res.status === 404 || res.status === 501) {
        setFetchPhase('unconnected')
        return
      }
      if (res.status === 403) {
        setForbidden403(true)
        setFetchPhase('ready')
        return
      }
      if (!res.ok) {
        setFetchPhase('error')
        return
      }
      const rawItems = Array.isArray(payload?.items)
        ? (payload.items as InquiryStudioItemInput[])
        : Array.isArray(payload?.inquiries)
          ? (payload.inquiries as InquiryStudioItemInput[])
          : []
      const configured = Boolean(payload?.channelConfigured)
      const normalizedList = rawItems.map((raw, idx) => normalizeInquiryStudioItem(raw, idx, configured))
      setChannelConfigured(configured)
      setInquiries(normalizedList)
      setSelectedInquiryId((prev) => (prev && normalizedList.some((i) => i.id === prev) ? prev : (normalizedList[0]?.id ?? null)))
      setFetchPhase('ready')
    } catch {
      setFetchPhase('error')
    }
  }, [])

  useEffect(() => {
    if (shouldAutoFetchList) {
      void loadInboxList()
    }
  }, [loadInboxList, shouldAutoFetchList])

  const loadInquiryTelemetry = useCallback(
    async (inquiryId: string) => {
      if (typeof fetch !== 'function') return
      try {
        const [delivRes, eventsRes] = await Promise.all([
          fetch(INQUIRY_API_ENDPOINTS.deliveries(inquiryId), {
            method: 'GET',
            headers: { accept: 'application/json' },
          }),
          fetch(INQUIRY_API_ENDPOINTS.events(inquiryId), {
            method: 'GET',
            headers: { accept: 'application/json' },
          }),
        ])
        const [delivJson, eventsJson] = await Promise.all([safeReadJsonObject(delivRes), safeReadJsonObject(eventsRes)])
        const rawDeliveries = delivRes.ok && Array.isArray(delivJson?.deliveries) ? (delivJson.deliveries as InquiryDeliveryRecordInput[]) : []
        const rawEvents = eventsRes.ok && Array.isArray(eventsJson?.events) ? (eventsJson.events as InquiryLifecycleEventInput[]) : []

        if (delivRes.ok && !lastReplies.current.has(inquiryId)) {
          lastReplies.current.set(inquiryId, newestReplyId(delivJson?.outboundMessages as { id?: string; kind?: string }[] | undefined))
        }

        updateInquiryById(inquiryId, (prev) => ({
          ...prev,
          deliveries: normalizeInquiryDeliveries(rawDeliveries),
          events: normalizeInquiryEvents(rawEvents),
        }))
      } catch {
        updateInquiryById(inquiryId, (prev) => ({
          ...prev,
          deliveries: prev.deliveries ?? [],
          events: prev.events ?? [],
        }))
      }
    },
    [updateInquiryById],
  )

  useEffect(() => {
    if (!shouldFetchTelemetry || !selectedInquiryId) return
    const target = inquiries.find((item) => item.id === selectedInquiryId)
    if (!target) return
    if (target.deliveries === null || target.events === null) {
      void loadInquiryTelemetry(selectedInquiryId)
    }
  }, [inquiries, loadInquiryTelemetry, selectedInquiryId, shouldFetchTelemetry])

  const handleSelectInquiry = (inquiryId: string) => {
    setSelectedInquiryId(inquiryId)
    setOpenedInquiryId(inquiryId)
    setActiveOverlayState(null)
    setIsEditingDraft(false)
    setFeedback({ kind: 'none' })
    setMobileActivePane('detail')
  }

  const navigateToQuote = useCallback(
    (quoteId: string) => {
      const href = INQUIRY_API_ENDPOINTS.quoteWorkbenchHref(quoteId)
      if (onNavigate) {
        onNavigate(href)
      } else if (typeof window !== 'undefined') {
        window.location.assign(href)
      }
    },
    [onNavigate],
  )

  const handleOpenDraftEditor = () => {
    if (!selectedInquiry || !canMutateSelected) return
    setActiveOverlayState(null)
    setIsEditingDraft(true)
    setDraftValidationCode(null)
  }

  const seenOf = (inquiry: NormalizedInquiryStudioItem): SeenReply => {
    const known = seenReplies.current.get(inquiry.id)
    if (known !== undefined) return known
    const draft = inquiry.draft
    return draft?.id && draft.id !== 'draft-1' && draft.status !== 'SENT' && draft.status !== 'FAILED' ? seenReply(draft) : null
  }

  // what the box shows, as the save takes it
  const tickedFor = (inquiry: NormalizedInquiryStudioItem) => aiCheckedFor === inquiry.id
  // the save body: the tick clears its own pending item and says so to the server
  const saveBody = (inquiry: NormalizedInquiryStudioItem, payload: { readonly pendingFields: readonly { readonly key: string }[] }) =>
    JSON.stringify(tickedFor(inquiry) ? { ...payload, pendingFields: payload.pendingFields.filter((f) => f.key !== 'ai_check'), aiChecked: true } : payload)

  // what the box shows has gone out: it is not sent a second time until the member changes it
  const sentAlready = (inquiry: NormalizedInquiryStudioItem) =>
    inquiry.draft?.status === 'SENT' &&
    (draftBody || inquiry.draft.body || '').trim() === (inquiry.draft.body || '').trim() &&
    (draftSubject || inquiry.draft.subject || '').trim() === (inquiry.draft.subject || '').trim()

  const screenDraft = (inquiry: NormalizedInquiryStudioItem) => {
    const language = inquiry.draft?.language ?? (detectMessageLanguage(draftBody) ?? 'en').replace(/^zh$/, 'zh-CN')
    return validateReplyDraftInput({
      subject: draftSubject || replySubject(inquiry.subject, language),
      body: draftBody,
      translation: draftTranslation,
      tone: draftTone,
      language,
      pendingFields: inquiry.draft?.pendingFields ?? [],
      locale,
    })
  }

  // nothing is saved or sent. The draft gets no id, so the send path saves what is on screen first, with its pending items
  const applyAiDraft = (inquiryId: string, language: string, draft: AiReplyText) => {
    setAiCheckedFor(null)
    // remember what is saved before the box takes other text
    if (selectedInquiry) seenReplies.current.set(inquiryId, seenOf(selectedInquiry))
    setDraftSubject(draft.subject)
    setDraftBody(draft.body)
    setDraftTranslation(draft.translation)
    setDraftValidationCode(null)
    setIsEditingDraft(true)
    updateInquiryById(inquiryId, (prev) => ({
      ...prev,
      subState: null,
      draft: normalizeInquiryReplyDraft(
        {
          id: '',
          status: 'DRAFT',
          tone: draftTone,
          language,
          subject: draft.subject,
          body: draft.body,
          translation: draft.translation || null,
          translationLocale: draft.translationLocale,
          pendingFields: draft.pendingFields,
        },
        channelConfigured,
      ),
    }))
  }

  const handleSaveDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedInquiry || !canMutateSelected || savingDraft) return

    const validation = screenDraft(selectedInquiry)

    if (!validation.ok) {
      setDraftValidationCode(validation.code)
      if (validation.code === 'SUBJECT_REQUIRED') {
        draftSubjectRef.current?.focus()
      } else {
        draftBodyRef.current?.focus()
      }
      return
    }

    setDraftValidationCode(null)
    setDraftSubject(validation.payload.subject)
    setSavingDraft(true)
    try {
      const res = await fetch(INQUIRY_API_ENDPOINTS.replyDraft(selectedInquiry.id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...seenHeader(seenOf(selectedInquiry)) },
        body: saveBody(selectedInquiry, validation.payload),
      })
      const rights = await rightsRefusal(res, locale)
      const changed = await changedMeanwhile(res)
      const payload = await safeReadJsonObject(res)
      if (!res.ok) {
        setFeedback({ kind: 'error', message: rights ?? (changed ? replySaveWords(locale).changed : copy.feedback.actionError) })
        return
      }
      const returnedDraft = (payload?.draft as InquiryReplyDraftInput | undefined) ?? {
        id: selectedInquiry.draft?.id ?? '00000000-0000-4000-8000-000000000001',
        status: 'DRAFT',
        ...validation.payload,
      }
      const normalizedDraft = normalizeInquiryReplyDraft(returnedDraft, channelConfigured)
      seenReplies.current.set(selectedInquiry.id, seenReply(validation.payload))
      forgetAiAnswer(aiReplyKey(selectedInquiry.id))
      writtenDraftIds.current.add(normalizedDraft.id)
      updateInquiryById(selectedInquiry.id, (prev) => ({
        ...prev,
        subState: prev.subState === 'blocked' || prev.subState === 'send_failed_retry' ? null : prev.subState,
        draft: normalizedDraft,
      }))
      setFeedback({ kind: 'success', message: copy.feedback.draftSaved })
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
    } finally {
      setSavingDraft(false)
    }
  }

  const answeredBlocked = (res: Response, payload: Record<string, unknown> | null) =>
    res.status === 422 || String(payload?.status ?? '').toUpperCase() === 'BLOCKED' || String(payload?.code ?? '').toUpperCase() === 'CONTENT_BLOCKED'

  const showBlocked = (payload: Record<string, unknown> | null, draftId: string) => {
    if (!selectedInquiry) return
    const rawReason = String(payload?.blockReason ?? payload?.reason ?? copy.substates.blocked.defaultReason)
    const rawSuggestion = String(payload?.blockSuggestion ?? payload?.suggestion ?? copy.substates.blocked.defaultSuggestion)
    updateInquiryById(selectedInquiry.id, (prev) => ({
      ...prev,
      subState: 'blocked',
      draft: normalizeInquiryReplyDraft(
        {
          id: draftId,
          status: 'BLOCKED',
          tone: draftTone,
          language: prev.draft?.language ?? 'en',
          subject: draftSubject || prev.draft?.subject || '',
          body: draftBody || prev.draft?.body || '',
          translation: draftTranslation || null,
          translationLocale: locale,
          pendingFields: prev.draft?.pendingFields ?? [],
          blockReason: redactRawUuids(rawReason, 'DRF'),
          blockSuggestion: redactRawUuids(rawSuggestion, 'DRF'),
        },
        channelConfigured,
      ),
    }))
    setBlockedFocusTick((n) => n + 1)
  }

  const showSendFailed = (draftId: string, reason: string) => {
    if (!selectedInquiry) return
    updateInquiryById(selectedInquiry.id, (prev) => ({
      ...prev,
      subState: 'send_failed_retry',
      draft: normalizeInquiryReplyDraft(
        {
          id: draftId,
          status: 'FAILED',
          tone: draftTone,
          language: prev.draft?.language ?? 'en',
          subject: draftSubject || prev.draft?.subject || '',
          body: draftBody || prev.draft?.body || '',
          translation: draftTranslation || null,
          translationLocale: locale,
          pendingFields: prev.draft?.pendingFields ?? [],
          failureReason: redactRawUuids(reason, 'DRF'),
        },
        channelConfigured,
      ),
    }))
  }

  const executeReplySend = async () => {
    if (!selectedInquiry || !canMutateSelected || sendingReply) return
    setActiveOverlayState(null)
    setSendingReply(true)

    try {
      // A draft whose send failed cannot be sent again; 'draft-1' is the placeholder for no id.
      const knownDraftId = selectedInquiry.draft?.id ?? ''
      let effectiveDraftId = knownDraftId === 'draft-1' || spentDraftIds.current.has(knownDraftId) ? '' : knownDraftId
      const screen = screenDraft(selectedInquiry)
      if (!screen.ok) {
        setIsEditingDraft(true)
        setDraftValidationCode(screen.code)
        setFocusDraftBodyTick((n) => n + 1)
        return
      }
      let seen = seenOf(selectedInquiry)
      // The send takes the saved draft: what the box shows is saved first. One that was only read is saved too, so that
      // a change somebody else made meanwhile is told instead of sent.
      if (
        !effectiveDraftId ||
        !writtenDraftIds.current.has(effectiveDraftId) ||
        seen?.subject !== screen.payload.subject ||
        seen.body !== screen.payload.body
      ) {
        setDraftSubject(screen.payload.subject)
        const saveRes = await fetch(INQUIRY_API_ENDPOINTS.replyDraft(selectedInquiry.id), {
          method: 'PUT',
          headers: { 'content-type': 'application/json', accept: 'application/json', ...seenHeader(seen) },
          body: saveBody(selectedInquiry, screen.payload),
        })
        const rights = await rightsRefusal(saveRes, locale)
        if (rights) return setFeedback({ kind: 'error', message: rights })
        const changed = await changedMeanwhile(saveRes)
        const saveJson = await safeReadJsonObject(saveRes)
        if (changed) {
          setFeedback({ kind: 'error', message: replySaveWords(locale).changed })
          return
        }
        if (answeredBlocked(saveRes, saveJson)) return showBlocked(saveJson, effectiveDraftId)
        if (!saveRes.ok) {
          showSendFailed(effectiveDraftId, replySaveWords(locale).notSaved)
          return
        }
        effectiveDraftId = String((saveJson?.draft as { id?: string } | undefined)?.id ?? effectiveDraftId)
        seen = seenReply(screen.payload)
        seenReplies.current.set(selectedInquiry.id, seen)
        forgetAiAnswer(aiReplyKey(selectedInquiry.id))
        if (effectiveDraftId) writtenDraftIds.current.add(effectiveDraftId)
      }
      if (!effectiveDraftId) {
        effectiveDraftId = '00000000-0000-4000-8000-000000000001'
      }

      const res = await fetch(INQUIRY_API_ENDPOINTS.replySend(selectedInquiry.id), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...seenHeader(seen),
          ...lastReplyHeader(lastReplies.current.get(selectedInquiry.id)),
        },
        body: JSON.stringify({
          draftId: effectiveDraftId,
          // one key per draft: it survives a reload, and the same draft can never be queued twice
          idempotencyKey: buildIdempotencyKey('send', selectedInquiry.id, effectiveDraftId.replace(/-/g, '').slice(-24)),
        }),
      })
      const rights = await rightsRefusal(res, locale)
      if (rights) return setFeedback({ kind: 'error', message: rights })
      const other = await newerReply(res, locale)
      if (other) {
        // they have read it now: the next press is on purpose
        lastReplies.current.set(selectedInquiry.id, other.id)
        setFeedback({ kind: 'error', message: other.text })
        return
      }
      const payload = await safeReadJsonObject(res)
      const statusUpper = String(payload?.status ?? '').toUpperCase()

      if (answeredBlocked(res, payload)) return showBlocked(payload, effectiveDraftId)

      // nothing went out: a colleague changed the reply, or a [TBD] is still in it
      const refused = await refusedSendText(Response.json(payload ?? {}), locale)
      if (res.status === 409 && refused && !inquiryMailRefusal(String(payload?.reason ?? ''))) {
        setFeedback({ kind: 'error', message: refused })
        return
      }

      const outboundObj = payload?.outboundMessage as { id?: string; deliveryEnvironment?: string; status?: string; failureReason?: string | null } | undefined
      if (outboundObj?.id) lastReplies.current.set(selectedInquiry.id, outboundObj.id)
      if (outboundObj?.status === 'FAILED') {
        // that draft is spent: the next try saves the text as a new one, over no saved reply
        spentDraftIds.current.add(effectiveDraftId)
        seenReplies.current.set(selectedInquiry.id, null)
      }
      if (!res.ok || statusUpper === 'FAILED' || outboundObj?.status === 'FAILED') {
        // reason: the address is on the do-not-send list
        const listed = inquiryMailRefusal(String(payload?.reason ?? '')) ? payload?.reason : undefined
        const rawFail = String(listed ?? outboundObj?.failureReason ?? payload?.failureReason ?? payload?.error ?? copy.feedback.actionError)
        showSendFailed(effectiveDraftId, rawFail)
        return
      }

      seenReplies.current.set(selectedInquiry.id, null)

      const isLiveSent =
        Boolean(payload?.channelConfigured ?? channelConfigured) &&
        String(outboundObj?.deliveryEnvironment ?? '').toUpperCase() === 'LIVE' &&
        String(outboundObj?.status ?? '').toUpperCase() !== 'QUEUED'

      updateInquiryById(selectedInquiry.id, (prev) => ({
        ...prev,
        subState: 'sent_receipt',
        draft: normalizeInquiryReplyDraft(
          {
            id: effectiveDraftId,
            status: 'SENT',
            tone: draftTone,
            language: prev.draft?.language ?? 'en',
            subject: draftSubject || prev.draft?.subject || '',
            body: draftBody || prev.draft?.body || '',
            translation: draftTranslation || null,
            translationLocale: locale,
            pendingFields: [],
            sentAtIso: new Date().toISOString(),
            channelConfigured: isLiveSent,
            deliveryEnvironment: isLiveSent ? 'LIVE' : 'SANDBOX_QUEUE',
          },
          channelConfigured,
        ),
      }))
      setIsEditingDraft(false)
    } catch {
      updateInquiryById(selectedInquiry.id, (prev) => ({
        ...prev,
        subState: 'send_failed_retry',
      }))
    } finally {
      setSendingReply(false)
    }
  }

  const handleCreateQuote = async () => {
    if (!selectedInquiry || !canMutateSelected || creatingQuote) return
    setCreatingQuote(true)
    attemptSeqRef.current += 1
    const seq = attemptSeqRef.current

    try {
      const res = await fetch(INQUIRY_API_ENDPOINTS.quoteDrafts(selectedInquiry.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          currency: 'USD',
          idempotencyKey: buildIdempotencyKey('quote', selectedInquiry.id, seq),
        }),
      })
      const payload = await safeReadJsonObject(res)
      if (!res.ok) {
        const reason = quoteRefusalReason(res.status, selectedInquiry)
        setFeedback(
          reason === 'claim_first'
            ? { kind: 'error', message: copy.feedback.quoteNeedsClaim, claimInquiryId: selectedInquiry.id }
            : { kind: 'error', message: reason === 'other_assignee' ? copy.feedback.quoteOtherAssignee : copy.feedback.actionError },
        )
        return
      }
      const createdQuoteId = String(payload?.id ?? payload?.quoteId ?? '').trim()
      if (!createdQuoteId) {
        setFeedback({ kind: 'error', message: copy.feedback.actionError })
        return
      }
      const quoteShortRef = toShortQuoteRef(createdQuoteId)
      updateInquiryById(selectedInquiry.id, (prev) => ({
        ...prev,
        subState: 'converted_quote',
        linkedQuoteId: createdQuoteId,
        linkedQuoteShortRef: quoteShortRef,
      }))
      setActiveOverlayState(null)
      setFeedback({
        kind: 'success',
        message: formatTemplate(copy.feedback.quoteCreated, { quoteRef: draftQuoteName(locale, createdQuoteId) }),
      })
      navigateToQuote(createdQuoteId)
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
    } finally {
      setCreatingQuote(false)
    }
  }

  const handleClaim = async (forQuote = false): Promise<boolean> => {
    if (!selectedInquiry) return false
    try {
      const res = await fetch(`${INQUIRY_API_ENDPOINTS.list}/${encodeURIComponent(selectedInquiry.id)}/assign`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ...CLAIM_ONLY_IF_FREE, ...(forQuote ? { forQuote } : {}) }),
      })
      if (!res.ok) {
        const rights = await rightsRefusal(res, locale)
        const refused = await claimRefusal(res, selectedInquiry.id, locale)
        if (refused?.reason === 'assigned_elsewhere') {
          const assigneeDisplay = refused.assigneeName ?? assignedWord(locale)
          updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, isMine: false, assigneeDisplay }))
        }
        setFeedback({ kind: 'error', message: rights ?? refused?.message ?? copy.feedback.actionError })
        return false
      }
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
      return false
    }
    updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, isMine: true, subState: null }))
    setFeedback({ kind: 'none' })
    return true
  }

  const handleClaimAndQuote = async () => {
    if (!creatingQuote && (await handleClaim(true))) await handleCreateQuote()
  }

  const handleSaveInternalNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedInquiry || !canMutateSelected || savingNote) return

    const checked = validateInternalNoteInput(noteText)
    if (!checked.ok) {
      setNoteInvalid(true)
      internalNoteRef.current?.focus()
      return
    }

    setNoteInvalid(false)
    setSavingNote(true)
    try {
      const res = await fetch(INQUIRY_API_ENDPOINTS.patchInquiry(selectedInquiry.id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ internalNote: checked.note }),
      })
      if (!res.ok) {
        setFeedback({ kind: 'error', message: copy.feedback.actionError })
        return
      }
      const safeNote = redactRawUuids(checked.note, 'INQ')
      updateInquiryById(selectedInquiry.id, (prev) => ({
        ...prev,
        internalNote: safeNote,
        subState: 'internal_note',
      }))
      setFeedback({ kind: 'success', message: copy.feedback.internalNoteSaved })
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
    } finally {
      setSavingNote(false)
    }
  }

  const handlePatchInquiryStatus = async (nextStatus: 'spam' | 'quarantine' | 'processing' | 'manual_review', extraBody?: Record<string, unknown>) => {
    if (!selectedInquiry || !canMutateSelected || patchingStatus) return
    setPatchingStatus(true)
    // spam only goes back to NEW, through the same release step as the quarantine box
    const restoring = nextStatus === 'processing' && ['SPAM', 'QUARANTINE', 'QUARANTINED'].includes(selectedInquiry.status.toUpperCase())
    try {
      const res = restoring
        ? await fetch(`${INQUIRY_API_ENDPOINTS.patchInquiry(selectedInquiry.id)}/release`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ sourceBox: 'quarantine', targetBox: 'inbox' }),
          })
        : await fetch(INQUIRY_API_ENDPOINTS.patchInquiry(selectedInquiry.id), {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ status: nextStatus, ...extraBody }),
          })
      if (!res.ok) {
        setFeedback({ kind: 'error', message: copy.feedback.actionError })
        return
      }
      setActiveOverlayState(null)
      if (nextStatus === 'spam') {
        setSpamDialogOpen(false)
        updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, status: 'SPAM', subState: 'spam', events: null }))
        setFeedback({ kind: 'success', message: copy.feedback.markedSpam })
      } else if (nextStatus === 'quarantine') {
        setQuarantineDialogOpen(false)
        updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, status: 'QUARANTINE', subState: 'quarantine', events: null }))
        setFeedback({ kind: 'success', message: copy.feedback.markedQuarantine })
      } else if (nextStatus === 'manual_review') {
        updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, status: 'MANUAL_REVIEW', subState: 'needs_approval', events: null }))
        setFeedback({ kind: 'success', message: copy.feedback.handedOffToHuman })
      } else {
        updateInquiryById(selectedInquiry.id, (prev) => ({ ...prev, status: restoring ? 'NEW' : 'IN_PROGRESS', subState: null, events: null }))
        setFeedback({ kind: 'success', message: copy.feedback.restoredNormal })
      }
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
    } finally {
      setPatchingStatus(false)
    }
  }

  const handleRewriteAfterBlocked = () => {
    if (!selectedInquiry || !canMutateSelected) return
    setActiveOverlayState(null)
    setIsEditingDraft(true)
    setFocusDraftBodyTick((n) => n + 1)
  }

  const handleConfirmPendingCommitments = () => {
    if (!selectedInquiry || !canMutateSelected) return
    updateInquiryById(selectedInquiry.id, (prev) => ({
      ...prev,
      subState: null,
      draft: prev.draft
        ? {
            ...prev.draft,
            status: 'DRAFT',
            // the check of a model-written reply is cleared by its own tick only
            pendingFields: prev.draft.pendingFields.filter((f) => f.key === 'ai_check'),
          }
        : null,
    }))
    setFeedback({ kind: 'success', message: copy.feedback.pendingCleared })
  }

  const handlePreviewAttachment = (attachment: NormalizedInquiryAttachment) => {
    setPreviewAttachmentId(attachment.id)
    setActiveOverlayState('attachment_preview')
  }

  const handleRetryDelivery = async (delivery: NormalizedInquiryDeliveryRecord) => {
    if (!selectedInquiry || !canMutateSelected || retryingDeliveryId) return
    setRetryingDeliveryId(delivery.id)
    try {
      const res = await fetch(INQUIRY_API_ENDPOINTS.deliveryRetry(selectedInquiry.id, delivery.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ channel: delivery.channel }),
      })
      const payload = await safeReadJsonObject(res)
      if (!res.ok) {
        const reason = String(payload?.reason ?? '')
        const known = reason in copy.feedback.retryRefused ? copy.feedback.retryRefused[reason as keyof typeof copy.feedback.retryRefused] : null
        setFeedback({ kind: 'error', message: known ?? copy.feedback.actionError })
        return
      }
      const updatedRaw = (payload?.delivery as InquiryDeliveryRecordInput | undefined) ?? {
        id: delivery.id,
        channel: delivery.channel,
        status: 'queued',
        recipientMasked: delivery.recipientMasked,
        attempts: delivery.attempts + 1,
        updatedAtIso: new Date().toISOString(),
      }
      const [normalizedUpdated] = normalizeInquiryDeliveries([updatedRaw])
      if (normalizedUpdated) {
        // a buyer address marks the reply itself (a team alert has none): its failed state is over once the provider takes it
        const replyWentOut = Boolean(payload?.targetEmail) && (normalizedUpdated.status === 'sent' || normalizedUpdated.status === 'delivered')
        updateInquiryById(selectedInquiry.id, (prev) => ({
          ...prev,
          deliveries: (prev.deliveries ?? []).map((d) => (d.id === delivery.id ? normalizedUpdated : d)),
          ...(replyWentOut && prev.draft?.status === 'FAILED'
            ? {
                status: prev.status === 'NEW' ? 'IN_PROGRESS' : prev.status,
                subState: null,
                events: null,
                draft: {
                  ...prev.draft,
                  status: 'SENT' as const,
                  failureReason: null,
                  channelConfigured: true,
                  deliveryEnvironment: 'LIVE' as const,
                  sentAtIso: normalizedUpdated.updatedAtIso || null,
                },
              }
            : {}),
        }))
      }
      const outcome = String(normalizedUpdated?.status ?? '')
      setFeedback(
        outcome === 'failed' || outcome === 'bounced'
          ? { kind: 'error', message: copy.feedback.deliveryRetryFailed }
          : { kind: 'success', message: outcome === 'delivered' || outcome === 'sent' ? copy.feedback.deliveryRetrySent : copy.feedback.deliveryRetryQueued },
      )
    } catch {
      setFeedback({ kind: 'error', message: copy.feedback.actionError })
    } finally {
      setRetryingDeliveryId(null)
    }
  }

  if (fetchPhase === 'loading') {
    return (
      <section
        data-workbench-state="loading"
        data-viewport-mode={viewportMode}
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="w-full min-w-0 space-y-4"
      >
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <SkeletonCard lines={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={7} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={5} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonLine className="h-11 w-48 motion-reduce:animate-none" />
      </section>
    )
  }

  if (fetchPhase === 'error') {
    return (
      <section data-workbench-state="error" data-viewport-mode={viewportMode} className="mx-auto w-full min-w-0 max-w-2xl py-6">
        <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
              <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
              <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
            </div>
          </div>
          <div className="border-t border-line pt-4">
            <Button
              type="button"
              variant="default"
              data-workbench-action="retry-load"
              onClick={() => {
                void loadInboxList()
              }}
              className="ui-press-primary min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  if (fetchPhase === 'unconnected') {
    return (
      <section data-workbench-state="unconnected" data-viewport-mode={viewportMode} className="mx-auto w-full min-w-0 max-w-2xl py-6">
        <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 type-caption font-medium text-ink-muted">
            {copy.states.unconnectedBadge}
          </span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.unconnectedTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedDescription}</p>
        </div>
      </section>
    )
  }

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'
  const activeDeliveries = selectedInquiry?.deliveries ?? []
  // A mail refused for good: say why, and offer neither a resend nor the notification-retry panel.
  const draftRefusal = inquiryMailRefusal(selectedInquiry?.draft?.failureReason)
  const draftFailureText = inquiryFailureText(selectedInquiry?.draft?.failureReason)
  const emailRefused = activeDeliveries.some((d) => d.channel === 'email' && inquiryMailRefusal(d.failureReason))
  const activeEvents = selectedInquiry?.events ?? []
  const activePreviewAttachment = selectedInquiry?.attachments.find((a) => a.id === previewAttachmentId) ?? selectedInquiry?.attachments[0] ?? null
  const previewableTranslation =
    draftTranslation ||
    (selectedInquiry?.draft?.translation && (!selectedInquiry.draft.translationLocale || selectedInquiry.draft.translationLocale === locale)
      ? selectedInquiry.draft.translation
      : null)

  const searchInputId = `${baseId}-inq-search`
  const draftFormHeadingId = `${baseId}-draft-heading`
  const draftToneId = `${baseId}-draft-tone`
  const draftSubjectId = `${baseId}-draft-subject`
  const draftSubjectErrId = `${baseId}-draft-subject-err`
  const draftBodyId = `${baseId}-draft-body`
  const draftBodyErrId = `${baseId}-draft-body-err`
  const draftTranslationId = `${baseId}-draft-translation`
  const noteFormHeadingId = `${baseId}-note-heading`
  const noteTextareaId = `${baseId}-note-textarea`
  const noteErrId = `${baseId}-note-err`

  return (
    <div data-workbench-state="ready" data-viewport-mode={viewportMode} data-mobile-active-pane={mobileActivePane} className="w-full min-w-0 space-y-4">
      {/* 390 窄屏列表/详情分屏导航栏 */}
      <nav
        aria-label={copy.mobileSplit.groupLabel}
        data-mobile-split-nav="true"
        className={cn(
          'grid-cols-2 gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-2 shadow-[var(--shadow-card)]',
          isForcedMobile ? 'grid' : isForcedDesktop ? 'hidden' : 'grid xl:hidden',
        )}
      >
        <Button
          type="button"
          variant={mobileActivePane === 'list' ? 'default' : 'outline'}
          aria-pressed={mobileActivePane === 'list'}
          data-mobile-pane-btn="list"
          onClick={() => setMobileActivePane('list')}
          className="min-h-11 w-full whitespace-normal"
        >
          {copy.mobileSplit.listPane}
        </Button>
        <Button
          type="button"
          variant={mobileActivePane === 'detail' ? 'default' : 'outline'}
          aria-pressed={mobileActivePane === 'detail'}
          data-mobile-pane-btn="detail"
          onClick={() => setMobileActivePane('detail')}
          className="min-h-11 w-full whitespace-normal"
        >
          {copy.mobileSplit.detailPane}
        </Button>
      </nav>

      {/* 操作反馈横幅 */}
      {feedback.kind !== 'none' ? (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          data-studio-feedback={feedback.kind}
          className={cn(
            'flex items-center gap-2.5 rounded-[var(--radius-control)] border px-4 py-3 type-body [overflow-wrap:anywhere]',
            feedback.kind === 'error' ? 'border-danger/30 bg-danger-soft text-danger' : 'border-ok/30 bg-ok-soft text-ok',
          )}
        >
          <Icon name={feedback.kind === 'error' ? 'alertTriangle' : 'check'} size={16} className="shrink-0" />
          <span className="min-w-0 flex-1">{feedback.message}</span>
          {feedback.kind === 'error' && feedback.claimInquiryId && feedback.claimInquiryId === selectedInquiry?.id ? (
            <Button type="button" variant="outline" data-studio-action="claim-and-quote" className="min-h-11" onClick={() => void handleClaimAndQuote()}>
              {copy.feedback.claimAndQuote}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* 1440 三栏 / 390 列表与详情分屏零溢出主体 */}
      <div
        className={cn(
          'min-w-0 gap-4',
          isForcedMobile
            ? 'grid grid-cols-1'
            : isForcedDesktop
              ? 'grid grid-cols-[minmax(16rem,20rem)_minmax(0,1.35fr)_minmax(17rem,22rem)] items-start'
              : 'grid grid-cols-1 items-start xl:grid-cols-[minmax(16rem,20rem)_minmax(0,1.35fr)_minmax(17rem,22rem)]',
        )}
      >
        {/* 第一栏：询盘收件箱筛选与列表 */}
        <aside
          data-studio-column="list"
          aria-label={copy.list.title}
          className={cn(
            'min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]',
            isForcedMobile && mobileActivePane !== 'list'
              ? 'hidden'
              : !isForcedDesktop && !isForcedMobile && mobileActivePane !== 'list'
                ? 'hidden xl:block'
                : 'block',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div className="min-w-0">
              <h2 className="type-h2 text-ink">{copy.list.title}</h2>
              <p className="type-caption text-ink-muted">{formatTemplate(copy.list.subtitle, { count: visibleInquiries.length })}</p>
            </div>
            {selectedInquiry ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-inquiry-clear-selection="true"
                onClick={() => setSelectedInquiryId(null)}
                className="min-h-11"
              >
                {copy.list.clearSelection}
              </Button>
            ) : null}
          </div>

          <search className="min-w-0 space-y-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={searchInputId} className="type-caption font-medium text-ink">
                {copy.list.searchLabel}
              </label>
              <input
                id={searchInputId}
                name="inquirySearch"
                type="search"
                value={searchQuery}
                data-inquiry-search="true"
                placeholder={copy.list.searchPlaceholder}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
              />
            </div>

            <fieldset className="min-w-0 space-y-1.5">
              <legend className="type-caption font-medium text-ink-muted">{copy.list.filterLegend}</legend>
              <div className="grid grid-cols-2 gap-1.5">
                {(['all', 'actionable', 'quoted', 'flagged'] as const).map((key) => (
                  <Button
                    key={key}
                    type="button"
                    size="sm"
                    variant={filterKey === key ? 'default' : 'outline'}
                    aria-pressed={filterKey === key}
                    data-inquiry-filter={key}
                    onClick={() => setFilterKey(key)}
                    className="min-h-11 w-full whitespace-normal"
                  >
                    {copy.list.filters[key]}
                  </Button>
                ))}
              </div>
            </fieldset>
          </search>

          {visibleInquiries.length === 0 ? (
            <div data-inquiries-empty="true" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <p className="type-body-strong text-ink">{copy.states.emptyInquiriesTitle}</p>
              <p className="type-caption text-ink-muted">{copy.states.emptyInquiriesDescription}</p>
              {filterKey !== 'all' || searchQuery ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setFilterKey('all')
                    setSearchQuery('')
                  }}
                  className="min-h-11"
                >
                  {copy.list.clearFilter}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="space-y-2">
              {visibleInquiries.map((item) => {
                const isSelected = item.id === selectedInquiryId
                const itemState = resolveInquiryStudioState({
                  inquiry: item,
                  actorRole,
                  forbidden403,
                })
                const refusal = itemState === 'send_failed_retry' ? inquiryMailRefusal(item.draft?.failureReason) : null
                return (
                  <li key={item.shortRef} className="min-w-0">
                    <button
                      type="button"
                      data-inquiry-select={item.shortRef}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => handleSelectInquiry(item.id)}
                      className={cn(
                        'ui-interactive flex min-h-11 w-full min-w-0 flex-col items-start gap-1.5 rounded-[var(--radius-control)] border p-3 text-left',
                        isSelected ? 'border-brand bg-brand-soft/50 text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                      )}
                    >
                      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5">
                        <span className="type-body-strong truncate">{item.buyerName}</span>
                        <span
                          className={cn('inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 type-caption', substateBadgeStyle(itemState))}
                        >
                          {item.buyerErased ? copy.erased.badge : refusal ? copy.refusals[refusal].label : copy.substates.badges[itemState]}
                        </span>
                      </div>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                        {item.shortRef} · {item.buyerCompany} · {item.buyerCountry}
                      </p>
                      <p className="line-clamp-2 type-caption text-ink [overflow-wrap:anywhere]">{item.message}</p>
                      <span className="type-caption text-ink-subtle">
                        {item.isMine ? copy.list.mineBadge : item.assigneeDisplay ? copy.list.otherAssigneeBadge : copy.list.unassignedBadge}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        {/* 第二栏：买家询盘上下文、10 个子状态卡片、双语草稿编辑区与底部三大动作闭环 */}
        <section
          data-studio-column="workspace"
          aria-label={copy.pageTitle}
          className={cn(
            'min-w-0 space-y-4',
            isForcedMobile && mobileActivePane !== 'detail'
              ? 'hidden'
              : !isForcedDesktop && !isForcedMobile && mobileActivePane !== 'detail'
                ? 'hidden xl:block'
                : 'block',
          )}
        >
          {/* 390 窄屏详情顶部的返回列表快捷按钮 */}
          <div className={cn(isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'xl:hidden')}>
            <Button
              type="button"
              variant="outline"
              data-mobile-back-to-list="true"
              onClick={() => setMobileActivePane('list')}
              className="ui-press-outline min-h-11"
            >
              {copy.mobileSplit.backToList}
            </Button>
          </div>

          {!selectedInquiry || !activeInqState ? (
            <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="space-y-1.5">
                <h2 className="type-h2 text-ink">{copy.states.noSelectionTitle}</h2>
                <p className="type-body text-ink-muted">{copy.states.noSelectionDescription}</p>
              </div>
              <fieldset data-primary-actions="true" className="flex flex-wrap items-center gap-2.5 border-t border-line pt-4">
                <legend className="sr-only">{copy.primaryActions.barLabel}</legend>
                <Button type="button" variant="outline" disabled data-studio-action="edit-draft" className="min-h-11">
                  {copy.primaryActions.editDraft}
                </Button>
                <Button type="button" variant="default" disabled data-studio-action="approve-send" className="min-h-11">
                  {copy.primaryActions.approveSend}
                </Button>
                <Button type="button" variant="secondary" disabled data-studio-action="create-quote" className="min-h-11">
                  {copy.primaryActions.createQuote}
                </Button>
              </fieldset>
            </div>
          ) : (
            <div
              data-inq-detail-pane="true"
              data-inq-state={activeInqState}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
            >
              {/* 顶部买家身份与协作工具条 */}
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
                {/* basis-56: the tool buttons wrap to their own line before the buyer name gets too narrow to read */}
                <div className="min-w-0 flex-1 basis-56 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{selectedInquiry.buyerName}</h2>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                        substateBadgeStyle(activeInqState),
                      )}
                    >
                      {buyerErased
                        ? copy.erased.badge
                        : activeInqState === 'send_failed_retry' && draftRefusal
                          ? copy.refusals[draftRefusal].label
                          : copy.substates.badges[activeInqState]}
                    </span>
                  </div>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {selectedInquiry.shortRef} · {selectedInquiry.buyerCompany} · {inquiryChannelText(selectedInquiry.channel, locale)}
                  </p>
                </div>

                {!isReadonlyNonAssignee ? (
                  <div role="toolbar" aria-label={copy.detail.quickStateToolsLabel} className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={cardState === 'internal_note' ? 'default' : 'outline'}
                      data-studio-action="open-internal-note"
                      onClick={() => setActiveOverlayState((prev) => (prev === 'internal_note' ? null : 'internal_note'))}
                      className="min-h-11"
                    >
                      {copy.detail.openInternalNoteBtn}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-studio-action="open-quarantine-dialog"
                      onClick={() => setQuarantineDialogOpen(true)}
                      className="min-h-11"
                    >
                      {copy.detail.openQuarantineBtn}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-studio-action="open-spam-dialog"
                      onClick={() => setSpamDialogOpen(true)}
                      className="min-h-11"
                    >
                      {copy.detail.openSpamBtn}
                    </Button>
                  </div>
                ) : null}
              </header>

              {/* 十类子状态专属横幅与闭环动作卡片 */}
              {cardState === 'readonly_non_assignee' ? (
                <div
                  role="status"
                  data-readonly-non-assignee="true"
                  data-inq-state-card="readonly_non_assignee"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
                >
                  <h3 className="type-h3 text-ink">{copy.substates.readonly_non_assignee.title}</h3>
                  {selectedInquiry.assigneeDisplay || actorRole === 'viewer' ? (
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.substates.readonly_non_assignee.description}</p>
                  ) : (
                    <>
                      <p data-claim-first="" className="type-body text-ink [overflow-wrap:anywhere]">
                        {copy.substates.claimFirst}
                      </p>
                      <Button type="button" variant="outline" data-studio-action="claim" className="min-h-11" onClick={() => void handleClaim()}>
                        {copy.substates.claim}
                      </Button>
                    </>
                  )}
                </div>
              ) : null}

              {cardState === 'spam' ? (
                <div role="status" data-inq-state-card="spam" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 text-danger">{copy.substates.spam.title}</h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.substates.spam.description}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={patchingStatus}
                    data-studio-action="restore-from-spam"
                    onClick={() => {
                      void handlePatchInquiryStatus('processing')
                    }}
                    className="min-h-11"
                  >
                    {copy.substates.spam.restoreAction}
                  </Button>
                </div>
              ) : null}

              {cardState === 'quarantine' ? (
                <div
                  role="alert"
                  data-inq-state-card="quarantine"
                  className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
                >
                  <div className="space-y-1">
                    <h3 className="type-h3 text-danger">{copy.substates.quarantine.title}</h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.substates.quarantine.description}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={patchingStatus}
                    data-studio-action="release-quarantine"
                    onClick={() => {
                      void handlePatchInquiryStatus('processing')
                    }}
                    className="min-h-11"
                  >
                    {copy.substates.quarantine.releaseAction}
                  </Button>
                </div>
              ) : null}

              {cardState === 'converted_quote' ? (
                <div
                  role="status"
                  data-inq-state-card="converted_quote"
                  className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
                >
                  <div className="space-y-1">
                    <h3 className="type-h3 text-ok">{copy.substates.converted_quote.title}</h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">
                      {formatTemplate(copy.substates.converted_quote.description, {
                        quoteRef: selectedInquiry.linkedQuoteShortRef ?? selectedInquiry.shortRef,
                      })}
                    </p>
                  </div>
                  {selectedInquiry.linkedQuoteId ? (
                    <Button
                      type="button"
                      variant="default"
                      data-studio-action="open-linked-quote"
                      onClick={() => {
                        if (selectedInquiry.linkedQuoteId) navigateToQuote(selectedInquiry.linkedQuoteId)
                      }}
                      className="min-h-11"
                    >
                      {copy.substates.converted_quote.openQuoteAction}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {cardState === 'needs_approval' ? (
                <div
                  role="status"
                  data-inq-state-card="needs_approval"
                  className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
                >
                  <div className="space-y-1">
                    <h3 className="type-h3 text-warn">{copy.substates.needs_approval.title}</h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.substates.needs_approval.description}</p>
                  </div>
                  <div data-pending-commitments="true" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                    <p className="type-caption font-medium text-ink">{copy.substates.needs_approval.pendingListTitle}</p>
                    <ul className="list-inside list-disc space-y-1 type-body text-ink">
                      {(selectedInquiry.draft?.pendingFields.length ?? 0) > 0 ? (
                        selectedInquiry.draft?.pendingFields.map((pf) => <li key={pf.key}>{pf.key === 'ai_check' ? copy.substates.aiCheckItem : pf.label}</li>)
                      ) : (
                        <li>{copy.substates.needs_approval.defaultPendingItem}</li>
                      )}
                    </ul>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-studio-action="confirm-pending-commitments"
                    onClick={handleConfirmPendingCommitments}
                    className="min-h-11"
                  >
                    {copy.substates.needs_approval.confirmCommitmentsAction}
                  </Button>
                </div>
              ) : null}

              {cardState === 'blocked' ? (
                <div
                  role="alert"
                  data-inq-state-card="blocked"
                  className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
                >
                  <div className="space-y-1">
                    <h3 ref={blockedHeadingRef} tabIndex={-1} data-blocked-heading="true" className="type-h3 text-danger focus:outline-none">
                      {copy.substates.blocked.title}
                    </h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.substates.blocked.description}</p>
                  </div>
                  <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
                    <p data-blocked-reason="true" className="type-body text-ink">
                      <span className="font-semibold">{copy.substates.blocked.reasonLabel}: </span>
                      {selectedInquiry.draft?.blockReason ?? copy.substates.blocked.defaultReason}
                    </p>
                    <p data-blocked-suggestion="true" className="type-body text-ink-muted">
                      <span className="font-semibold text-ink">{copy.substates.blocked.suggestionLabel}: </span>
                      {selectedInquiry.draft?.blockSuggestion ?? copy.substates.blocked.defaultSuggestion}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="default" data-blocked-action="rewrite" onClick={handleRewriteAfterBlocked} className="min-h-11">
                      {copy.substates.blocked.rewriteAction}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={patchingStatus}
                      data-blocked-action="handoff-human"
                      onClick={() => {
                        void handlePatchInquiryStatus('manual_review', { handoffToHuman: true })
                      }}
                      className="min-h-11"
                    >
                      {copy.substates.blocked.handoffHumanAction}
                    </Button>
                  </div>
                </div>
              ) : null}

              {cardState === 'send_failed_retry' ? (
                <div
                  role="alert"
                  data-inq-state-card="send_failed_retry"
                  className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
                >
                  <div className="space-y-1">
                    <h3 className="type-h3 text-danger">{draftRefusal ? copy.refusals[draftRefusal].title : copy.substates.send_failed_retry.title}</h3>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">
                      {draftRefusal ? copy.refusals[draftRefusal].description : copy.substates.send_failed_retry.description}
                    </p>
                    {draftFailureText ? <p className="type-caption text-danger [overflow-wrap:anywhere]">{draftFailureText}</p> : null}
                  </div>
                  {/* a pause can be lifted, so it keeps the retry */}
                  {draftRefusal && draftRefusal !== 'paused' ? null : (
                    <Button
                      type="button"
                      variant="default"
                      disabled={sendingReply}
                      data-studio-action="retry-send"
                      onClick={() => {
                        void executeReplySend()
                      }}
                      className="min-h-11"
                    >
                      {copy.substates.send_failed_retry.retrySendAction}
                    </Button>
                  )}
                </div>
              ) : null}

              {cardState === 'sent_receipt' ? (
                <div
                  role="status"
                  data-inq-state-card="sent_receipt"
                  data-receipt-transport={selectedInquiry.draft?.deliveryEnvironment === 'LIVE' ? 'live_sent' : 'queued_unconfigured'}
                  className="space-y-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
                >
                  <h3 className="type-h3 text-ok">
                    {selectedInquiry.draft?.deliveryEnvironment === 'LIVE'
                      ? copy.substates.sent_receipt.liveSentTitle
                      : copy.substates.sent_receipt.queuedUnconfiguredTitle}
                  </h3>
                  <p className="type-body text-ink [overflow-wrap:anywhere]">
                    {selectedInquiry.draft?.deliveryEnvironment === 'LIVE'
                      ? copy.substates.sent_receipt.liveSentDescription
                      : copy.substates.sent_receipt.queuedUnconfiguredDescription}
                  </p>
                  {selectedInquiry.draft?.sentAtIso ? (
                    <p className="type-caption text-ink-muted">
                      {copy.substates.sent_receipt.sentAtLabel}:{' '}
                      <time dateTime={selectedInquiry.draft.sentAtIso} className="tabular-nums">
                        {selectedInquiry.draft.sentAtIso.slice(0, 19).replace('T', ' ')}
                      </time>
                    </p>
                  ) : null}
                </div>
              ) : null}

              {cardState === 'attachment_preview' && activePreviewAttachment ? (
                <div
                  data-inq-state-card="attachment_preview"
                  data-safe-attachment-preview="true"
                  className="space-y-3 rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft/40 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <h3 className="type-h3 text-ink">{copy.substates.attachment_preview.title}</h3>
                      <p className="type-caption text-ink-muted">{copy.substates.attachment_preview.description}</p>
                    </div>
                    {activeOverlayState === 'attachment_preview' ? (
                      <Button type="button" size="sm" variant="outline" onClick={() => setActiveOverlayState(null)} className="min-h-11">
                        {copy.substates.attachment_preview.closePreviewAction}
                      </Button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 sm:grid-cols-2 [overflow-wrap:anywhere]">
                    <DataRow label={copy.substates.attachment_preview.fileNameLabel} value={activePreviewAttachment.fileName} />
                    <DataRow label={copy.substates.attachment_preview.mimeLabel} value={activePreviewAttachment.mimeType} />
                    <DataRow label={copy.substates.attachment_preview.sizeLabel} value={activePreviewAttachment.sizeLabel} />
                    <DataRow
                      label={copy.substates.attachment_preview.scanStatusLabel}
                      value={
                        activePreviewAttachment.scanStatus === 'quarantined'
                          ? copy.substates.attachment_preview.scanQuarantined
                          : activePreviewAttachment.scanStatus === 'pending'
                            ? copy.substates.attachment_preview.scanPending
                            : copy.substates.attachment_preview.scanClean
                      }
                    />
                  </div>
                  {activePreviewAttachment.safeSummary ? (
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
                      <p className="type-caption font-medium text-ink-muted">{copy.substates.attachment_preview.summaryLabel}</p>
                      <p className="mt-1 type-body text-ink">{activePreviewAttachment.safeSummary}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {cardState === 'internal_note' && !isReadonlyNonAssignee ? (
                <form
                  action="/inquiries/studio"
                  method="POST"
                  aria-labelledby={noteFormHeadingId}
                  data-internal-note-form="true"
                  data-inq-state-card="internal_note"
                  onSubmit={(e) => {
                    void handleSaveInternalNote(e)
                  }}
                  className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 p-4"
                >
                  <div className="space-y-1">
                    <h3 id={noteFormHeadingId} className="type-h3 text-ink">
                      {copy.substates.internal_note.title}
                    </h3>
                    <p className="type-caption text-ink-muted">{copy.substates.internal_note.description}</p>
                  </div>
                  {selectedInquiry.internalNote ? (
                    <p className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-caption text-ink [overflow-wrap:anywhere]">
                      <span className="font-semibold">{copy.substates.internal_note.savedNotePrefix}</span> {selectedInquiry.internalNote}
                    </p>
                  ) : null}
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={noteTextareaId} className="type-caption font-medium text-ink">
                      {copy.substates.internal_note.noteLabel}
                    </label>
                    <textarea
                      id={noteTextareaId}
                      ref={internalNoteRef}
                      name="internalNote"
                      rows={3}
                      value={noteText}
                      data-internal-note-input="true"
                      placeholder={copy.substates.internal_note.notePlaceholder}
                      aria-invalid={noteInvalid ? 'true' : 'false'}
                      aria-describedby={noteInvalid ? noteErrId : undefined}
                      onChange={(e) => {
                        setNoteText(e.target.value)
                        if (noteInvalid && e.target.value.trim()) setNoteInvalid(false)
                      }}
                      className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
                    />
                    {noteInvalid ? (
                      <p id={noteErrId} role="alert" className="type-caption text-danger">
                        {copy.substates.internal_note.noteRequiredError}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" variant="default" disabled={savingNote} data-studio-action="save-internal-note" className="min-h-11">
                      {savingNote ? copy.substates.internal_note.savingNoteAction : copy.substates.internal_note.saveNoteAction}
                    </Button>
                  </div>
                </form>
              ) : null}

              {/* 买家档案、原文与附件列表 */}
              <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.buyerCardTitle}</h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 [overflow-wrap:anywhere]">
                  <DataRow label={copy.detail.companyLabel} value={selectedInquiry.buyerCompany} />
                  <DataRow label={copy.detail.countryLabel} value={selectedInquiry.buyerCountry} />
                  <DataRow label={copy.detail.emailLabel} value={selectedInquiry.piiRedacted ? copy.detail.redactedValue : selectedInquiry.buyerEmail} />
                  <DataRow label={copy.detail.phoneLabel} value={selectedInquiry.piiRedacted ? copy.detail.redactedValue : selectedInquiry.buyerPhone} />
                  {selectedInquiry.shippingAddress || selectedInquiry.hasShippingAddress ? (
                    <DataRow
                      label={copy.detail.shippingAddressLabel}
                      value={
                        <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {selectedInquiry.piiRedacted ? copy.detail.redactedValue : (selectedInquiry.shippingAddress ?? '—')}
                        </span>
                      }
                    />
                  ) : null}
                  {selectedInquiry.preferredCallTime ? <DataRow label={copy.detail.preferredCallTimeLabel} value={selectedInquiry.preferredCallTime} /> : null}
                  <DataRow label={copy.detail.channelLabel} value={inquiryChannelText(selectedInquiry.channel, locale)} />
                  <DataRow
                    label={copy.detail.assigneeLabel}
                    value={selectedInquiry.assigneeDisplay ?? (selectedInquiry.isMine ? copy.list.mineBadge : copy.list.unassignedBadge)}
                  />
                  {selectedInquiry.receivedAtIso ? (
                    <DataRow
                      label={copy.detail.receivedAtLabel}
                      value={
                        <time dateTime={selectedInquiry.receivedAtIso} className="tabular-nums">
                          {selectedInquiry.receivedAtIso.slice(0, 16).replace('T', ' ')}
                        </time>
                      }
                    />
                  ) : null}
                </div>

                <div className="space-y-1.5 border-t border-line pt-3">
                  <h4 className="type-caption font-medium text-ink-muted">{copy.detail.originalMessageTitle}</h4>
                  {shouldFetchTelemetry ? (
                    // the later mails of the buyer and what went back, read again after a send
                    <LiveInquiryThread
                      key={`${selectedInquiry.id}:${selectedInquiry.draft?.status ?? ''}:${selectedInquiry.draft?.sentAtIso ?? ''}`}
                      inquiryId={selectedInquiry.id}
                      locale={locale}
                      editorOpen={false}
                      preview={openedInquiryId !== selectedInquiry.id}
                      fallback={<p className="type-body text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{selectedInquiry.message}</p>}
                    />
                  ) : (
                    <p className="type-body text-ink whitespace-pre-wrap [overflow-wrap:anywhere]">{selectedInquiry.message}</p>
                  )}
                </div>

                <div className="space-y-2 border-t border-line pt-3">
                  <h4 className="type-caption font-medium text-ink-muted">{copy.detail.attachmentsTitle}</h4>
                  {selectedInquiry.attachments.length === 0 ? (
                    <p className="type-caption text-ink-subtle">{copy.detail.noAttachments}</p>
                  ) : (
                    <ul className="space-y-2">
                      {selectedInquiry.attachments.map((att) => (
                        <li
                          key={att.shortRef}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2"
                        >
                          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            <p className="type-body-strong text-ink">{att.fileName}</p>
                            <p className="type-caption text-ink-muted">
                              {att.shortRef} · {att.sizeLabel} · {att.mimeType}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-preview-attachment={att.shortRef}
                            onClick={() => handlePreviewAttachment(att)}
                            className="min-h-11"
                          >
                            {copy.detail.previewAttachmentBtn}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {canMutateSelected && !isReadonlyNonAssignee && !buyerErased && selectedInquiry.sellerNameMissing ? (
                <SellerNameNotice locale={locale} name={selectedInquiry.sellerNameSeen} />
              ) : null}

              {canMutateSelected && !isReadonlyNonAssignee && !buyerErased ? (
                <AiReplyBox
                  key={selectedInquiry.id}
                  locale={locale}
                  inquiryId={selectedInquiry.id}
                  language={selectedInquiry.draft?.language ?? (detectMessageLanguage(selectedInquiry.message) ?? 'en').replace(/^zh$/, 'zh-CN')}
                  tone={draftTone}
                  disabled={savingDraft || sendingReply}
                  hasText={() => Boolean(draftSubject.trim() || draftBody.trim() || draftTranslation.trim())}
                  onApply={(draft) =>
                    applyAiDraft(
                      selectedInquiry.id,
                      selectedInquiry.draft?.language ?? (detectMessageLanguage(selectedInquiry.message) ?? 'en').replace(/^zh$/, 'zh-CN'),
                      draft,
                    )
                  }
                />
              ) : null}

              {/* 受控双语回复草稿区：可写角色进入编辑态时渲染表单，否则展示只读预览 */}
              {buyerErased ? (
                <p data-buyer-erased="" role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink">
                  {copy.erased.notice}
                </p>
              ) : !isReadonlyNonAssignee && isEditingDraft ? (
                <form
                  action="/inquiries/studio"
                  method="POST"
                  aria-labelledby={draftFormHeadingId}
                  data-draft-form="true"
                  onSubmit={(e) => {
                    void handleSaveDraft(e)
                  }}
                  className="space-y-4 rounded-[var(--radius-control)] border border-brand/30 bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <h3 id={draftFormHeadingId} className="type-h3 text-ink">
                        {copy.draftEditor.sectionTitle}
                      </h3>
                      <p className="type-caption text-ink-muted">{copy.draftEditor.sectionSubtitle}</p>
                    </div>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setIsEditingDraft(false)} className="min-h-11">
                      {copy.draftEditor.collapseEditorButton}
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={draftToneId} className="type-caption font-medium text-ink">
                      {copy.draftEditor.toneLabel}
                    </label>
                    <select
                      id={draftToneId}
                      name="tone"
                      value={draftTone}
                      data-draft-tone="true"
                      onChange={(e) => setDraftTone(e.target.value as ReplyDraftTone)}
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
                    >
                      <option value="SHORT">{copy.draftEditor.tones.SHORT}</option>
                      <option value="DETAILED">{copy.draftEditor.tones.DETAILED}</option>
                      <option value="FOLLOW_UP">{copy.draftEditor.tones.FOLLOW_UP}</option>
                    </select>
                  </div>

                  <TemplatePicker
                    key={selectedInquiry.id}
                    locale={locale}
                    buyerName={selectedInquiry.piiRedacted || selectedInquiry.buyerName === selectedInquiry.shortRef ? null : selectedInquiry.buyerName}
                    buyerCompany={selectedInquiry.piiRedacted || selectedInquiry.buyerCompany === '—' ? null : selectedInquiry.buyerCompany}
                    onInsert={(subject, body) => {
                      if (subject) setDraftSubject((typed) => (typed.trim() ? typed : subject))
                      const caret = draftCaretRef.current?.inquiryId === selectedInquiry.id ? draftCaretRef.current.at : null
                      setDraftBody((typed) => placeTemplate(typed, body, caret))
                      setDraftValidationCode(null)
                    }}
                  />

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={draftSubjectId} className="type-caption font-medium text-ink">
                      {copy.draftEditor.subjectLabel}
                    </label>
                    <input
                      id={draftSubjectId}
                      ref={draftSubjectRef}
                      name="subject"
                      type="text"
                      value={draftSubject}
                      data-draft-subject="true"
                      placeholder={copy.draftEditor.subjectPlaceholder}
                      aria-invalid={draftValidationCode === 'SUBJECT_REQUIRED' ? 'true' : 'false'}
                      aria-describedby={draftValidationCode === 'SUBJECT_REQUIRED' ? draftSubjectErrId : undefined}
                      onChange={(e) => {
                        setDraftSubject(e.target.value)
                        if (draftValidationCode === 'SUBJECT_REQUIRED' && e.target.value.trim()) {
                          setDraftValidationCode(null)
                        }
                      }}
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
                    />
                    {draftValidationCode === 'SUBJECT_REQUIRED' ? (
                      <p id={draftSubjectErrId} role="alert" className="type-caption text-danger">
                        {copy.draftEditor.validation.SUBJECT_REQUIRED}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={draftBodyId} className="type-caption font-medium text-ink">
                      {copy.draftEditor.bodyLabel}
                    </label>
                    <textarea
                      id={draftBodyId}
                      ref={draftBodyRef}
                      name="body"
                      rows={5}
                      value={draftBody}
                      data-draft-body="true"
                      onBlur={(e) => {
                        draftCaretRef.current = { inquiryId: selectedInquiry.id, at: e.target.selectionStart }
                      }}
                      placeholder={copy.draftEditor.bodyPlaceholder}
                      aria-invalid={draftValidationCode === 'BODY_REQUIRED' ? 'true' : 'false'}
                      aria-describedby={draftValidationCode === 'BODY_REQUIRED' ? draftBodyErrId : undefined}
                      onChange={(e) => {
                        setDraftBody(e.target.value)
                        if (draftValidationCode === 'BODY_REQUIRED' && e.target.value.trim()) {
                          setDraftValidationCode(null)
                        }
                      }}
                      className="ui-interactive min-h-28 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
                    />
                    {draftValidationCode === 'BODY_REQUIRED' ? (
                      <p id={draftBodyErrId} role="alert" className="type-caption text-danger">
                        {copy.draftEditor.validation.BODY_REQUIRED}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={draftTranslationId} className="type-caption font-medium text-ink">
                      {copy.draftEditor.translationLabel}
                    </label>
                    <textarea
                      id={draftTranslationId}
                      name="translation"
                      rows={3}
                      value={draftTranslation}
                      data-draft-translation="true"
                      aria-invalid="false"
                      placeholder={copy.draftEditor.translationPlaceholder}
                      onChange={(e) => {
                        setDraftTranslation(e.target.value)
                      }}
                      className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" variant="default" disabled={savingDraft} data-studio-action="save-draft" className="min-h-11">
                      {savingDraft ? copy.draftEditor.savingDraftButton : copy.draftEditor.saveDraftButton}
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 [overflow-wrap:anywhere]">
                  <h3 className="type-h3 text-ink">{copy.draftEditor.readonlyPreviewTitle}</h3>
                  {draftSubject || draftBody || selectedInquiry.draft ? (
                    <div className="space-y-2">
                      <p className="type-body-strong text-ink">{draftSubject || selectedInquiry.draft?.subject}</p>
                      <p className="type-body text-ink">{draftBody || selectedInquiry.draft?.body}</p>
                      {previewableTranslation ? <p className="border-t border-line pt-2 type-caption text-ink-muted">{previewableTranslation}</p> : null}
                    </div>
                  ) : (
                    <p className="type-body text-ink-muted">{copy.draftEditor.noDraftYet}</p>
                  )}
                </div>
              )}

              {/* 底部三大真实业务动作闭环（非负责人只读态下严格隐藏，确保 0 写操作入口） */}
              {!isReadonlyNonAssignee && !buyerErased ? (
                <fieldset data-primary-actions="true" className="flex flex-wrap items-center gap-2.5 border-t border-line pt-4">
                  <legend className="sr-only">{copy.primaryActions.barLabel}</legend>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={savingDraft || sendingReply || creatingQuote}
                    data-studio-action="edit-draft"
                    onClick={handleOpenDraftEditor}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.primaryActions.editDraft}
                  </Button>
                  {selectedInquiry.draft?.pendingFields.some((f) => f.key === 'ai_check') ? (
                    <div className="w-full">
                      <AiCheckTick
                        locale={locale}
                        checked={tickedFor(selectedInquiry)}
                        onChange={(checked) => {
                          writtenDraftIds.current.delete(selectedInquiry.draft?.id ?? '')
                          setAiCheckedFor(checked ? selectedInquiry.id : null)
                        }}
                      />
                    </div>
                  ) : null}
                  {selectedInquiry.draft?.pendingFields.some((f) => f.key === 'ai_check') && !tickedFor(selectedInquiry) ? (
                    <p data-studio-tick-missing="" className="w-full text-xs text-warn">
                      {copy.substates.tickMissing}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="default"
                    disabled={
                      sendingReply ||
                      savingDraft ||
                      creatingQuote ||
                      sentAlready(selectedInquiry) ||
                      (!tickedFor(selectedInquiry) && (selectedInquiry.draft?.pendingFields.some((f) => f.key === 'ai_check') ?? false))
                    }
                    data-studio-action="approve-send"
                    // nothing to send yet: it reads as off, and a press opens the editor
                    aria-disabled={!draftBody.trim() || undefined}
                    onClick={() => {
                      void executeReplySend()
                    }}
                    className="ui-press-primary min-h-11 aria-disabled:opacity-50"
                  >
                    {sendingReply ? copy.primaryActions.approvingSend : copy.primaryActions.approveSend}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={creatingQuote || sendingReply || savingDraft}
                    data-studio-action="create-quote"
                    onClick={() => {
                      void handleCreateQuote()
                    }}
                    className="min-h-11"
                  >
                    {creatingQuote ? copy.primaryActions.creatingQuote : copy.primaryActions.createQuote}
                  </Button>
                </fieldset>
              ) : null}
            </div>
          )}
        </section>

        {/* 第三栏：分渠道送达恢复（GET .../deliveries）与生命周期/超时升级事件时间线（GET .../events） */}
        <aside
          data-studio-column="telemetry"
          aria-label={copy.telemetry.deliveriesTitle}
          className={cn(
            'min-w-0 space-y-4',
            isForcedMobile && mobileActivePane !== 'detail'
              ? 'hidden'
              : !isForcedDesktop && !isForcedMobile && mobileActivePane !== 'detail'
                ? 'hidden xl:block'
                : 'block',
          )}
        >
          {/* 分渠道通知送达与恢复卡片 */}
          <section className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <h2 className="type-h3 text-ink">{copy.telemetry.deliveriesTitle}</h2>
                <p className="type-caption text-ink-muted">{copy.telemetry.deliveriesSubtitle}</p>
              </div>
              {selectedInquiry ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-studio-action="refresh-telemetry"
                  onClick={() => {
                    void loadInquiryTelemetry(selectedInquiry.id)
                  }}
                  className="min-h-11"
                >
                  {copy.telemetry.refreshAction}
                </Button>
              ) : null}
            </div>

            {!selectedInquiry || activeDeliveries.length === 0 ? (
              <div data-deliveries-empty="true" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{copy.states.deliveriesEmptyTitle}</p>
                <p className="type-caption text-ink-muted">{copy.states.deliveriesEmptyDescription}</p>
              </div>
            ) : (
              <div className="space-y-3">
                <ul className="space-y-2.5">
                  {activeDeliveries.map((dlv) => {
                    const refusal = inquiryMailRefusal(dlv.failureReason)
                    const failureText = inquiryFailureText(dlv.failureReason)
                    return (
                      <li
                        key={dlv.shortRef}
                        data-delivery-row={dlv.shortRef}
                        className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 [overflow-wrap:anywhere]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="type-body-strong text-ink">{copy.telemetry.channels[dlv.channel]}</span>
                          <span
                            className={cn(
                              'inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 type-caption',
                              deliveryStatusBadgeStyle(dlv.status),
                            )}
                          >
                            {refusal && dlv.status !== 'complained' ? copy.refusals[refusal].label : copy.telemetry.deliveryStatuses[dlv.status]}
                          </span>
                        </div>
                        <p className="type-caption text-ink-muted">
                          {dlv.recipientMasked} · {formatTemplate(copy.telemetry.attemptsLabel, { count: dlv.attempts })}
                        </p>
                        {refusal ? <p className="type-caption text-danger">{copy.refusals[refusal].description}</p> : null}
                        {failureText ? <p className="type-caption text-danger">{failureText}</p> : null}
                        {dlv.status === 'failed' && !refusal && !isReadonlyNonAssignee ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={retryingDeliveryId === dlv.id}
                            data-delivery-retry={dlv.shortRef}
                            onClick={() => {
                              void handleRetryDelivery(dlv)
                            }}
                            className="min-h-11"
                          >
                            {copy.telemetry.retryDeliveryAction}
                          </Button>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>

                {!isReadonlyNonAssignee && !emailRefused ? (
                  <InquiryNotificationRecoveryPanel
                    locale={locale}
                    data={{
                      inquiryCode: selectedInquiry.shortRef,
                      state: deriveNotificationRecoveryState(activeDeliveries),
                      buyerName: selectedInquiry.buyerName,
                      buyerEmail: selectedInquiry.piiRedacted ? copy.detail.redactedValue : selectedInquiry.buyerEmail,
                      channelLabel: inquiryChannelText(selectedInquiry.channel, locale),
                      assignedTeam: selectedInquiry.assigneeDisplay ?? undefined,
                      buyerNote: selectedInquiry.message,
                      attachments: selectedInquiry.attachments.map((a) => ({ fileName: a.fileName, sizeLabel: a.sizeLabel })),
                      updatedAtIso: selectedInquiry.receivedAtIso || undefined,
                    }}
                    onRetryEmail={() => {
                      const failedEmail = activeDeliveries.find((d) => d.channel === 'email' && d.status === 'failed')
                      if (failedEmail) void handleRetryDelivery(failedEmail)
                    }}
                    onOpenFollowup={handleOpenDraftEditor}
                    onViewOriginal={() => setActiveOverlayState(null)}
                  />
                ) : null}
              </div>
            )}
          </section>

          {/* 询盘生命周期与「超时提醒已升级」事件时间线 */}
          <section className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="space-y-0.5 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{copy.telemetry.eventsTitle}</h2>
              <p className="type-caption text-ink-muted">{copy.telemetry.eventsSubtitle}</p>
            </div>

            {!selectedInquiry || activeEvents.length === 0 ? (
              <div data-events-empty="true" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{copy.states.eventsEmptyTitle}</p>
                <p className="type-caption text-ink-muted">{copy.states.eventsEmptyDescription}</p>
              </div>
            ) : (
              <ol data-events-timeline="true" className="space-y-2.5">
                {activeEvents.map((evt) => (
                  <li
                    key={evt.shortRef}
                    data-event-row={evt.shortRef}
                    data-event-escalated={evt.isEscalatedOverdue ? 'true' : undefined}
                    className={cn(
                      'space-y-1.5 rounded-[var(--radius-control)] border p-3 [overflow-wrap:anywhere]',
                      evt.isEscalatedOverdue ? 'border-warn/40 bg-warn-soft/60' : 'border-line bg-canvas',
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="type-caption font-semibold text-ink">{(copy.telemetry.eventKinds as Record<string, string>)[evt.kind] ?? evt.kind}</span>
                      {evt.isEscalatedOverdue ? (
                        <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-warn/40 bg-surface px-2 py-0.5 type-caption font-medium text-warn">
                          <Icon name="clock" size={12} />
                          {copy.telemetry.escalatedBadge}
                          {evt.escalationLevel ? ` (${copy.telemetry.escalationLevelPrefix}${evt.escalationLevel})` : ''}
                        </span>
                      ) : null}
                    </div>
                    {evt.summary ? <p className="type-body text-ink">{evt.summary}</p> : null}
                    <div className="flex flex-wrap items-center justify-between gap-2 type-caption text-ink-muted">
                      <span>{evt.actorDisplay}</span>
                      {evt.occurredAtIso ? (
                        <time dateTime={evt.occurredAtIso} className="tabular-nums">
                          {evt.occurredAtIso.slice(0, 19).replace('T', ' ')}
                        </time>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>

      {/* 原生 <dialog> 垃圾归档与安全隔离二次确认模态框 */}
      <InquiryStudioDialog
        dialogKind="confirm-mark-spam"
        open={spamDialogOpen}
        onOpenChange={setSpamDialogOpen}
        title={copy.dialogs.markSpam.title}
        description={formatTemplate(copy.dialogs.markSpam.description, {
          buyer: selectedInquiry?.buyerName ?? '—',
        })}
        closeLabel={copy.dialogs.closeAriaLabel}
        cancelLabel={copy.dialogs.cancelButton}
        confirmLabel={copy.dialogs.markSpam.confirmButton}
        processingLabel={copy.dialogs.processingButton}
        confirmVariant="danger"
        busy={patchingStatus}
        viewportMode={viewportMode}
        onConfirm={() => {
          void handlePatchInquiryStatus('spam')
        }}
      />

      <InquiryStudioDialog
        dialogKind="confirm-quarantine"
        open={quarantineDialogOpen}
        onOpenChange={setQuarantineDialogOpen}
        title={copy.dialogs.quarantine.title}
        description={formatTemplate(copy.dialogs.quarantine.description, {
          buyer: selectedInquiry?.buyerName ?? '—',
        })}
        closeLabel={copy.dialogs.closeAriaLabel}
        cancelLabel={copy.dialogs.cancelButton}
        confirmLabel={copy.dialogs.quarantine.confirmButton}
        processingLabel={copy.dialogs.processingButton}
        confirmVariant="danger"
        busy={patchingStatus}
        viewportMode={viewportMode}
        onConfirm={() => {
          void handlePatchInquiryStatus('quarantine')
        }}
      />
    </div>
  )
}
