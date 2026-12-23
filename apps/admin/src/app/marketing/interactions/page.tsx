import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF5InteractionsWorkspace } from '@/server/r3-marketing-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function SocialInteractionsPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadF5InteractionsWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/marketing" title={isEn ? 'Social Engagement Inbox' : '社媒评论与私信互动中心'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">{isEn ? 'Multi-Channel Social Engagement' : '多平台评论与私信聚合'}</p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Social Engagement & Lead Conversion' : '社媒互动收件箱与高意向转询盘'}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Aggregate LinkedIn, Facebook, Instagram, YouTube & TikTok comments/DMs, approve reply drafts (outbound channel auto-delivery disabled), and convert RFQs into inquiries.'
                : '统一承接 LinkedIn、Facebook、Instagram、YouTube 与 TikTok 评论私信，人工审批回复草稿（外部社媒自动投递未开启，无回执不标已发送），高意向买家一键转入询盘收件箱。'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/marketing/content-hub"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Content Hub →' : 'B2B 内容中心 →'}
            </Link>
            <Link
              href="/marketing/campaigns"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Ad Campaigns →' : '营销落地页 →'}
            </Link>
          </div>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Inbound Comments & Direct Messages' : '待处理社媒评论与私信队列'}</h2>
            {data.items.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {data.items.map((item) => (
                  <li key={item.id} className="space-y-2.5 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{item.platform}</span>
                        <span className="text-sm font-medium text-ink">{item.senderDisplayName}</span>
                        <span className="text-xs text-ink-muted">{item.senderHandle}</span>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          item.intentTier === 'HIGH_INTENT' ? 'bg-ok-soft text-ok' : 'bg-canvas text-ink-muted'
                        }`}
                      >
                        {item.intentTier} · {item.status}
                      </span>
                    </div>
                    <p className="text-sm text-ink">{item.bodyText}</p>
                    {item.aiReplyDraft ? (
                      <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted">
                        <p className="font-medium text-ink">
                          {item.status === 'APPROVED'
                            ? isEn
                              ? 'Approved Reply Draft (Outbound provider disabled — not yet delivered):'
                              : '已人工批准回复草稿（外部社媒投递未开启，尚未发出回执）：'
                            : isEn
                              ? 'Reply Draft (Requires Human Approval):'
                              : '回复草稿（需人工批准）：'}
                        </p>
                        <p className="mt-1">{item.aiReplyDraft}</p>
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      {item.status !== 'APPROVED' && item.status !== 'REPLIED' && item.status !== 'HIDDEN' ? (
                        <form method="POST" action="/api/r3/marketing">
                          <input type="hidden" name="action" value="approve_reply" />
                          <input type="hidden" name="interactionId" value={item.id} />
                          <input type="hidden" name="returnTo" value="/marketing/interactions" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Approve Reply (Queue Only)' : '人工批准回复（仅存档待投递）'}
                          </button>
                        </form>
                      ) : null}
                      {item.convertedInquiryId ? (
                        <Link
                          href={`/inquiries/${item.convertedInquiryId}`}
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-ok-soft px-3.5 text-xs font-medium text-ok"
                        >
                          {isEn ? 'Converted · Open Inquiry →' : '已转正式询盘 · 查看详情 →'}
                        </Link>
                      ) : (
                        <form method="POST" action="/api/r3/marketing">
                          <input type="hidden" name="action" value="convert_to_inquiry" />
                          <input type="hidden" name="interactionId" value={item.id} />
                          <input type="hidden" name="returnTo" value="/marketing/interactions" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
                          >
                            {isEn ? 'Convert to RFQ Inquiry' : '一键转为正式询盘'}
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No social comments or DMs recorded yet. Add an inbound comment on the right to test AI intent triage and 1-click inquiry conversion.'
                  : '当前暂无社媒评论或私信记录。可在右侧录入一条海外买家社媒留言，体验意图识别与一键转询盘闭环。'}
              </p>
            )}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Record / Simulate Inbound Social Message' : '录入或同步买家社媒互动'}</h2>
              <form method="POST" action="/api/r3/marketing" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="create_interaction" />
                <input type="hidden" name="returnTo" value="/marketing/interactions" />
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-medium text-ink">
                    {isEn ? 'Platform' : '来源渠道'}
                    <select
                      name="platform"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="LINKEDIN">LinkedIn</option>
                      <option value="FACEBOOK">Facebook</option>
                      <option value="INSTAGRAM">Instagram</option>
                      <option value="YOUTUBE">YouTube</option>
                      <option value="TIKTOK">TikTok</option>
                    </select>
                  </label>
                  <label className="block text-xs font-medium text-ink">
                    {isEn ? 'Type' : '互动类型'}
                    <select
                      name="interactionKind"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="COMMENT">{isEn ? 'Post Comment' : '帖子评论'}</option>
                      <option value="DIRECT_MESSAGE">{isEn ? 'Direct Message' : '私信留言'}</option>
                    </select>
                  </label>
                </div>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Buyer Name' : '买家称呼'}
                  <input
                    name="senderDisplayName"
                    required
                    placeholder="Henrik Lindqvist · Nordic Lighting AB"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Comment / Message Content' : '留言内容'}
                  <textarea
                    name="bodyText"
                    required
                    rows={3}
                    placeholder="Can you share MOQ, FOB price and IES photometric files for your IP65 commercial downlights?"
                    className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                  />
                </label>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Save & Triage' : '入库并生成回复草稿'}
                </button>
              </form>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Keyword Triage Rules (Rate-Capped)' : '互动关键词分流与频控规则'}</h2>
              <form method="POST" action="/api/r3/marketing" className="mt-3 space-y-3">
                <input type="hidden" name="action" value="create_rule" />
                <input type="hidden" name="returnTo" value="/marketing/interactions" />
                <input
                  name="ruleName"
                  required
                  placeholder={isEn ? 'Rule name (e.g. RFQ Price/MOQ Escalation)' : '规则名称（如：询价/MOQ 高意向标记）'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="keywordPattern"
                  required
                  placeholder="MOQ, price, quote, sample, IES, datasheet"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <select
                  name="actionKind"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="FLAG_HIGH_INTENT">{isEn ? 'Flag High-Intent Buyer' : '标记高意向并置顶提醒'}</option>
                  <option value="DRAFT_REPLY">{isEn ? 'Prepare Reply Draft Only' : '自动生成待审回复草稿'}</option>
                  <option value="HIDE_SPAM">{isEn ? 'Hide Spam / Crypto Links' : '自动折叠垃圾广告评论'}</option>
                </select>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Daily limit' : '每日上限'}
                  <input
                    name="dailyCap"
                    type="number"
                    min={1}
                    max={500}
                    defaultValue={30}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Save Triage Rule' : '新增互动分流规则'}
                </button>
              </form>
              {data.rules.length > 0 ? (
                <ul className="mt-4 space-y-2 text-xs">
                  {data.rules.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                      <span className="font-medium text-ink">
                        {r.ruleName} ({r.keywordPattern})
                      </span>
                      <span className="text-ink-muted">
                        {r.actionKind} · {isEn ? `up to ${r.dailyCap}/day` : `每日上限 ${r.dailyCap} 条`}
                      </span>
                      <form method="POST" action="/api/r3/marketing">
                        <input type="hidden" name="action" value="toggle_rule" />
                        <input type="hidden" name="ruleId" value={r.id} />
                        <input type="hidden" name="enabled" value={r.enabled ? 'false' : 'true'} />
                        <input type="hidden" name="returnTo" value="/marketing/interactions" />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {r.enabled ? (isEn ? 'Disable' : '停用') : isEn ? 'Enable' : '启用'}
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  )
}
