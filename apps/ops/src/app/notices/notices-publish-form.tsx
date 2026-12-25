'use client'

import { type FormEvent, useRef, useState } from 'react'
import type { OpsAnnouncementItem } from '@/server/ops-notices'

export interface NoticesPublishWorkbenchProps {
  readonly locale: 'en' | 'zh-CN'
  readonly initialAnnouncements: readonly OpsAnnouncementItem[]
  readonly canPublish: boolean
  readonly formattedTimestamps: Readonly<Record<string, string>>
}

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const INPUT_CLASS =
  'ui-interactive mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

export function NoticesPublishWorkbench({ locale, initialAnnouncements, canPublish, formattedTimestamps }: NoticesPublishWorkbenchProps) {
  const en = locale === 'en'
  const [items, setItems] = useState<readonly OpsAnnouncementItem[]>(initialAnnouncements)
  const [titleEn, setTitleEn] = useState('')
  const [titleZh, setTitleZh] = useState('')
  const [bodyEn, setBodyEn] = useState('')
  const [bodyZh, setBodyZh] = useState('')
  const [audience, setAudience] = useState<'ALL' | 'SEGMENT'>('ALL')
  const [segmentIndustry, setSegmentIndustry] = useState('lighting')
  const [reason, setReason] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const titleInputRef = useRef<HTMLInputElement>(null)
  const bodyInputRef = useRef<HTMLTextAreaElement>(null)

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canPublish || submitting) return

    const cleanTitleEn = titleEn.trim()
    const cleanTitleZh = titleZh.trim()
    const cleanBodyEn = bodyEn.trim()
    const cleanBodyZh = bodyZh.trim()

    if (!cleanTitleEn && !cleanTitleZh) {
      setFormError(en ? 'Enter at least an English or Chinese announcement title.' : '请至少填写中文或英文公告标题。')
      titleInputRef.current?.focus()
      return
    }
    if (!cleanBodyEn && !cleanBodyZh) {
      setFormError(en ? 'Enter at least an English or Chinese announcement body.' : '请至少填写中文或英文公告正文。')
      bodyInputRef.current?.focus()
      return
    }
    if (RAW_UUID_RE.test(cleanTitleEn) || RAW_UUID_RE.test(cleanTitleZh) || RAW_UUID_RE.test(cleanBodyEn) || RAW_UUID_RE.test(cleanBodyZh)) {
      setFormError(
        en ? 'Merchant-facing announcement copy must not contain raw 36-character internal UUIDs.' : '面向商户的公告文案严禁包含 36 位原始内部 UUID。',
      )
      titleInputRef.current?.focus()
      return
    }

    setSubmitting(true)
    setFormError(null)
    setReceipt(null)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch('/api/ops/announcements', {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          titleEn: cleanTitleEn,
          titleZh: cleanTitleZh,
          bodyEn: cleanBodyEn,
          bodyZh: cleanBodyZh,
          audience,
          ...(audience === 'SEGMENT' ? { targetIndustries: [segmentIndustry] } : {}),
          ...(reason.trim().length > 0 ? { reason: reason.trim() } : {}),
        }),
      })

      const payload = (await res.json().catch(() => null)) as {
        readonly ok?: boolean
        readonly announcement?: OpsAnnouncementItem
        readonly actionRef?: string
      } | null

      if (!res.ok || !payload?.ok || !payload.announcement) {
        setFormError(
          res.status === 403
            ? en
              ? 'Your current role is not authorized to publish announcements.'
              : '当前角色无权发布平台公告。'
            : en
              ? 'Failed to publish announcement. Check your inputs and retry.'
              : '发布平台公告失败，请检查输入后重试。',
        )
        return
      }

      const created = payload.announcement
      setItems((prev) => [created, ...prev.filter((existing) => existing.noticeRef !== created.noticeRef)])
      setTitleEn('')
      setTitleZh('')
      setBodyEn('')
      setBodyZh('')
      setReason('')
      setReceipt(
        en
          ? `Published announcement ${created.noticeRef} (Audit ${payload.actionRef ?? 'ACT'}).`
          : `已发布平台公告 ${created.noticeRef}（审计编号 ${payload.actionRef ?? 'ACT'}）。`,
      )
    } catch {
      setFormError(en ? 'Network interruption while publishing announcement.' : '网络中断，公告尚未发布。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      {canPublish ? (
        <form
          method="post"
          action="/api/ops/announcements"
          noValidate
          aria-labelledby="ops-notices-compose-heading"
          data-notices-publish-form="true"
          onSubmit={(e) => void handlePublish(e)}
          className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-1">
            <h3 id="ops-notices-compose-heading" className="text-sm font-semibold text-ink">
              {en ? 'Compose & Publish Merchant Announcement' : '撰写并发布平台公告'}
            </h3>
            <p className="text-xs text-ink-muted">
              {en
                ? 'Published announcements are immutable (I1-07) and recorded in staff_action audit logs.'
                : '公告发布后内容锁定不可篡改（I1-07），并同步写入员工审计日志。'}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ops-notice-title-en" className="block text-xs font-semibold text-ink">
                {en ? 'Title (English)' : '英文标题 (English)'}
              </label>
              <input
                ref={titleInputRef}
                id="ops-notice-title-en"
                name="titleEn"
                type="text"
                maxLength={200}
                value={titleEn}
                onChange={(e) => {
                  setTitleEn(e.target.value)
                  if (formError) setFormError(null)
                }}
                aria-invalid={formError ? 'true' : 'false'}
                placeholder={en ? 'e.g. Scheduled Gateway Maintenance' : '例如：Scheduled Gateway Maintenance'}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="ops-notice-title-zh" className="block text-xs font-semibold text-ink">
                {en ? 'Title (Simplified Chinese, optional)' : '中文标题（简体中文）'}
              </label>
              <input
                id="ops-notice-title-zh"
                name="titleZh"
                type="text"
                maxLength={200}
                value={titleZh}
                onChange={(e) => {
                  setTitleZh(e.target.value)
                  if (formError) setFormError(null)
                }}
                aria-invalid={formError ? 'true' : 'false'}
                placeholder={en ? 'Optional localized title' : '例如：网关例行维护通知'}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ops-notice-body-en" className="block text-xs font-semibold text-ink">
                {en ? 'Body (English)' : '英文正文 (English)'}
              </label>
              <textarea
                ref={bodyInputRef}
                id="ops-notice-body-en"
                name="bodyEn"
                rows={3}
                maxLength={5000}
                value={bodyEn}
                onChange={(e) => {
                  setBodyEn(e.target.value)
                  if (formError) setFormError(null)
                }}
                aria-invalid={formError ? 'true' : 'false'}
                placeholder={en ? 'Announcement details and effective UTC+8 window...' : '请输入英文公告正文与生效时间窗…'}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="ops-notice-body-zh" className="block text-xs font-semibold text-ink">
                {en ? 'Body (Simplified Chinese, optional)' : '中文正文（简体中文）'}
              </label>
              <textarea
                id="ops-notice-body-zh"
                name="bodyZh"
                rows={3}
                maxLength={5000}
                value={bodyZh}
                onChange={(e) => {
                  setBodyZh(e.target.value)
                  if (formError) setFormError(null)
                }}
                aria-invalid={formError ? 'true' : 'false'}
                placeholder={en ? 'Optional localized body' : '请输入中文公告正文与吉隆坡时区时间窗…'}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-ink">{en ? 'Target Audience' : '投递受众范围'}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3">
                <input
                  id="ops-notice-audience-all"
                  type="radio"
                  name="audience"
                  value="ALL"
                  checked={audience === 'ALL'}
                  onChange={() => setAudience('ALL')}
                  className="size-4 accent-brand"
                />
                <label htmlFor="ops-notice-audience-all" className="flex min-h-11 flex-1 cursor-pointer items-center text-xs text-ink">
                  {en ? 'All Active Merchants (ALL)' : '全部活跃商户 (ALL)'}
                </label>
              </div>
              <div className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3">
                <input
                  id="ops-notice-audience-segment"
                  type="radio"
                  name="audience"
                  value="SEGMENT"
                  checked={audience === 'SEGMENT'}
                  onChange={() => setAudience('SEGMENT')}
                  className="size-4 accent-brand"
                />
                <label htmlFor="ops-notice-audience-segment" className="flex min-h-11 flex-1 cursor-pointer items-center text-xs text-ink">
                  {en ? 'Industry Segment (SEGMENT)' : '按行业包定向 (SEGMENT)'}
                </label>
              </div>
            </div>
          </fieldset>

          {audience === 'SEGMENT' ? (
            <div>
              <label htmlFor="ops-notice-segment-industry" className="block text-xs font-semibold text-ink">
                {en ? 'Target Industry Pack' : '目标行业包'}
              </label>
              <select
                id="ops-notice-segment-industry"
                name="segmentIndustry"
                value={segmentIndustry}
                onChange={(e) => setSegmentIndustry(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="lighting">{en ? 'Lighting & Fixtures (lighting)' : '照明灯具 (lighting)'}</option>
                <option value="appliances">{en ? 'Small Appliances (appliances)' : '小家电 (appliances)'}</option>
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor="ops-notice-reason" className="block text-xs font-semibold text-ink">
              {en ? 'Audit Reason (optional, 4–2000 chars)' : '员工操作审计原因（选填，4–2000 字）'}
            </label>
            <input
              id="ops-notice-reason"
              name="reason"
              type="text"
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={en ? 'Reason recorded in staff_action audit log...' : '写入 staff_action 审计台账的发布说明…'}
              className={INPUT_CLASS}
            />
          </div>

          {formError ? (
            <p role="alert" data-notices-publish-error="true" className="text-xs font-medium text-danger">
              {formError}
            </p>
          ) : null}

          {receipt ? (
            <p role="status" data-notices-publish-receipt="true" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
              {receipt}
            </p>
          ) : null}

          <button
            type="submit"
            data-action="publish-ops-announcement"
            disabled={submitting}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
          >
            {submitting ? (en ? 'Publishing...' : '正在发布…') : en ? 'Publish Announcement' : '立即发布公告'}
          </button>
        </form>
      ) : null}

      {items.length === 0 ? (
        <p data-notices-empty="true" className="text-sm text-ink-muted">
          {en ? 'No platform announcements have been published yet.' : '当前暂无已记录的平台公告。'}
        </p>
      ) : (
        <ul data-notices-list="true" className="space-y-3">
          {items.map((item) => {
            const displayTitle = en ? item.titleEn : item.titleZh
            const displayBody = en ? item.bodyEn : item.bodyZh
            const tsIso = item.publishedAtIso ?? item.createdAtIso
            const displayTime = formattedTimestamps[item.noticeRef] ?? tsIso

            return (
              <li key={item.noticeRef} data-notice-card={item.noticeRef} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-ink">{item.noticeRef}</span>
                    <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{displayTitle}</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">
                      {item.audience}
                      {item.targetIndustries.length > 0 ? ` · ${item.targetIndustries.join(', ')}` : ''}
                    </span>
                    <span
                      data-notice-status={item.status}
                      className={
                        item.status === 'PUBLISHED'
                          ? 'rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
                          : 'rounded-[var(--radius-pill)] border border-line-strong bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted'
                      }
                    >
                      {item.status === 'PUBLISHED'
                        ? en
                          ? 'Published'
                          : '已发布'
                        : item.status === 'WITHDRAWN'
                          ? en
                            ? 'Withdrawn'
                            : '已撤回'
                          : en
                            ? 'Draft'
                            : '草稿'}
                    </span>
                  </div>
                </div>
                <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{displayBody}</p>
                <p className="font-mono text-xs text-ink-subtle">{displayTime}</p>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
