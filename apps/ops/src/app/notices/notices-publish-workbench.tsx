'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, useId, useRef, useState, useTransition } from 'react'
import type { OpsAnnouncementItem, OpsAnnouncementsSnapshot } from '@/server/ops-notices'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const INDUSTRY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const COUNTRY_RE = /^[A-Z]{2}$/

const COPY = {
  en: {
    subtitle: 'Compose, preview, publish, and withdraw bilingual merchant announcements backed by PostgreSQL and immutable staff audit trails.',
    backToOverview: 'Back to Overview',
    loadError: 'Platform announcements could not be read from PostgreSQL.',
    readonlyBanner: 'Read-only session: published platform announcements are visible below, and publishing controls are disabled.',
    composeTitle: 'Compose Bilingual Announcement',
    audienceLegend: 'Target Audience',
    audienceAll: 'All merchants',
    audienceSegment: 'Segment by industry or country',
    industriesLabel: 'Industry pack codes (comma-separated)',
    industriesHint: 'Lowercase pack codes such as lighting (1-64 chars). Provide at least one industry or country for segment notices.',
    countriesLabel: 'Merchant ISO-2 country codes (comma-separated)',
    countriesHint: 'Two-letter uppercase country codes such as MY, SG.',
    segmentError: 'Enter valid industry pack codes or two-letter ISO country codes (at least one required for segment targeting).',
    titleZhLabel: 'Simplified Chinese title',
    titleZhHint: '1-200 characters. Raw 36-character UUIDs are blocked.',
    bodyZhLabel: 'Simplified Chinese body',
    bodyZhHint: '1-5000 characters. Raw 36-character UUIDs are blocked.',
    titleEnLabel: 'English title',
    titleEnHint: '1-200 characters in English (no Chinese characters or raw 36-character UUIDs).',
    bodyEnLabel: 'English body',
    bodyEnHint: '1-5000 characters in English (no Chinese characters or raw 36-character UUIDs).',
    reasonLabel: 'Staff audit reason',
    reasonHint: '4-2000 characters recorded in staff_action audit history.',
    fieldErrorText: 'Check length bounds and remove any raw 36-character UUIDs (or Chinese characters in English fields).',
    previewHeading: 'Merchant Banner Preview',
    previewLangEn: 'Preview English',
    previewLangZh: 'Preview Chinese',
    previewEmptyTitle: 'Announcement title preview',
    previewEmptyBody: 'Merchant-visible announcement body preview.',
    publishButton: 'Publish Announcement',
    publishing: 'Publishing...',
    publishedStatus: 'Announcement published to PostgreSQL.',
    withdrawnStatus: 'Announcement withdrawn in PostgreSQL.',
    publishFailed: 'Announcement operation failed. Check fields and permissions.',
    historyTitle: 'Published & Withdrawn Announcements',
    emptyHistoryTitle: 'No announcements published yet',
    emptyHistoryBody: 'Published platform announcements appear here with Malaysia time (UTC+8) timestamps.',
    statusPublished: 'Published',
    statusWithdrawn: 'Withdrawn',
    scopeAllBadge: 'All merchants',
    scopeSegmentBadge: 'Segment',
    scopeTenantsBadge: 'Targeted merchants',
    publishedAtLabel: 'Published',
    withdrawnAtLabel: 'Withdrawn',
    withdrawReasonDefault: 'Withdraw superseded merchant announcement',
    withdrawButton: 'Withdraw Announcement',
  },
  zh: {
    subtitle: '撰写、双语实时预览、发布或撤回面向商户的站内公告，全程落库 PostgreSQL 并记录员工操作审计台账。',
    backToOverview: '返回运营总览',
    loadError: '无法从数据库读取站内公告记录。',
    readonlyBanner: '当前为只读会话：仅展示已发布与已撤回公告，发布与撤回控件已停用。',
    composeTitle: '撰写并发布中英双语公告',
    audienceLegend: '圈定受众范围',
    audienceAll: '全部商户',
    audienceSegment: '按行业包或商户所在国圈定',
    industriesLabel: '目标行业包代码（逗号分隔）',
    industriesHint: '填写小写行业包代码（如 lighting）；按圈定范围发布时，行业或国家至少填写一项。',
    countriesLabel: '目标国家两位代码（逗号分隔）',
    countriesHint: '填写两位大写国家代码（如 MY, SG）。',
    segmentError: '请填写合法的行业包代码或两位大写国家代码（按范围圈定时至少填写一项）。',
    titleZhLabel: '简体中文标题',
    titleZhHint: '1–200 字，严禁包含 36 位原始内部 UUID。',
    bodyZhLabel: '简体中文正文',
    bodyZhHint: '1–5000 字，严禁包含 36 位原始内部 UUID。',
    titleEnLabel: '英文标题（English Title）',
    titleEnHint: '1–200 字符英文文案，不得混入中文字符或 36 位原始内部 UUID。',
    bodyEnLabel: '英文正文（English Body）',
    bodyEnHint: '1–5000 字符英文文案，不得混入中文字符或 36 位原始内部 UUID。',
    reasonLabel: '发布审计原因',
    reasonHint: '4–2000 字，写入员工操作审计台账。',
    fieldErrorText: '请核对字数范围，并移除任何 36 位原始 UUID（英文栏位不得包含中文字符）。',
    previewHeading: '商户端双语实时预览',
    previewLangEn: '预览英文版',
    previewLangZh: '预览中文版',
    previewEmptyTitle: '公告标题实时预览',
    previewEmptyBody: '商户通知中心展示的公告正文实时预览。',
    publishButton: '立即发布公告',
    publishing: '正在发布…',
    publishedStatus: '站内公告已发布并落库审计。',
    withdrawnStatus: '站内公告已撤回并记录审计。',
    publishFailed: '公告操作未成功，请检查输入格式与会话权限。',
    historyTitle: '已发布与已撤回公告台账',
    emptyHistoryTitle: '当前尚无已发布的站内公告',
    emptyHistoryBody: '发布后的平台公告会按马来西亚时间（UTC+8）展示在此列表中。',
    statusPublished: '已发布',
    statusWithdrawn: '已撤回',
    scopeAllBadge: '全部商户',
    scopeSegmentBadge: '行业/国家圈定',
    scopeTenantsBadge: '指定商户',
    publishedAtLabel: '发布时间',
    withdrawnAtLabel: '撤回时间',
    withdrawReasonDefault: '公告维护窗口结束或内容已更新，执行撤回',
    withdrawButton: '撤回公告',
  },
} as const

type FieldKey = 'segment' | 'titleZh' | 'bodyZh' | 'titleEn' | 'bodyEn' | 'reason'

function makeIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '').slice(0, 16) : `${Date.now()}0000`
  return `${prefix}-${rand}`
}

function scrubPreview(value: string): string {
  return value.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[REDACTED-ID]')
}

export function NoticesPublishWorkbench({ locale, snapshot }: { readonly locale: string; readonly snapshot: OpsAnnouncementsSnapshot | null }) {
  const en = locale === 'en'
  const c = en ? COPY.en : COPY.zh
  const router = useRouter()
  const [, startTransition] = useTransition()

  const composeHeadingId = useId()
  const industriesId = useId()
  const industriesHintId = useId()
  const countriesId = useId()
  const countriesHintId = useId()
  const segmentErrId = useId()
  const titleZhId = useId()
  const titleZhHintId = useId()
  const titleZhErrId = useId()
  const bodyZhId = useId()
  const bodyZhHintId = useId()
  const bodyZhErrId = useId()
  const titleEnId = useId()
  const titleEnHintId = useId()
  const titleEnErrId = useId()
  const bodyEnId = useId()
  const bodyEnHintId = useId()
  const bodyEnErrId = useId()
  const reasonId = useId()
  const reasonHintId = useId()
  const reasonErrId = useId()

  const industriesRef = useRef<HTMLInputElement>(null)
  const titleZhRef = useRef<HTMLInputElement>(null)
  const bodyZhRef = useRef<HTMLTextAreaElement>(null)
  const titleEnRef = useRef<HTMLInputElement>(null)
  const bodyEnRef = useRef<HTMLTextAreaElement>(null)
  const reasonRef = useRef<HTMLInputElement>(null)
  const publishKeyRef = useRef('')

  const [audience, setAudience] = useState<'ALL' | 'SEGMENT'>('ALL')
  const [industriesInput, setIndustriesInput] = useState(() => snapshot?.publishedIndustries[0] ?? '')
  const [countriesInput, setCountriesInput] = useState('')
  const [titleZh, setTitleZh] = useState('')
  const [bodyZh, setBodyZh] = useState('')
  const [titleEn, setTitleEn] = useState('')
  const [bodyEn, setBodyEn] = useState('')
  const [reason, setReason] = useState('')
  const [previewLang, setPreviewLang] = useState<'en' | 'zh-CN'>(en ? 'en' : 'zh-CN')
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<FieldKey>>(() => new Set())
  const [submitError, setSubmitError] = useState('')
  const [liveStatus, setLiveStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [localItems, setLocalItems] = useState<readonly OpsAnnouncementItem[] | null>(null)

  const items = localItems ?? snapshot?.announcements ?? []

  const parseSegmentCodes = () => {
    const industries = industriesInput
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    const countries = countriesInput
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
    const valid =
      audience === 'ALL' ||
      ((industries.length > 0 || countries.length > 0) &&
        industries.every((code) => INDUSTRY_RE.test(code)) &&
        countries.every((code) => COUNTRY_RE.test(code)))
    return { industries, countries, valid }
  }

  const checkField = (key: FieldKey): boolean => {
    switch (key) {
      case 'segment':
        return parseSegmentCodes().valid
      case 'titleZh': {
        const t = titleZh.trim()
        return t.length >= 1 && t.length <= 200 && !RAW_UUID_RE.test(t)
      }
      case 'bodyZh': {
        const t = bodyZh.trim()
        return t.length >= 1 && t.length <= 5000 && !RAW_UUID_RE.test(t)
      }
      case 'titleEn': {
        const t = titleEn.trim()
        return t.length >= 1 && t.length <= 200 && !RAW_UUID_RE.test(t) && !CJK_RE.test(t)
      }
      case 'bodyEn': {
        const t = bodyEn.trim()
        return t.length >= 1 && t.length <= 5000 && !RAW_UUID_RE.test(t) && !CJK_RE.test(t)
      }
      case 'reason': {
        const t = reason.trim()
        return t.length >= 4 && t.length <= 2000 && !RAW_UUID_RE.test(t)
      }
    }
  }

  const clearIfValid = (key: FieldKey, validNow: boolean) => {
    if (validNow && invalidFields.has(key)) {
      const next = new Set(invalidFields)
      next.delete(key)
      setInvalidFields(next)
    }
  }

  const markOnBlur = (key: FieldKey, hasValue: boolean) => {
    if (!hasValue && !invalidFields.has(key)) return
    const next = new Set(invalidFields)
    if (checkField(key)) next.delete(key)
    else next.add(key)
    setInvalidFields(next)
  }

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitError('')

    const order: readonly FieldKey[] =
      audience === 'SEGMENT' ? ['segment', 'titleZh', 'bodyZh', 'titleEn', 'bodyEn', 'reason'] : ['titleZh', 'bodyZh', 'titleEn', 'bodyEn', 'reason']
    const failed = order.filter((k) => !checkField(k))
    if (failed.length > 0) {
      setInvalidFields(new Set(failed))
      const first = failed[0]
      if (first === 'segment') industriesRef.current?.focus()
      else if (first === 'titleZh') titleZhRef.current?.focus()
      else if (first === 'bodyZh') bodyZhRef.current?.focus()
      else if (first === 'titleEn') titleEnRef.current?.focus()
      else if (first === 'bodyEn') bodyEnRef.current?.focus()
      else if (first === 'reason') reasonRef.current?.focus()
      return
    }

    setInvalidFields(new Set())
    setBusy(true)
    setLiveStatus(c.publishing)
    publishKeyRef.current ||= makeIdempotencyKey('ann-pub')
    const seg = parseSegmentCodes()

    try {
      const response = await fetch('/api/ops/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'publish',
          audience,
          ...(audience === 'SEGMENT'
            ? {
                targetIndustries: seg.industries,
                targetCountries: seg.countries,
              }
            : {}),
          titleZh: titleZh.trim(),
          bodyZh: bodyZh.trim(),
          titleEn: titleEn.trim(),
          bodyEn: bodyEn.trim(),
          reason: reason.trim(),
          idempotencyKey: publishKeyRef.current,
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as { readonly announcement?: OpsAnnouncementItem }
      if (!response.ok || !payload.announcement) {
        setSubmitError(c.publishFailed)
        setLiveStatus(c.publishFailed)
        return
      }

      publishKeyRef.current = ''
      setLocalItems([payload.announcement, ...items])
      setTitleZh('')
      setBodyZh('')
      setTitleEn('')
      setBodyEn('')
      setReason('')
      setLiveStatus(c.publishedStatus)
      startTransition(() => router.refresh())
    } catch {
      setSubmitError(c.publishFailed)
      setLiveStatus(c.publishFailed)
    } finally {
      setBusy(false)
    }
  }

  const handleWithdraw = async (announcementRef: string) => {
    setBusy(true)
    setSubmitError('')
    try {
      const response = await fetch('/api/ops/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'withdraw',
          announcementRef,
          reason: c.withdrawReasonDefault,
          idempotencyKey: makeIdempotencyKey(`ann-wd-${announcementRef.toLowerCase()}`),
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as { readonly announcement?: OpsAnnouncementItem }
      if (!response.ok || !payload.announcement) {
        setSubmitError(c.publishFailed)
        setLiveStatus(c.publishFailed)
        return
      }
      const updated = payload.announcement
      setLocalItems(items.map((entry) => (entry.announcementRef === announcementRef ? updated : entry)))
      setLiveStatus(c.withdrawnStatus)
      startTransition(() => router.refresh())
    } catch {
      setSubmitError(c.publishFailed)
      setLiveStatus(c.publishFailed)
    } finally {
      setBusy(false)
    }
  }

  const previewTitle = previewLang === 'en' ? scrubPreview(titleEn.trim()) || c.previewEmptyTitle : scrubPreview(titleZh.trim()) || c.previewEmptyTitle
  const previewBody = previewLang === 'en' ? scrubPreview(bodyEn.trim()) || c.previewEmptyBody : scrubPreview(bodyZh.trim()) || c.previewEmptyBody

  return (
    <section data-ops-extended-section="notices" className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <p className="max-w-2xl text-sm text-ink-muted">{c.subtitle}</p>
        <Link
          href="/"
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {c.backToOverview}
        </Link>
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </p>

      {snapshot === null ? (
        <div role="alert" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm text-danger shadow-[var(--shadow-card)]">
          {c.loadError}
        </div>
      ) : (
        <>
          {!snapshot.canPublish ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">{c.readonlyBanner}</p>
          ) : (
            <form
              method="post"
              action="/api/ops/announcements"
              aria-labelledby={composeHeadingId}
              noValidate
              onSubmit={(e) => void handlePublish(e)}
              className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <h2 id={composeHeadingId} className="text-base font-semibold text-ink">
                {c.composeTitle}
              </h2>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-ink-muted">{c.audienceLegend}</legend>
                <div className="flex flex-wrap gap-3">
                  <div className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3">
                    <input type="radio" id="notice-audience-all" name="audience" value="ALL" checked={audience === 'ALL'} onChange={() => setAudience('ALL')} />
                    <label htmlFor="notice-audience-all" className="cursor-pointer text-sm text-ink">
                      {c.audienceAll}
                    </label>
                  </div>
                  <div className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3">
                    <input
                      type="radio"
                      id="notice-audience-segment"
                      name="audience"
                      value="SEGMENT"
                      checked={audience === 'SEGMENT'}
                      onChange={() => setAudience('SEGMENT')}
                    />
                    <label htmlFor="notice-audience-segment" className="cursor-pointer text-sm text-ink">
                      {c.audienceSegment}
                    </label>
                  </div>
                </div>
              </fieldset>

              {audience === 'SEGMENT' ? (
                <div className="grid grid-cols-1 gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 md:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor={industriesId} className="block text-xs font-medium text-ink">
                      {c.industriesLabel}
                    </label>
                    <p id={industriesHintId} className="text-xs text-ink-muted">
                      {c.industriesHint}
                    </p>
                    <input
                      ref={industriesRef}
                      type="text"
                      id={industriesId}
                      name="targetIndustries"
                      value={industriesInput}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={invalidFields.has('segment') ? 'true' : 'false'}
                      aria-describedby={invalidFields.has('segment') ? `${industriesHintId} ${segmentErrId}` : industriesHintId}
                      onChange={(e) => {
                        setIndustriesInput(e.target.value)
                        clearIfValid('segment', true)
                      }}
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-base text-ink"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={countriesId} className="block text-xs font-medium text-ink">
                      {c.countriesLabel}
                    </label>
                    <p id={countriesHintId} className="text-xs text-ink-muted">
                      {c.countriesHint}
                    </p>
                    <input
                      type="text"
                      id={countriesId}
                      name="targetCountries"
                      value={countriesInput}
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      aria-invalid={invalidFields.has('segment') ? 'true' : 'false'}
                      aria-describedby={invalidFields.has('segment') ? `${countriesHintId} ${segmentErrId}` : countriesHintId}
                      onChange={(e) => {
                        setCountriesInput(e.target.value)
                        clearIfValid('segment', true)
                      }}
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-base text-ink"
                    />
                  </div>
                  {invalidFields.has('segment') ? (
                    <p id={segmentErrId} className="text-xs font-medium text-danger md:col-span-2">
                      {c.segmentError}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={titleZhId} className="block text-xs font-medium text-ink">
                    {c.titleZhLabel} <span aria-hidden="true">*</span>
                  </label>
                  <p id={titleZhHintId} className="text-xs text-ink-muted">
                    {c.titleZhHint}
                  </p>
                  <input
                    ref={titleZhRef}
                    type="text"
                    id={titleZhId}
                    name="titleZh"
                    required
                    maxLength={200}
                    value={titleZh}
                    aria-invalid={invalidFields.has('titleZh') ? 'true' : 'false'}
                    aria-describedby={invalidFields.has('titleZh') ? `${titleZhHintId} ${titleZhErrId}` : titleZhHintId}
                    onChange={(e) => {
                      const v = e.target.value
                      setTitleZh(v)
                      clearIfValid('titleZh', v.trim().length >= 1 && v.trim().length <= 200 && !RAW_UUID_RE.test(v))
                    }}
                    onBlur={() => markOnBlur('titleZh', titleZh.length > 0)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                  />
                  {invalidFields.has('titleZh') ? (
                    <p id={titleZhErrId} className="text-xs font-medium text-danger">
                      {c.fieldErrorText}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <label htmlFor={titleEnId} className="block text-xs font-medium text-ink">
                    {c.titleEnLabel} <span aria-hidden="true">*</span>
                  </label>
                  <p id={titleEnHintId} className="text-xs text-ink-muted">
                    {c.titleEnHint}
                  </p>
                  <input
                    ref={titleEnRef}
                    type="text"
                    id={titleEnId}
                    name="titleEn"
                    required
                    maxLength={200}
                    value={titleEn}
                    aria-invalid={invalidFields.has('titleEn') ? 'true' : 'false'}
                    aria-describedby={invalidFields.has('titleEn') ? `${titleEnHintId} ${titleEnErrId}` : titleEnHintId}
                    onChange={(e) => {
                      const v = e.target.value
                      setTitleEn(v)
                      clearIfValid('titleEn', v.trim().length >= 1 && v.trim().length <= 200 && !RAW_UUID_RE.test(v) && !CJK_RE.test(v))
                    }}
                    onBlur={() => markOnBlur('titleEn', titleEn.length > 0)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                  />
                  {invalidFields.has('titleEn') ? (
                    <p id={titleEnErrId} className="text-xs font-medium text-danger">
                      {c.fieldErrorText}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <label htmlFor={bodyZhId} className="block text-xs font-medium text-ink">
                    {c.bodyZhLabel} <span aria-hidden="true">*</span>
                  </label>
                  <p id={bodyZhHintId} className="text-xs text-ink-muted">
                    {c.bodyZhHint}
                  </p>
                  <textarea
                    ref={bodyZhRef}
                    id={bodyZhId}
                    name="bodyZh"
                    rows={3}
                    required
                    maxLength={5000}
                    value={bodyZh}
                    aria-invalid={invalidFields.has('bodyZh') ? 'true' : 'false'}
                    aria-describedby={invalidFields.has('bodyZh') ? `${bodyZhHintId} ${bodyZhErrId}` : bodyZhHintId}
                    onChange={(e) => {
                      const v = e.target.value
                      setBodyZh(v)
                      clearIfValid('bodyZh', v.trim().length >= 1 && v.trim().length <= 5000 && !RAW_UUID_RE.test(v))
                    }}
                    onBlur={() => markOnBlur('bodyZh', bodyZh.length > 0)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                  />
                  {invalidFields.has('bodyZh') ? (
                    <p id={bodyZhErrId} className="text-xs font-medium text-danger">
                      {c.fieldErrorText}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <label htmlFor={bodyEnId} className="block text-xs font-medium text-ink">
                    {c.bodyEnLabel} <span aria-hidden="true">*</span>
                  </label>
                  <p id={bodyEnHintId} className="text-xs text-ink-muted">
                    {c.bodyEnHint}
                  </p>
                  <textarea
                    ref={bodyEnRef}
                    id={bodyEnId}
                    name="bodyEn"
                    rows={3}
                    required
                    maxLength={5000}
                    value={bodyEn}
                    aria-invalid={invalidFields.has('bodyEn') ? 'true' : 'false'}
                    aria-describedby={invalidFields.has('bodyEn') ? `${bodyEnHintId} ${bodyEnErrId}` : bodyEnHintId}
                    onChange={(e) => {
                      const v = e.target.value
                      setBodyEn(v)
                      clearIfValid('bodyEn', v.trim().length >= 1 && v.trim().length <= 5000 && !RAW_UUID_RE.test(v) && !CJK_RE.test(v))
                    }}
                    onBlur={() => markOnBlur('bodyEn', bodyEn.length > 0)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                  />
                  {invalidFields.has('bodyEn') ? (
                    <p id={bodyEnErrId} className="text-xs font-medium text-danger">
                      {c.fieldErrorText}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor={reasonId} className="block text-xs font-medium text-ink">
                  {c.reasonLabel} <span aria-hidden="true">*</span>
                </label>
                <p id={reasonHintId} className="text-xs text-ink-muted">
                  {c.reasonHint}
                </p>
                <input
                  ref={reasonRef}
                  type="text"
                  id={reasonId}
                  name="reason"
                  required
                  minLength={4}
                  maxLength={2000}
                  value={reason}
                  aria-invalid={invalidFields.has('reason') ? 'true' : 'false'}
                  aria-describedby={invalidFields.has('reason') ? `${reasonHintId} ${reasonErrId}` : reasonHintId}
                  onChange={(e) => {
                    const v = e.target.value
                    setReason(v)
                    clearIfValid('reason', v.trim().length >= 4 && v.trim().length <= 2000 && !RAW_UUID_RE.test(v))
                  }}
                  onBlur={() => markOnBlur('reason', reason.length > 0)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                />
                {invalidFields.has('reason') ? (
                  <p id={reasonErrId} className="text-xs font-medium text-danger">
                    {c.fieldErrorText}
                  </p>
                ) : null}
              </div>

              <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">{c.previewHeading}</span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={previewLang === 'en'}
                      onClick={() => setPreviewLang('en')}
                      className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {c.previewLangEn}
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewLang === 'zh-CN'}
                      onClick={() => setPreviewLang('zh-CN')}
                      className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {c.previewLangZh}
                    </button>
                  </div>
                </div>
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{previewTitle}</p>
                <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{previewBody}</p>
              </div>

              {submitError ? (
                <p role="alert" className="text-xs font-medium text-danger">
                  {submitError}
                </p>
              ) : null}

              <div>
                <button
                  type="submit"
                  disabled={busy}
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
                >
                  {busy ? c.publishing : c.publishButton}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{c.historyTitle}</h2>
            {items.length === 0 ? (
              <div data-ops-state="empty" className="py-6 text-center">
                <p className="text-sm font-medium text-ink">{c.emptyHistoryTitle}</p>
                <p className="mt-1 text-xs text-ink-muted">{c.emptyHistoryBody}</p>
              </div>
            ) : (
              <ul className="space-y-3">
                {items.map((item) => {
                  const itemTitle = en ? item.title.en : item.title['zh-CN']
                  const itemBody = en ? item.body.en : item.body['zh-CN']
                  const statusTone = item.status === 'PUBLISHED' ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
                  const statusLabel = item.status === 'PUBLISHED' ? c.statusPublished : c.statusWithdrawn
                  const scopeLabel =
                    item.audience === 'ALL'
                      ? c.scopeAllBadge
                      : item.audience === 'SEGMENT'
                        ? `${c.scopeSegmentBadge}: ${[...item.targetIndustries, ...item.targetCountries].join(', ')}`
                        : `${c.scopeTenantsBadge} (${item.targetTenantCount})`

                  return (
                    <li
                      key={item.announcementRef}
                      data-announcement-card={item.announcementRef}
                      className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-ink">{item.announcementRef}</span>
                          <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${statusTone}`}>{statusLabel}</span>
                          <span className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{scopeLabel}</span>
                        </div>
                        <span className="text-xs text-ink-muted">
                          {c.publishedAtLabel}: {formatOpsMalaysiaDateTime(item.publishedAtIso, true)}
                          {item.withdrawnAtIso ? ` · ${c.withdrawnAtLabel}: ${formatOpsMalaysiaDateTime(item.withdrawnAtIso, true)}` : ''}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{itemTitle}</h3>
                      <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{itemBody}</p>
                      {snapshot.canPublish && item.status === 'PUBLISHED' ? (
                        <div className="pt-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleWithdraw(item.announcementRef)}
                            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
                          >
                            {c.withdrawButton}
                          </button>
                        </div>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  )
}
