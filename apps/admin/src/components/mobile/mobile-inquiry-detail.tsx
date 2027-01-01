'use client'

import type { InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { REPLY_LANGUAGES, replyLanguageFor } from '@/app/inquiries/reply-language'
import { placeTemplate, TemplatePicker } from '@/app/inquiries/studio/template-picker'
import { AiCheckTick } from '@/components/ai/ai-check-tick'
import { regionName } from '@/components/inquiry-insight/region-name'
import { LocalTime } from '@/components/local-time'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { type OpenQuote, SentQuoteStillOpen } from '@/components/sent-quote-still-open'
import type { MeteredTextStatus } from '@/lib/ai-types'
import { CLAIM_ONLY_IF_FREE, claimRefusal } from '@/lib/claim-only-if-free'
import { inquiryChannelLabel } from '@/lib/inquiry-channel-label'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'
import { takeQuoteLink } from '@/lib/quote-link-handoff'
import { refusedSendText } from '@/lib/refused-send-text'
import { rightsChangedWords } from '@/lib/rights-changed'
import { forgetAiAnswer } from '../ai/metered-text-box'
import { inboxReturnHref } from '../inbox-search'
import { AiReplyBox, type AiReplyText } from '../inquiries/ai-reply-box'
import { AssignColleague } from '../inquiries/assign-colleague'
import { InquiryThread } from '../inquiries/inquiry-thread'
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
} from '../inquiries/saved-reply'
import { InquiryInsightPanel } from '../inquiry-insight/inquiry-insight-panel'
import { MobileInquiryMoreSheet } from './mobile-action-sheets'
import en from './mobile-inquiries-messages.en.json'
import zhCN from './mobile-inquiries-messages.zh-CN.json'

type ReplyTone = 'SHORT' | 'DETAILED' | 'FOLLOW_UP'

interface PendingField {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

interface OutboundMessageItem {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly toEmail: string
  readonly subject: string
  readonly createdAtIso: string
  readonly deliveryEnvironment: string
}

interface InquiryDetailPayload {
  readonly inquiry: {
    readonly insight?: InquiryInsight
    readonly id: string
    readonly buyerName: string | null
    readonly buyerCompany: string | null
    readonly buyerCountry: string | null
    readonly buyerEmail: string | null
    readonly buyerPhone: string | null
    readonly shippingAddress?: string | null
    readonly hasShippingAddress?: boolean
    readonly preferredCallTime?: string | null
    readonly channel: string
    readonly status: string
    readonly assigneeId: string | null
    readonly contactId?: string | null
    readonly assigneeName?: string | null
    readonly message: string
    readonly subject?: string | null
    readonly receivedAtIso: string
    readonly piiRedacted: boolean
    readonly buyerErased?: boolean
    readonly sellerNameMissing?: boolean
    readonly sellerNameSeen?: string
  }
  readonly draft: {
    readonly id: string
    readonly status: string
    readonly tone: string | null
    readonly language: string
    readonly subject: string | null
    readonly body: string
    readonly translation: string | null
    readonly translationLocale: string | null
    readonly pendingFields: readonly PendingField[]
    readonly sentVia: string | null
    readonly sentAtIso: string | null
  } | null
  readonly outboundMessages: readonly OutboundMessageItem[]
  readonly thread?: readonly InquiryThreadEntry[]
}

export interface MobileInquiryDetailProps {
  inquiryId: string
  locale: string
  /** false: the member may not assign the inquiry to a colleague */
  mayAssign?: boolean
  /** a sales member claims an unclaimed inquiry before answering it, as in the studio */
  claimFirst?: boolean
  /** the signed-in member, to tell their own claim from a colleague's */
  currentUserId?: string
  /** false: the member may read the inquiry but not reply to it */
  canReply?: boolean
  /** What the AI draft costs or why it cannot run; absent: no AI draft here */
  ai?: MeteredTextStatus | null
  /** Reply text the server wrote from a quote; placed in the box once, after anything already there. */
  prefill?: {
    readonly subject: string
    readonly body: string
    readonly quoteId?: string
    readonly linkTokenSha256?: string | null
    readonly linkLabel?: string
  } | null
}

/** The saved draft with the quote text, and the buyer link before its closing line, added only where missing */
function withQuoteText(draft: string, quoted: { readonly body: string; readonly linkLabel?: string | undefined }, link: string | null): string {
  const line = link ? `${quoted.linkLabel ?? ''}${link}` : ''
  const body = line ? quoted.body.replace(/\n\n([^\n]*)$/, `\n\n${line}\n\n$1`) : quoted.body
  if (draft.includes(link ?? quoted.body)) return draft
  if (draft.includes(quoted.body)) return draft.replace(quoted.body, body)
  // saved earlier with another link: the text is there, only the new link is added
  const facts = quoted.body.split('\n\n')[1]
  if (line && facts && draft.includes(facts)) return `${draft}\n\n${line}`
  return placeTemplate(draft, body, null)
}

const TONE_KEYS: readonly ReplyTone[] = ['SHORT', 'DETAILED', 'FOLLOW_UP']

function normalizeTone(raw: string | null | undefined): ReplyTone {
  if (raw === 'SHORT' || raw === 'FOLLOW_UP') return raw
  return 'DETAILED'
}

/**
 * 手机端 M03 询盘详情、OS04 原生 <dialog> 底部操作弹层与受控双语回复工作台（UI-MB-02）：
 * - 复用真实 GET /api/merchant/inquiries/[id]、POST .../assign、PUT .../reply-draft、POST .../reply-send
 * - 只读角色（piiRedacted）或 403 隐藏发送与认领按钮并完整保留已输入草稿
 * - 待确认商业承诺项（pendingFields）未清零时禁用发送并展示 RM24 拦截提示
 * - 发送失败（409/500/断网）完整保留草稿并通过 role="alert" 诚实提示
 */
export function MobileInquiryDetail({
  inquiryId,
  locale,
  canReply = true,
  mayAssign = true,
  claimFirst = false,
  currentUserId,
  prefill = null,
  ai = null,
}: MobileInquiryDetailProps) {
  const allCopy = locale === 'en' ? en : zhCN
  const copy = allCopy.detail
  const statusMap = allCopy.list.status as Record<string, string>
  const sheetTitleId = useId()
  const sheetDescId = useId()
  const replyErrorId = useId()

  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'signed-out' | 'forbidden' | 'not-found' | 'error'>('loading')
  const [detail, setDetail] = useState<InquiryDetailPayload | null>(null)

  const [tone, setTone] = useState<ReplyTone>('DETAILED')
  const [replyLang, setReplyLang] = useState('en')
  const [draftId, setDraftId] = useState<string | null>(null)
  const [draftStatus, setDraftStatus] = useState<string | null>(null)
  const [draftSubject, setDraftSubject] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [draftTranslation, setDraftTranslation] = useState('')
  const [draftTranslationLocale, setDraftTranslationLocale] = useState<'zh-CN' | 'en' | 'vi'>(locale === 'en' ? 'en' : 'zh-CN')
  const [pendingFields, setPendingFields] = useState<readonly PendingField[]>([])
  // the member's tick on a model-written reply; ai_check is the one pending item only that tick clears
  const [aiChecked, setAiChecked] = useState(false)
  const openItems = pendingFields.filter((f) => f.key !== 'ai_check')
  const needsTick = openItems.length < pendingFields.length
  const sendBlocked = openItems.length > 0 || (needsTick && !aiChecked)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [replyForbidden, setReplyForbidden] = useState(false)
  const [replyError, setReplyError] = useState<string | null>(null)
  const [invalidField, setInvalidField] = useState<'subject' | 'body' | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [spamError, setSpamError] = useState<string | null>(null)
  const [lostReason, setLostReason] = useState('')
  const [openQuotes, setOpenQuotes] = useState<readonly OpenQuote[]>([])
  const [sendReceipt, setSendReceipt] = useState<{ status: string; deliveryEnvironment: string; toEmail: string } | null>(null)
  const [moreSheetOpen, setMoreSheetOpen] = useState(false)
  // read when an AI draft arrives: the member may have typed while the model wrote
  const typedRef = useRef(false)
  /** the subject a reply starts with, so that a send is never refused for an empty one */
  const seedSubject = useRef('')
  /** the box holds the free template exactly as it came: making it again loses nothing */
  const templateOnly = useRef(false)
  const [askTemplate, setAskTemplate] = useState(false)

  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const sheetTriggerRef = useRef<HTMLButtonElement | null>(null)
  const subjectRef = useRef<HTMLInputElement | null>(null)
  const bodyRef = useRef<HTMLTextAreaElement | null>(null)
  // where the cursor was when the body was last left, for a template inserted afterwards
  const caretRef = useRef<number | null>(null)
  /** the box differs from the saved draft */
  const unsaved = useRef(false)
  const seen = useRef<SeenReply>(null)
  /** the newest reply this screen has shown, or sent itself */
  const lastReply = useRef<string | null>(null)
  /** the saved draft was written by this screen, not only read */
  const wroteDraft = useRef(false)
  const prefillRef = useRef(prefill)
  // taken from the tab's storage once, however often the detail is read
  const linkRef = useRef<Promise<string | null> | null>(null)
  /** the quote whose buyer link could not be put into the text */
  const [linkMissingFor, setLinkMissingFor] = useState<string | null>(null)
  const reqSeqRef = useRef(0)

  const loadDetail = useCallback(async () => {
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    setLoadState('loading')
    setReplyError(null)

    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (seq !== reqSeqRef.current) return
      if (res.status === 401) {
        setDetail(null)
        setLoadState('signed-out')
        return
      }
      if (res.status === 403) {
        setDetail(null)
        setLoadState('forbidden')
        return
      }
      if (res.status === 404) {
        setDetail(null)
        setLoadState('not-found')
        return
      }
      if (!res.ok) {
        setDetail(null)
        setLoadState('error')
        return
      }
      const data = (await res.json()) as InquiryDetailPayload
      if (seq !== reqSeqRef.current) return
      if (!data?.inquiry?.id) {
        setDetail(null)
        setLoadState('error')
        return
      }
      const quoted = prefillRef.current
      let link: string | null = null
      if (quoted?.quoteId) {
        linkRef.current ??= takeQuoteLink(quoted.quoteId, quoted.linkTokenSha256 ?? null)
        link = await linkRef.current
        if (seq !== reqSeqRef.current) return
      }
      setDetail(data)
      setReplyForbidden(false)
      seedSubject.current = replySubject(data.inquiry.subject ?? null, replyLanguageFor(data.inquiry.message, data.inquiry.insight?.language))
      const fallbackTransLocale: 'zh-CN' | 'en' = locale === 'en' ? 'en' : 'zh-CN'
      // a sent (or discarded) draft is history, shown in the thread: it never comes back as text to edit
      const open = data.draft && data.draft.status !== 'SENT' && data.draft.status !== 'DISCARDED' ? data.draft : null
      if (open) {
        setDraftId(open.id)
        setDraftStatus(open.status)
        setTone(normalizeTone(open.tone))
        setReplyLang(open.language || 'en')
        setDraftSubject(open.subject || seedSubject.current)
        setDraftBody(open.body ?? '')
        setDraftTranslation(open.translation ?? '')
        setDraftTranslationLocale(
          open.translationLocale === 'en' || open.translationLocale === 'vi' || open.translationLocale === 'zh-CN'
            ? open.translationLocale
            : fallbackTransLocale,
        )
        setPendingFields(Array.isArray(open.pendingFields) ? open.pendingFields : [])
      } else {
        setDraftId(null)
        setDraftStatus(null)
        setReplyLang(replyLanguageFor(data.inquiry.message, data.inquiry.insight?.language))
        setDraftSubject(seedSubject.current)
        setDraftBody('')
        setDraftTranslation('')
        setDraftTranslationLocale(fallbackTransLocale)
        setPendingFields([])
      }
      unsaved.current = false
      seen.current = seenReply(open)
      lastReply.current = newestReplyId(data.outboundMessages)
      wroteDraft.current = false
      if (quoted) {
        prefillRef.current = null
        const saved = open?.body ?? ''
        const next = withQuoteText(saved, quoted, link)
        if (next !== saved) {
          setDraftSubject(open?.subject || quoted.subject)
          setDraftBody(next)
          unsaved.current = true
          templateOnly.current = false
        }
        setLinkMissingFor(/\/quote\?token\b/.test(next) ? null : (quoted.quoteId ?? null))
      }
      setLoadState('loaded')
    } catch {
      if (seq !== reqSeqRef.current) return
      setDetail(null)
      setLoadState('error')
    }
  }, [inquiryId, locale])

  useEffect(() => {
    if (!locale) return
    void loadDetail()
  }, [loadDetail, locale])

  function openSheet() {
    const dialog = dialogRef.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal()
    } else {
      dialog.setAttribute('open', '')
    }
  }

  function closeSheet() {
    const dialog = dialogRef.current
    if (!dialog) return
    if (typeof dialog.close === 'function') {
      if (dialog.open) dialog.close()
    } else {
      dialog.removeAttribute('open')
    }
    sheetTriggerRef.current?.focus()
  }

  async function handleAssignSelf() {
    if (!detail || busyAction) return
    setBusyAction('assign')
    setReplyError(null)
    setStatusMessage(null)

    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}/assign`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(CLAIM_ONLY_IF_FREE),
      })
      if (res.status === 403) {
        setReplyForbidden(true)
        setReplyError(copy.errorReplyForbidden)
        closeSheet()
        return
      }
      if (!res.ok) {
        const refused = await claimRefusal(res, detail.inquiry.id, locale)
        if (refused?.reason === 'assigned_elsewhere') {
          setDetail((prev) => (prev ? { ...prev, inquiry: { ...prev.inquiry, assigneeId: refused.assigneeId, assigneeName: refused.assigneeName } } : prev))
          setStatusMessage(refused.message)
        } else setReplyError(refused?.message ?? copy.errorAssignGeneric)
        closeSheet()
        return
      }
      const data = (await res.json()) as { inquiry?: { assigneeId?: string; assigneeName?: string | null; status?: string } }
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              inquiry: {
                ...prev.inquiry,
                assigneeId: data.inquiry?.assigneeId ?? prev.inquiry.assigneeId,
                assigneeName: data.inquiry?.assigneeName ?? null,
                status: data.inquiry?.status ?? prev.inquiry.status,
              },
            }
          : prev,
      )
      setStatusMessage(copy.assignSelfSuccess)
      closeSheet()
    } catch {
      setReplyError(copy.errorAssignGeneric)
      closeSheet()
    } finally {
      setBusyAction(null)
    }
  }

  async function handleMarkSpam() {
    if (!detail || busyAction) return
    setBusyAction('spam')
    setStatusMessage(null)
    setSpamError(null)
    const en = locale === 'en'
    const failed = en ? 'Could not mark as spam; nothing was saved. Try again.' : '标记垃圾询盘失败，未保存任何修改，请重试。'

    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'SPAM' }),
      })
      if (!res.ok) {
        const reasons: Record<number, string> = {
          401: en ? 'Your session has expired. Sign in again.' : '登录已过期，请重新登录。',
          403: en ? 'Not saved: you do not have permission to change this inquiry.' : '未保存：你没有修改此询盘的权限。',
          404: en ? 'Not saved: this inquiry was not found or is not assigned to you.' : '未保存：询盘不存在，或未分配给你。',
          409: en ? 'Not saved: the inquiry status does not allow this change. Reload and check.' : '未保存：询盘当前状态不允许此操作，请刷新后查看。',
        }
        setSpamError(reasons[res.status] ?? failed)
        return
      }
      const data = (await res.json()) as { inquiry?: { status?: string } }
      if (data.inquiry?.status !== 'SPAM') {
        setStatusMessage(
          en
            ? 'Not saved: the server did not confirm the Spam status (status service not connected).'
            : '未保存：服务器没有确认垃圾询盘状态（状态服务待接入）。',
        )
        return
      }
      setDetail((prev) => (prev ? { ...prev, inquiry: { ...prev.inquiry, status: 'SPAM' } } : prev))
      setStatusMessage(en ? 'Marked as spam and saved.' : '已标为垃圾询盘并保存。')
    } catch {
      setSpamError(failed)
    } finally {
      setBusyAction(null)
    }
  }

  /** Takes it out of spam (or out of the review box) without assigning it; the earlier status comes back. */
  async function handleNotSpam() {
    if (!detail || busyAction) return
    const quarantined = detail.inquiry.status === 'QUARANTINED'
    setBusyAction('not-spam')
    setStatusMessage(null)
    setSpamError(null)
    const failed = locale === 'en' ? 'Not restored. Check your permission or try again.' : '未恢复，请核对当前成员权限或稍后再试。'
    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}/${quarantined ? 'release' : 'spam/undo'}`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(quarantined ? { sourceBox: 'quarantine', targetBox: 'inbox', restore: true } : { restore: true }),
      })
      if (!res.ok) {
        setSpamError(failed)
        return
      }
      await loadDetail()
      setStatusMessage(locale === 'en' ? 'Restored. It is no longer marked as spam.' : '已恢复，不再标记为垃圾询盘。')
    } catch {
      setSpamError(failed)
    } finally {
      setBusyAction(null)
    }
  }

  /** Closes it as lost; the reason, when given, is stored with it as an internal note. */
  async function handleMarkLost() {
    if (!detail || busyAction) return
    setBusyAction('lost')
    setStatusMessage(null)
    setSpamError(null)
    const failed = locale === 'en' ? 'Not saved. Reload and try again.' : '未保存，请刷新后重试。'
    const reason = lostReason.trim()
    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'LOST', ...(reason ? { note: reason } : {}) }),
      })
      if (!res.ok) {
        setSpamError(failed)
        return
      }
      const body = (await res.json().catch(() => null)) as { openQuotes?: readonly OpenQuote[] } | null
      setOpenQuotes(body?.openQuotes ?? [])
      // only the status changes here: a reply being written stays as it is
      setDetail((prev) => (prev ? { ...prev, inquiry: { ...prev.inquiry, status: 'LOST' } } : prev))
      setStatusMessage(locale === 'en' ? 'Marked lost and saved.' : '已标记流失并保存。')
      setLostReason('')
    } catch {
      setSpamError(failed)
    } finally {
      setBusyAction(null)
    }
  }

  /** A lost inquiry goes back to the status it had. */
  async function handleReopen() {
    if (!detail || busyAction) return
    setBusyAction('reopen')
    setStatusMessage(null)
    setSpamError(null)
    const failed = locale === 'en' ? 'Not saved. Reload and try again.' : '未保存，请刷新后重试。'
    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reopen: true }),
      })
      const status = res.ok ? ((await res.json()) as { inquiry: { status: string } }).inquiry.status : null
      if (!status) {
        setSpamError(failed)
        return
      }
      setDetail((prev) => (prev ? { ...prev, inquiry: { ...prev.inquiry, status: status as typeof prev.inquiry.status } } : prev))
      setOpenQuotes([])
      setStatusMessage(locale === 'en' ? 'Reopened and saved.' : '已重新打开并保存。')
    } catch {
      setSpamError(failed)
    } finally {
      setBusyAction(null)
    }
  }

  async function persistDraft(params: {
    subject: string
    body: string
    translation: string
    nextPending: readonly PendingField[]
    actionTag: string
  }): Promise<{ id: string; pendingFields: PendingField[] } | undefined> {
    if (!detail || busyAction) return
    setBusyAction(params.actionTag)
    setReplyError(null)
    setStatusMessage(null)
    setInvalidField(null)

    try {
      const trimmedTranslation = params.translation.trim()
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}/reply-draft`, {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...seenHeader(seen.current) },
        body: JSON.stringify({
          language: replyLang,
          tone,
          subject: params.subject.trim(),
          body: params.body.trim(),
          translation: trimmedTranslation ? trimmedTranslation : null,
          translationLocale: trimmedTranslation ? draftTranslationLocale : null,
          pendingFields: aiChecked ? params.nextPending.filter((f) => f.key !== 'ai_check') : params.nextPending,
          ...(aiChecked ? { aiChecked: true } : {}),
        }),
      })
      if (res.status === 403) {
        setReplyForbidden(true)
        setReplyError(copy.errorReplyForbidden)
        return
      }
      if (!res.ok) {
        const words = replySaveWords(locale)
        setReplyError((await changedMeanwhile(res)) ? words.changed : params.actionTag === 'send' ? words.notSaved : copy.errorReplyGeneric)
        return
      }
      const saved = (await res.json()) as {
        draft?: {
          id: string
          status: string
          subject: string | null
          body: string
          translation: string | null
          translationLocale?: string | null
          pendingFields: PendingField[]
        }
      }
      if (saved.draft) {
        setDraftId(saved.draft.id)
        setDraftStatus(saved.draft.status)
        setDraftSubject(saved.draft.subject ?? params.subject)
        setDraftBody(saved.draft.body ?? params.body)
        setDraftTranslation(saved.draft.translation ?? params.translation)
        if (saved.draft.translationLocale === 'en' || saved.draft.translationLocale === 'vi' || saved.draft.translationLocale === 'zh-CN') {
          setDraftTranslationLocale(saved.draft.translationLocale)
        }
        setPendingFields(Array.isArray(saved.draft.pendingFields) ? saved.draft.pendingFields : params.nextPending)
        setStatusMessage(copy.draftSavedStatus)
        unsaved.current = false
        forgetAiAnswer(`ai-reply:${detail.inquiry.id}`)
        seen.current = seenReply(saved.draft)
        wroteDraft.current = true
        return saved.draft
      }
    } catch {
      setReplyError(params.actionTag === 'send' ? replySaveWords(locale).notSaved : copy.errorReplyGeneric)
    } finally {
      setBusyAction(null)
    }
  }

  async function handleGenerateDraft() {
    if (!detail || busyAction) return
    setAskTemplate(false)
    setBusyAction('generate')
    setReplyError(null)
    setStatusMessage(null)
    setInvalidField(null)

    const targetTranslationLocale: 'zh-CN' | 'en' = locale === 'en' ? 'en' : 'zh-CN'
    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}/reply-draft`, {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'generate',
          language: replyLang,
          tone,
          translationLocale: targetTranslationLocale,
        }),
      })
      if (res.status === 403) {
        setReplyForbidden(true)
        setReplyError(copy.errorReplyForbidden)
        return
      }
      if (!res.ok) {
        setReplyError(copy.errorReplyGeneric)
        return
      }
      const saved = (await res.json()) as {
        draft?: {
          id: string
          status: string
          tone?: string | null
          language?: string
          subject: string | null
          body: string
          translation: string | null
          translationLocale?: string | null
          pendingFields: PendingField[]
        }
      }
      if (saved.draft) {
        setDraftId(saved.draft.id)
        setDraftStatus(saved.draft.status)
        if (saved.draft.tone) setTone(normalizeTone(saved.draft.tone))
        if (saved.draft.language) setReplyLang(saved.draft.language)
        setDraftSubject(saved.draft.subject || seedSubject.current)
        setDraftBody(saved.draft.body ?? '')
        setDraftTranslation(saved.draft.translation ?? '')
        setDraftTranslationLocale(
          saved.draft.translationLocale === 'en' || saved.draft.translationLocale === 'vi' || saved.draft.translationLocale === 'zh-CN'
            ? saved.draft.translationLocale
            : targetTranslationLocale,
        )
        setPendingFields(Array.isArray(saved.draft.pendingFields) ? saved.draft.pendingFields : [])
        setAiChecked(false)
        setStatusMessage(copy.draftSavedStatus)
        unsaved.current = false
        templateOnly.current = true
        seen.current = seenReply(saved.draft)
        wroteDraft.current = true
      }
    } catch {
      setReplyError(copy.errorReplyGeneric)
    } finally {
      setBusyAction(null)
    }
  }

  function applyAiDraft(draft: AiReplyText) {
    unsaved.current = true
    templateOnly.current = false
    setDraftSubject(draft.subject)
    setDraftBody(draft.body)
    setDraftTranslation(draft.translation)
    setDraftTranslationLocale(draft.translationLocale)
    setPendingFields(draft.pendingFields)
    setAiChecked(false)
    setInvalidField(null)
    setAskTemplate(false)
  }

  async function handleSaveDraft() {
    if (!draftSubject.trim()) {
      setInvalidField('subject')
      setReplyError(copy.validationSubjectRequired)
      subjectRef.current?.focus()
      return
    }
    if (!draftBody.trim()) {
      setInvalidField('body')
      setReplyError(copy.validationBodyRequired)
      bodyRef.current?.focus()
      return
    }
    await persistDraft({
      subject: draftSubject,
      body: draftBody,
      translation: draftTranslation,
      nextPending: pendingFields,
      actionTag: 'save',
    })
  }

  async function handleClearPendingFields() {
    if (!draftSubject.trim() || !draftBody.trim()) {
      await handleSaveDraft()
      return
    }
    await persistDraft({
      subject: draftSubject,
      body: draftBody,
      translation: draftTranslation,
      nextPending: pendingFields.filter((f) => f.key === 'ai_check'),
      actionTag: 'clear-pending',
    })
  }

  async function handleSendReply() {
    if (!detail || sendBlocked || busyAction || replyForbidden) return
    if (!draftSubject.trim()) {
      setInvalidField('subject')
      setReplyError(copy.validationSubjectRequired)
      subjectRef.current?.focus()
      return
    }
    if (!draftBody.trim()) {
      setInvalidField('body')
      setReplyError(copy.validationBodyRequired)
      bodyRef.current?.focus()
      return
    }

    // What is on screen is what goes out: a new or changed reply is saved first. One that was only read is saved too,
    // so that a change somebody else made meanwhile is told instead of sent.
    let sendId = draftId
    if (!sendId || unsaved.current || !wroteDraft.current) {
      const saved = await persistDraft({ subject: draftSubject, body: draftBody, translation: draftTranslation, nextPending: pendingFields, actionTag: 'send' })
      if (!saved || saved.pendingFields?.length) return
      sendId = saved.id
    }

    setBusyAction('send')
    setReplyError(null)
    setStatusMessage(null)

    try {
      const idempotencyKey = `mob-reply-${sendId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(detail.inquiry.id)}/reply-send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        // the mark of the reply on screen: the server sends nothing if the saved one is no longer it
        headers: { 'Content-Type': 'application/json', ...seenHeader(seen.current), ...lastReplyHeader(lastReply.current) },
        body: JSON.stringify({ draftId: sendId, idempotencyKey }),
      })
      if (res.status === 403) {
        setReplyForbidden(true)
        setReplyError(copy.errorReplyForbidden)
        return
      }
      const other = await newerReply(res, locale)
      if (other) {
        // they have read it now: the next press is on purpose
        lastReply.current = other.id
        setReplyError(other.text)
        return
      }
      if (res.status === 409) {
        setReplyError((await refusedSendText(res, locale)) ?? copy.errorReplyBlocked)
        return
      }
      if (!res.ok) {
        // 412: there is no buyer email address to send to, so a retry cannot help
        setReplyError(res.status === 412 ? copy.errorReplyNoEmail : copy.errorReplyGeneric)
        return
      }
      const sent = (await res.json()) as {
        outboundMessage?: { id: string; status: string; deliveryEnvironment: string; toEmail: string }
        draft?: { id: string; status: string }
      }
      if (sent.outboundMessage) {
        const out = sent.outboundMessage
        lastReply.current = out.id
        setSendReceipt({ status: out.status, deliveryEnvironment: out.deliveryEnvironment, toEmail: out.toEmail })
        setDraftStatus(sent.draft?.status ?? 'SENT')
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                inquiry: {
                  ...prev.inquiry,
                  // only a mail the provider accepted answers the inquiry
                  status: prev.inquiry.status === 'NEW' && out.status === 'SENT' ? 'IN_PROGRESS' : prev.inquiry.status,
                },
                thread: prev.thread && [
                  ...prev.thread,
                  {
                    id: out.id,
                    kind: 'reply',
                    atIso: new Date().toISOString(),
                    body: draftBody.trim(),
                    subject: draftSubject.trim(),
                    toEmail: out.toEmail,
                    status: out.status,
                    deliveryEnvironment: out.deliveryEnvironment === 'LIVE' ? 'LIVE' : 'SANDBOX_QUEUE',
                  },
                ],
                outboundMessages: [
                  {
                    id: out.id,
                    kind: 'REPLY',
                    status: out.status,
                    toEmail: out.toEmail,
                    subject: draftSubject.trim(),
                    createdAtIso: new Date().toISOString(),
                    deliveryEnvironment: out.deliveryEnvironment,
                  },
                  ...prev.outboundMessages,
                ],
              }
            : prev,
        )
        // gone out: an empty box, and a reload must not put the quote text in again. A failed mail stays for another try.
        if (out.status === 'FAILED') {
          // that draft is spent: the next try saves the text as a new one
          setDraftId(null)
          seen.current = null
          wroteDraft.current = false
        } else {
          setDraftId(null)
          seen.current = null
          setDraftSubject(seedSubject.current)
          setDraftBody('')
          setDraftTranslation('')
          setLinkMissingFor(null)
          unsaved.current = false
          const address = new URL(window.location.href)
          if (address.searchParams.has('quote')) {
            address.searchParams.delete('quote')
            window.history.replaceState(window.history.state, '', address)
          }
        }
      }
    } catch {
      setReplyError(copy.errorReplyGeneric)
    } finally {
      setBusyAction(null)
    }
  }

  const isReadOnly = detail?.inquiry.piiRedacted === true
  const isErased = detail?.inquiry.buyerErased === true
  const assignee = detail?.inquiry.assigneeId
  const unclaimed = claimFirst && (!assignee || (currentUserId !== undefined && assignee !== currentUserId))
  /** nobody has it: the member takes it right where they are told to */
  const claimable = Boolean(detail && canReply && !isReadOnly && !replyForbidden && claimFirst && !assignee)
  const canMutate = Boolean(detail && canReply && !isReadOnly && !replyForbidden && !unclaimed)
  typedRef.current = Boolean((draftSubject !== seedSubject.current && draftSubject.trim()) || draftBody.trim() || draftTranslation.trim())
  const buyerTitle = detail?.inquiry.buyerName ?? copy.buyerFallback
  const statusLabel = detail ? (statusMap[detail.inquiry.status] ?? detail.inquiry.status) : ''

  return (
    <div data-mobile-inquiry-detail="" className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={inboxReturnHref()}
          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          ‹ {copy.backToList}
        </Link>

        {detail ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              ref={sheetTriggerRef}
              type="button"
              data-action="open-actions-sheet"
              onClick={openSheet}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.moreActions}
            </button>
            <button
              type="button"
              data-action="open-inquiry-more-sheet"
              onClick={() => setMoreSheetOpen(true)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              {locale === 'en' ? 'Quick menu' : '快捷菜单'}
            </button>
          </div>
        ) : null}
      </div>

      {loadState === 'loading' ? (
        <section data-detail-state="loading" aria-busy="true" className="space-y-3">
          <h1 className="text-xl font-bold text-ink">{copy.pageTitle}</h1>
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{copy.loadingLabel}</span>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
            <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse" />
            <div className="mt-2 h-3 w-5/6 rounded bg-surface-muted motion-safe:animate-pulse" />
          </div>
        </section>
      ) : null}

      {loadState === 'signed-out' || loadState === 'forbidden' || loadState === 'not-found' || loadState === 'error' ? (
        <section
          data-detail-state={loadState}
          className="space-y-4 rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h1 className="text-xl font-bold text-ink">{copy.pageTitle}</h1>
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {loadState === 'signed-out'
              ? copy.signedOutMessage
              : loadState === 'forbidden'
                ? copy.forbiddenMessage
                : loadState === 'not-found'
                  ? copy.notFoundMessage
                  : copy.errorMessage}
          </p>
          {loadState === 'signed-out' ? (
            <a href="/login" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
              {copy.signInAction}
            </a>
          ) : null}
          {loadState === 'error' ? (
            <button
              type="button"
              data-action="detail-retry"
              onClick={() => void loadDetail()}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.reloadAction}
            </button>
          ) : null}
        </section>
      ) : null}

      {loadState === 'loaded' && detail ? (
        <div data-detail-state="loaded" className="space-y-4">
          <header className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h1 className="min-w-0 flex-1 break-words text-xl font-bold text-ink">{buyerTitle}</h1>
              <span className="inline-flex shrink-0 rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand">{statusLabel}</span>
            </div>
            <p className="text-xs text-ink-muted">
              <LocalTime iso={detail.inquiry.receivedAtIso} />
              {' · '}
              {inquiryChannelLabel(detail.inquiry.channel, locale)}
            </p>
          </header>

          {spamError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
              {spamError}
            </p>
          ) : null}

          {canMutate && (detail.inquiry.status === 'SPAM' || detail.inquiry.status === 'QUARANTINED') ? (
            <button
              type="button"
              className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink"
              data-action="not-spam"
              disabled={Boolean(busyAction)}
              onClick={() => void handleNotSpam()}
            >
              {locale === 'en' ? 'Not spam' : '不是垃圾询盘'}
            </button>
          ) : null}

          {canMutate && ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING'].includes(detail.inquiry.status) ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 space-y-1 text-xs text-ink-muted">
                <span>{locale === 'en' ? 'Why it was lost (optional, kept as an internal note)' : '流失原因（选填，存为内部备注）'}</span>
                <input
                  type="text"
                  maxLength={500}
                  data-inquiry-lost-reason=""
                  value={lostReason}
                  onChange={(e) => setLostReason(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink"
                />
              </label>
              <button
                type="button"
                className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink"
                data-action="mark-lost"
                disabled={Boolean(busyAction)}
                onClick={() => void handleMarkLost()}
              >
                {locale === 'en' ? 'Mark lost' : '标记流失'}
              </button>
            </div>
          ) : null}

          {canMutate && detail.inquiry.status === 'LOST' ? (
            <button
              type="button"
              className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink"
              data-action="reopen"
              disabled={Boolean(busyAction)}
              onClick={() => void handleReopen()}
            >
              {locale === 'en' ? 'Reopen' : '重新打开'}
            </button>
          ) : null}

          {replyForbidden ? (
            <p role="alert" data-rights-changed="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3 text-sm text-ink">
              {rightsChangedWords(locale)}
            </p>
          ) : null}

          {statusMessage ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft px-3.5 py-3 text-sm text-ink">
              {statusMessage}
            </p>
          ) : null}
          <SentQuoteStillOpen quotes={openQuotes} locale={locale} />

          {detail.inquiry.status === 'NEW' && !detail.inquiry.assigneeId ? (
            <section className="rounded-[var(--radius-card)] border border-warn/30 bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="text-sm text-warn">{canMutate ? copy.escalationNotice : copy.unassignedNotice}</p>
              {canMutate ? (
                <button
                  type="button"
                  data-action="claim-inline"
                  disabled={busyAction !== null}
                  onClick={() => void handleAssignSelf()}
                  className="ui-interactive mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
                >
                  {copy.assignSelfAction}
                </button>
              ) : null}
            </section>
          ) : null}

          {canReply && !isReadOnly && unclaimed ? (
            <section data-claim-first="" className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
              <p className="text-sm text-ink">{assignee ? copy.otherAssigneeNotice : copy.claimFirstNotice}</p>
              {claimable ? (
                <button
                  type="button"
                  data-action="claim-inline"
                  disabled={busyAction !== null}
                  onClick={() => void handleAssignSelf()}
                  className="ui-interactive mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
                >
                  {copy.assignSelfAction}
                </button>
              ) : null}
            </section>
          ) : null}

          {!canReply && !isReadOnly ? (
            <section data-readonly-notice="true" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
              <p className="text-sm text-ink-muted">{copy.noReplyNotice}</p>
            </section>
          ) : null}
          {isReadOnly ? (
            <section data-readonly-notice="true" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
              <p className="text-sm text-ink-muted">{copy.readonlyNotice}</p>
            </section>
          ) : null}

          {isErased ? (
            <section data-buyer-erased="" role="status" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
              <p className="text-sm text-ink">{copy.erasedNotice}</p>
            </section>
          ) : null}

          {/* 买家资料卡 */}
          {detail.inquiry.insight ? <InquiryInsightPanel insight={detail.inquiry.insight} locale={locale} /> : null}

          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{copy.buyerInfoTitle}</h2>
            <dl className="divide-y divide-line text-sm">
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className="text-ink-muted">{copy.fields.company}</dt>
                <dd className="min-w-0 break-words font-medium text-ink">{detail.inquiry.buyerCompany ?? '—'}</dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className="text-ink-muted">{copy.fields.country}</dt>
                <dd className="min-w-0 break-words font-medium text-ink">
                  {detail.inquiry.buyerCountry ? regionName(locale ?? 'zh-CN', detail.inquiry.buyerCountry) : '—'}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className="text-ink-muted">{copy.fields.email}</dt>
                <dd className="min-w-0 break-all font-medium text-ink">
                  {detail.inquiry.piiRedacted ? copy.redactedValue : (detail.inquiry.buyerEmail ?? '—')}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className="text-ink-muted">{copy.fields.phone}</dt>
                <dd className="min-w-0 break-all font-medium text-ink">
                  {detail.inquiry.piiRedacted ? copy.redactedValue : (detail.inquiry.buyerPhone ?? '—')}
                </dd>
              </div>
              {detail.inquiry.shippingAddress || detail.inquiry.hasShippingAddress ? (
                <div className="flex flex-wrap justify-between gap-2 py-2" data-inquiry-shipping-address="">
                  <dt className="text-ink-muted">{copy.fields.shippingAddress}</dt>
                  <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-medium text-ink">
                    {detail.inquiry.piiRedacted ? copy.redactedValue : (detail.inquiry.shippingAddress ?? '—')}
                  </dd>
                </div>
              ) : null}
              {detail.inquiry.preferredCallTime ? (
                <div className="flex flex-wrap justify-between gap-2 py-2" data-inquiry-call-time="">
                  <dt className="text-ink-muted">{copy.fields.preferredCallTime}</dt>
                  <dd className="min-w-0 break-words font-medium text-ink">{detail.inquiry.preferredCallTime}</dd>
                </div>
              ) : null}
              <div className="flex flex-wrap justify-between gap-2 py-2">
                <dt className="text-ink-muted">{copy.fields.assignee}</dt>
                <dd className="min-w-0 break-words font-medium text-ink">
                  {detail.inquiry.assigneeId ? (detail.inquiry.assigneeName ?? copy.assignedValue) : copy.unassignedValue}
                </dd>
              </div>
            </dl>
          </section>

          {/* 会话时间线 + RM16 发信队列明细（只读） */}
          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{copy.timelineTitle}</h2>
            <InquiryThread
              locale={locale}
              entries={detail.thread ?? [{ id: detail.inquiry.id, kind: 'buyer', atIso: detail.inquiry.receivedAtIso, body: detail.inquiry.message }]}
            />
          </section>

          {/* 双语回复草稿与批准发送区 */}
          {canReply && !isReadOnly && !isErased ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">{copy.replySectionTitle}</h2>
                {draftStatus ? (
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs text-ink-muted">
                    {(copy.draftStatuses as Record<string, string>)[draftStatus] ?? draftStatus}
                  </span>
                ) : null}
              </div>

              {replyError ? (
                <p
                  id={replyErrorId}
                  data-reply-error="true"
                  role="alert"
                  className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger"
                >
                  {replyError}
                </p>
              ) : null}

              {sendReceipt ? (
                <p
                  data-send-receipt="true"
                  role="status"
                  className="rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft px-3.5 py-3 text-sm text-ink"
                >
                  {sendReceipt.deliveryEnvironment === 'LIVE'
                    ? `${sendReceipt.status === 'FAILED' ? copy.sendFailedReceipt : copy.sentReceipt} (${sendReceipt.toEmail})`
                    : `${copy.sendReceiptPrefix} (${sendReceipt.status} · ${sendReceipt.toEmail}) ${copy.sendReceiptSuffix}`}
                </p>
              ) : null}

              {linkMissingFor ? (
                <p data-reply-link-missing="" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {locale === 'en' ? 'The buyer link is not in this text: copy it from the quote page.' : '文字里还没有买家链接，请从报价页复制。'}{' '}
                  <Link href={`/quotes/editor/${linkMissingFor}`} className="inline-flex min-h-11 items-center text-brand underline">
                    {locale === 'en' ? 'Open the quote' : '打开报价单'}
                  </Link>
                </p>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="m-reply-tone" className="block text-sm font-medium text-ink">
                    {copy.toneLabel}
                  </label>
                  <select
                    id="m-reply-tone"
                    name="tone"
                    value={tone}
                    onChange={(e) => {
                      unsaved.current = true
                      setTone(normalizeTone(e.target.value))
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    {TONE_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {copy.tones[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="m-reply-lang" className="block text-sm font-medium text-ink">
                    {copy.languageLabel}
                  </label>
                  <select
                    id="m-reply-lang"
                    name="language"
                    value={replyLang}
                    onChange={(e) => {
                      unsaved.current = true
                      setReplyLang(e.target.value)
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    {REPLY_LANGUAGES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {locale !== 'en' && 'zhLabel' in opt ? opt.zhLabel : opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="m-reply-subject" className="block text-sm font-medium text-ink">
                  {copy.subjectLabel}
                </label>
                <input
                  ref={subjectRef}
                  id="m-reply-subject"
                  name="subject"
                  type="text"
                  value={draftSubject}
                  aria-invalid={invalidField === 'subject' ? 'true' : undefined}
                  aria-describedby={invalidField === 'subject' && replyError ? replyErrorId : undefined}
                  onChange={(e) => {
                    unsaved.current = true
                    templateOnly.current = false
                    setDraftSubject(e.target.value)
                    if (invalidField === 'subject') setInvalidField(null)
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink aria-[invalid=true]:border-danger"
                />
              </div>

              <TemplatePicker
                locale={locale === 'en' ? 'en' : 'zh-CN'}
                buyerName={detail.inquiry.buyerName}
                buyerCompany={detail.inquiry.buyerCompany}
                onInsert={(subject, body) => {
                  unsaved.current = true
                  templateOnly.current = false
                  if (subject) setDraftSubject((typed) => (typed.trim() && typed !== seedSubject.current ? typed : subject))
                  setDraftBody((typed) => placeTemplate(typed, body, caretRef.current))
                  setInvalidField(null)
                }}
              />

              {detail.inquiry.sellerNameMissing ? <SellerNameNotice locale={locale} name={detail.inquiry.sellerNameSeen} /> : null}

              {/* the server read no AI status before the claim: the box reads it itself, and what was typed stays */}
              {(ai || claimFirst) && canMutate && detail ? (
                <AiReplyBox
                  key={detail.inquiry.id}
                  locale={locale}
                  inquiryId={detail.inquiry.id}
                  {...(ai ? { status: ai } : {})}
                  readAtOnce={claimFirst && !ai}
                  language={replyLang}
                  tone={tone}
                  disabled={busyAction !== null}
                  hasText={() => typedRef.current}
                  onApply={applyAiDraft}
                />
              ) : null}

              <div className="space-y-1.5">
                <label htmlFor="m-reply-body" className="block text-sm font-medium text-ink">
                  {copy.bodyLabel}
                </label>
                <textarea
                  ref={bodyRef}
                  onBlur={(e) => {
                    caretRef.current = e.target.selectionStart
                  }}
                  id="m-reply-body"
                  name="body"
                  rows={5}
                  value={draftBody}
                  aria-invalid={invalidField === 'body' ? 'true' : undefined}
                  aria-describedby={invalidField === 'body' && replyError ? replyErrorId : undefined}
                  onChange={(e) => {
                    unsaved.current = true
                    templateOnly.current = false
                    setDraftBody(e.target.value)
                    if (invalidField === 'body') setInvalidField(null)
                  }}
                  className="w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-base text-ink aria-[invalid=true]:border-danger"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="m-reply-translation" className="block text-sm font-medium text-ink">
                  {copy.translationLabel}
                </label>
                <textarea
                  id="m-reply-translation"
                  name="translation"
                  rows={3}
                  value={draftTranslation}
                  onChange={(e) => {
                    unsaved.current = true
                    templateOnly.current = false
                    setDraftTranslation(e.target.value)
                  }}
                  className="w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-base text-ink"
                />
              </div>

              {openItems.length > 0 ? (
                <div className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-canvas p-3.5">
                  <p className="text-sm font-semibold text-warn">{copy.pendingTitle}</p>
                  <p className="text-xs text-ink-muted">{copy.pendingHint}</p>
                  <ul className="list-disc space-y-1 ps-5 text-xs text-ink">
                    {openItems.map((pf) => (
                      <li key={pf.key}>
                        {pf.label}
                        {locale === 'en' ? ` (${pf.kind})` : ''}
                      </li>
                    ))}
                  </ul>
                  {canMutate ? (
                    <button
                      type="button"
                      data-action="clear-pending-fields"
                      disabled={busyAction !== null}
                      onClick={() => void handleClearPendingFields()}
                      className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
                    >
                      {copy.clearPendingAction}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {canMutate && (needsTick || aiChecked) ? (
                <AiCheckTick
                  locale={locale}
                  checked={aiChecked}
                  onChange={(checked) => {
                    unsaved.current = true
                    setAiChecked(checked)
                  }}
                />
              ) : null}

              {canMutate && askTemplate ? (
                <div
                  data-template-ask=""
                  role="status"
                  className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-ink"
                >
                  <p className="font-medium">{copy.templateReplaceTitle}</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-action="template-replace"
                      onClick={() => void handleGenerateDraft()}
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand"
                    >
                      {copy.templateReplaceAction}
                    </button>
                    <button
                      type="button"
                      data-action="template-keep"
                      onClick={() => setAskTemplate(false)}
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink"
                    >
                      {copy.aiKeepMine}
                    </button>
                  </div>
                </div>
              ) : null}

              {canMutate ? (
                <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
                  <p className="w-full text-xs text-ink-muted">{copy.templateHint}</p>
                  <button
                    type="button"
                    data-action="generate-draft"
                    disabled={busyAction !== null}
                    onClick={() => (typedRef.current && !templateOnly.current ? setAskTemplate(true) : void handleGenerateDraft())}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
                  >
                    {copy.generateDraftAction}
                  </button>
                  <button
                    type="button"
                    data-action="save-draft"
                    disabled={busyAction !== null}
                    onClick={() => void handleSaveDraft()}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
                  >
                    {copy.saveDraftAction}
                  </button>
                  <button
                    type="button"
                    data-action="send-reply"
                    disabled={busyAction !== null || sendBlocked}
                    aria-describedby={sendBlocked ? 'm-reply-send-blocked' : undefined}
                    onClick={() => void handleSendReply()}
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
                  >
                    {busyAction === 'send' ? copy.sendingLabel : copy.sendReplyAction}
                  </button>
                  {sendBlocked ? (
                    <p id="m-reply-send-blocked" className="w-full text-xs text-warn">
                      {openItems.length > 0 ? copy.sendBlockedPending : copy.sendBlockedTick}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 原生 <dialog> 底部操作弹层（OS04 分给自己 + 刷新 + 提醒设置；不加冗余 role="dialog" / aria-modal） */}
          <dialog
            ref={dialogRef}
            data-mobile-actions-sheet=""
            aria-labelledby={sheetTitleId}
            aria-describedby={sheetDescId}
            className="m-auto w-[min(100%,28rem)] rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:bg-scrim backdrop:overflow-hidden backdrop:overscroll-contain max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none max-sm:rounded-t-2xl"
          >
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 id={sheetTitleId} className="text-base font-semibold text-ink">
                  {copy.sheetTitle}
                </h2>
                <p id={sheetDescId} className="text-xs text-ink-muted">
                  {canMutate ? copy.sheetDescription : copy.sheetDescriptionReadOnly}
                </p>
              </div>

              <div className="space-y-2.5">
                {assignee ? (
                  <p data-claim-holder="" className="text-sm text-ink-muted [overflow-wrap:anywhere]">
                    {assignee === currentUserId
                      ? locale === 'en'
                        ? 'Assigned to you'
                        : '负责人：您'
                      : `${locale === 'en' ? 'Assigned to ' : '负责人：'}${detail.inquiry.assigneeName ?? (locale === 'en' ? 'a colleague' : '同事')}`}
                  </p>
                ) : canMutate || claimable ? (
                  <button
                    type="button"
                    data-action="assign-self"
                    disabled={busyAction !== null}
                    onClick={() => void handleAssignSelf()}
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
                  >
                    {copy.assignSelfAction}
                  </button>
                ) : null}

                {canMutate ? (
                  <AssignColleague
                    key={inquiryId}
                    inquiryId={inquiryId}
                    locale={locale}
                    mayAssign={mayAssign}
                    customer={detail.inquiry.contactId ? { company: detail.inquiry.buyerCompany } : null}
                    onAssigned={(assigned, message) => {
                      setDetail((prev) => (prev ? { ...prev, inquiry: { ...prev.inquiry, assigneeName: null, ...assigned } } : prev))
                      setStatusMessage(message)
                      closeSheet()
                    }}
                  />
                ) : null}

                <button
                  type="button"
                  data-action="sheet-refresh-detail"
                  onClick={() => {
                    closeSheet()
                    void loadDetail()
                  }}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.refreshDetailAction}
                </button>

                <Link
                  href="/inquiries/escalation"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.escalationSettingsLink}
                </Link>

                <button
                  type="button"
                  data-action="close-actions-sheet"
                  onClick={closeSheet}
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-4 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  {copy.closeSheetAction}
                </button>
              </div>
            </div>
          </dialog>
          <MobileInquiryMoreSheet
            canReply={canReply}
            claimOffered={!assignee}
            open={moreSheetOpen}
            onOpenChange={setMoreSheetOpen}
            locale={locale}
            onAssign={() => {
              setMoreSheetOpen(false)
              void handleAssignSelf()
            }}
            onCopyLink={() => {
              setMoreSheetOpen(false)
              const url =
                typeof window !== 'undefined'
                  ? `${window.location.origin}/inquiries/${encodeURIComponent(detail.inquiry.id)}`
                  : `/inquiries/${detail.inquiry.id}`
              if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                void navigator.clipboard
                  .writeText(url)
                  .then(() => {
                    setStatusMessage(locale === 'en' ? 'Inquiry link copied.' : '询盘链接已复制。')
                  })
                  .catch(() => {
                    setReplyError(locale === 'en' ? 'Unable to copy link.' : '复制链接失败。')
                  })
              } else {
                setReplyError(locale === 'en' ? 'Clipboard unavailable.' : '当前浏览器不支持剪贴板。')
              }
            }}
            onExport={() => {
              setMoreSheetOpen(false)
              // the server export (permission, two-step code, audit) covers all inquiries; there is no single-record file
              window.location.assign('/dialogs/export-spam-product')
            }}
            onMarkSpam={() => {
              setMoreSheetOpen(false)
              void handleMarkSpam()
            }}
          />
        </div>
      ) : null}
    </div>
  )
}
