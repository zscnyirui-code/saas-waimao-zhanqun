import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { AGGREGATOR_SUPPORTED_PLATFORMS, type F5InboxFilter, loadF5InteractionsWorkspace, parseF5InboxFilter } from '@/server/f5-interactions-pg'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

function buildInboxHref(filter: F5InboxFilter): string {
  const params = new URLSearchParams()
  params.set('platform', filter.platform)
  params.set('kind', filter.kind)
  params.set('view', filter.view)
  return `/marketing/interactions?${params.toString()}`
}

function cleanDisplayNote(note: string): string {
  return note.replaceAll(' — ', ': ').replaceAll('—', '-')
}

export default async function SocialInteractionsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const [session, locale, resolvedParams] = await Promise.all([requireSession(), getLocale(), searchParams ?? Promise.resolve(undefined)])
  const isEn = locale === 'en'
  const parsed = parseF5InboxFilter(resolvedParams)
  const data = await loadF5InteractionsWorkspace(session, parsed.filter)
  const currentReturnTo = buildInboxHref(data.filter)

  return (
    <AppShell current="/marketing" title={isEn ? 'Social Engagement Inbox' : '社媒评论与私信互动中心'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-medium text-brand">
              {isEn ? 'Multi-Channel Social Engagement (F5-01..F5-05)' : '多平台社媒评论与私信聚合（F5-01..F5-05）'}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Unified Social Inbox & Lead Conversion' : '统一社媒收件箱、回复审批与线索转询盘'}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Aggregates comments and direct messages strictly for aggregator-supported platforms (LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X). AI drafts cite confirmed facts only; human-confirmed or standing-grant FAQ replies queue as APPROVED without fabricating outbound delivery receipts.'
                : '严格按社媒聚合商支持范围汇总评论与私信（LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X）。AI 回复建议仅引用已确认事实账本，人工编辑确认或常设授权常见问题回复仅入队存档（无真实外部投递回执绝不虚标已送达）。'}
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

        {parsed.errorCode === 'unsupported_aggregator_platform' ? (
          <div role="status" className="rounded-[var(--radius-card)] border border-line-strong bg-canvas px-4 py-3 text-xs text-ink">
            {isEn
              ? `Unsupported platform filter ignored. Unified inbox only supports aggregator platforms: ${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}.`
              : `已忽略不受聚合商支持的平台筛选条件。统一收件箱仅支持：${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}。`}
          </div>
        ) : null}

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <nav aria-label={isEn ? 'Inbox views' : '收件箱视图切换'} className="flex flex-wrap gap-2">
              <Link
                href={buildInboxHref({ ...data.filter, view: 'ACTIVE' })}
                className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3.5 text-xs font-medium ${
                  data.filter.view === 'ACTIVE' ? 'bg-brand text-on-brand' : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover'
                }`}
              >
                {isEn ? `Active Inbox (${data.summary.activeCount})` : `待处理收件箱 (${data.summary.activeCount})`}
              </Link>
              <Link
                href={buildInboxHref({ ...data.filter, view: 'HIGH_INTENT' })}
                className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3.5 text-xs font-medium ${
                  data.filter.view === 'HIGH_INTENT' ? 'bg-brand text-on-brand' : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover'
                }`}
              >
                {isEn ? `High-Intent Leads (${data.summary.highIntentCount})` : `高意向询价线索 (${data.summary.highIntentCount})`}
              </Link>
              <Link
                href={buildInboxHref({ ...data.filter, view: 'SPAM' })}
                className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3.5 text-xs font-medium ${
                  data.filter.view === 'SPAM' ? 'bg-brand text-on-brand' : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover'
                }`}
              >
                {isEn ? `Spam & Hidden (${data.summary.spamCount})` : `已过滤垃圾评论 (${data.summary.spamCount})`}
              </Link>
            </nav>
            <span className="text-xs text-ink-muted">
              {isEn ? `Converted Inquiries: ${data.summary.convertedCount}` : `累计已转正式询盘：${data.summary.convertedCount}`}
            </span>
          </div>

          <search aria-label={isEn ? 'Filter social interactions' : '筛选社媒评论与私信'} className="mt-3">
            <form method="GET" action="/marketing/interactions" className="grid gap-3 sm:grid-cols-4">
              <div>
                <label htmlFor="filter-platform" className="block text-xs font-medium text-ink">
                  {isEn ? 'Aggregator Platform' : '聚合平台'}
                </label>
                <select
                  id="filter-platform"
                  name="platform"
                  defaultValue={data.filter.platform}
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="ALL">{isEn ? 'All Supported Platforms' : '全部聚合支持平台'}</option>
                  {AGGREGATOR_SUPPORTED_PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-kind" className="block text-xs font-medium text-ink">
                  {isEn ? 'Message Kind' : '互动形式'}
                </label>
                <select
                  id="filter-kind"
                  name="kind"
                  defaultValue={data.filter.kind}
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="ALL">{isEn ? 'Comments & Direct Messages' : '全部评论与私信'}</option>
                  <option value="COMMENT">{isEn ? 'Comments Only' : '仅看帖子评论'}</option>
                  <option value="DIRECT_MESSAGE">{isEn ? 'Direct Messages Only' : '仅看私信留言'}</option>
                </select>
              </div>
              <div>
                <label htmlFor="filter-view" className="block text-xs font-medium text-ink">
                  {isEn ? 'Queue View' : '队列视图'}
                </label>
                <select
                  id="filter-view"
                  name="view"
                  defaultValue={data.filter.view}
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="ACTIVE">{isEn ? 'Active Inbox' : '正常待办队列'}</option>
                  <option value="HIGH_INTENT">{isEn ? 'High-Intent Leads' : '高意向询价线索'}</option>
                  <option value="SPAM">{isEn ? 'Hidden & Spam' : '已隐藏垃圾内容'}</option>
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Apply Filters' : '应用筛选'}
                </button>
              </div>
            </form>
          </search>
        </section>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Inbound Comments & Direct Messages' : '社媒评论与私信处理队列'}</h2>
            {data.items.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {data.items.map((item) => {
                  const isHiddenOrSpam = item.status === 'HIDDEN' || item.intentTier === 'SPAM'
                  return (
                    <li key={item.id} className="space-y-3 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{item.platform}</span>
                          <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                            {item.interactionKind === 'DIRECT_MESSAGE' ? (isEn ? 'Direct Message' : '私信') : isEn ? 'Comment' : '评论'}
                          </span>
                          <span className="text-sm font-medium text-ink">{item.senderDisplayName}</span>
                          <span className="text-xs text-ink-muted">{item.senderHandle}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.autoReplied ? (
                            <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                              {isEn ? 'FAQ Auto-Reply Queued' : '常设授权 FAQ 自动批准入队'}
                            </span>
                          ) : null}
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              item.intentTier === 'HIGH_INTENT' ? 'bg-ok-soft text-ok' : 'bg-canvas text-ink-muted'
                            }`}
                          >
                            {item.intentTier} · {item.status}
                          </span>
                        </div>
                      </div>

                      <p className="text-sm text-ink">{item.bodyText}</p>

                      {item.dmPolicyNote ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                          {isEn ? 'DM Automation Policy: ' : '私信自动化限制说明：'}
                          {cleanDisplayNote(item.dmPolicyNote)}
                        </p>
                      ) : null}

                      {item.spamReason ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                          {isEn ? 'Spam Filter Reason: ' : '垃圾过滤原因：'}
                          {cleanDisplayNote(item.spamReason)}
                        </p>
                      ) : null}

                      {item.status === 'APPROVED' || item.status === 'REPLIED' ? (
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted">
                          <p className="font-medium text-ink">
                            {isEn
                              ? 'Approved Reply (Outbound aggregator egress disabled, awaiting live channel delivery receipt):'
                              : '已批准回复内容（外部社媒聚合投递未开启，待真实渠道回执后才标为已送达）：'}
                          </p>
                          <p className="mt-1 text-ink">{item.aiReplyDraft ?? ''}</p>
                        </div>
                      ) : !isHiddenOrSpam ? (
                        <form
                          method="POST"
                          action="/api/r3/interactions"
                          aria-labelledby={`reply-heading-${item.id}`}
                          className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3"
                        >
                          <input type="hidden" name="action" value="approve_reply" />
                          <input type="hidden" name="interactionId" value={item.id} />
                          <input type="hidden" name="returnTo" value={currentReturnTo} />
                          <label id={`reply-heading-${item.id}`} htmlFor={`reply-draft-${item.id}`} className="block text-xs font-medium text-ink">
                            {isEn
                              ? 'AI Reply Suggestion (Grounded on Confirmed Facts, Edit & Confirm to Queue)'
                              : 'AI 回复草稿建议（仅依据已确认事实生成，可人工修改后确认入队）'}
                          </label>
                          <textarea
                            id={`reply-draft-${item.id}`}
                            name="replyDraft"
                            rows={3}
                            required
                            defaultValue={item.aiReplyDraft ?? ''}
                            className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2.5 text-sm text-ink"
                          />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Confirm & Queue Reply (APPROVED)' : '人工确认并批准回复（存档待投递）'}
                          </button>
                        </form>
                      ) : null}

                      <div className="flex flex-wrap items-end gap-2">
                        {item.convertedInquiryId ? (
                          <Link
                            href={`/inquiries/${item.convertedInquiryId}`}
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-ok-soft px-3.5 text-xs font-medium text-ok"
                          >
                            {isEn ? 'Converted · Open Inquiry →' : '已转正式询盘 · 查看详情 →'}
                          </Link>
                        ) : !isHiddenOrSpam ? (
                          <form method="POST" action="/api/r3/interactions" className="flex flex-wrap items-end gap-2">
                            <input type="hidden" name="action" value="convert_to_inquiry" />
                            <input type="hidden" name="interactionId" value={item.id} />
                            <input type="hidden" name="returnTo" value={currentReturnTo} />
                            <div>
                              <label htmlFor={`buyer-email-${item.id}`} className="block text-xs font-medium text-ink-muted">
                                {isEn ? 'Buyer Email (Optional)' : '买家邮箱（选填）'}
                              </label>
                              <input
                                id={`buyer-email-${item.id}`}
                                name="buyerEmail"
                                type="email"
                                autoComplete="email"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder="buyer@company.com"
                                className="mt-1 block min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                              />
                            </div>
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
                            >
                              {isEn ? 'Convert to RFQ Inquiry' : '转为正式询盘'}
                            </button>
                          </form>
                        ) : null}

                        {isHiddenOrSpam ? (
                          <form method="POST" action="/api/r3/interactions">
                            <input type="hidden" name="action" value="restore_interaction" />
                            <input type="hidden" name="interactionId" value={item.id} />
                            <input type="hidden" name="returnTo" value={currentReturnTo} />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Restore to Inbox Draft' : '解除隐藏并恢复为草稿'}
                            </button>
                          </form>
                        ) : !item.convertedInquiryId ? (
                          <form method="POST" action="/api/r3/interactions">
                            <input type="hidden" name="action" value="hide_spam" />
                            <input type="hidden" name="interactionId" value={item.id} />
                            <input type="hidden" name="returnTo" value={currentReturnTo} />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover"
                            >
                              {isEn ? 'Flag & Hide Spam' : '标记并隐藏垃圾评论'}
                            </button>
                          </form>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No social interactions match the current filter. Record an inbound message on the right or switch filter views above.'
                  : '当前筛选条件下暂无社媒评论或私信记录。可在上方切换筛选条件或在右侧录入买家社媒互动。'}
              </p>
            )}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">
                  {isEn ? 'Standing Grant: FAQ Auto-Reply (F5-05)' : '常见问题自动回复常设授权开关（F5-05）'}
                </h2>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    data.autoreplyGrant.standingGrantActive ? 'bg-ok-soft text-ok' : 'bg-canvas text-ink-muted'
                  }`}
                >
                  {data.autoreplyGrant.standingGrantActive
                    ? isEn
                      ? 'Authorized (FAQ Only)'
                      : '已开启常设授权（仅限常见问题）'
                    : isEn
                      ? 'Disabled (Human Confirm)'
                      : '未开启（全部需人工确认）'}
                </span>
              </div>
              <p className="mt-2 text-xs text-ink-muted">
                {isEn
                  ? 'Scope strictly limited to enabled AUTO_REPLY_FAQ rules under daily cap. LinkedIn & TikTok DMs prohibit automation and stay DRAFTED; Facebook, Instagram & X DMs only auto-queue within the 24h customer-initiated window; complex RFQs always require human confirmation.'
                  : '仅对已启用且未超每日上限的常见问题（AUTO_REPLY_FAQ）规则生效。严格遵守各平台私信自动化限制：LinkedIn 与 TikTok 私信一律留作草稿待人工确认；Facebook、Instagram 与 X 私信仅在买家发起后 24 小时窗口内允许自动回复；复杂询价消息始终需人工确认。'}
              </p>
              <form method="POST" action="/api/r3/interactions" className="mt-3">
                <input type="hidden" name="action" value="update_autoreply_grant" />
                <input type="hidden" name="standingGrantActive" value={data.autoreplyGrant.standingGrantActive ? 'false' : 'true'} />
                <input type="hidden" name="returnTo" value={currentReturnTo} />
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {data.autoreplyGrant.standingGrantActive
                    ? isEn
                      ? 'Revoke Standing Authorization for FAQ Auto-Reply'
                      : '关闭常见问题自动回复常设授权'
                    : isEn
                      ? 'Authorize Standing Grant for FAQ-Only Auto-Reply'
                      : '开启常见问题自动回复常设授权'}
                </button>
              </form>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="record-inbound-heading" className="text-base font-semibold text-ink">
                {isEn ? 'Record / Simulate Inbound Social Message' : '录入或同步买家社媒互动'}
              </h2>
              <form method="POST" action="/api/r3/interactions" aria-labelledby="record-inbound-heading" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="create_interaction" />
                <input type="hidden" name="returnTo" value={currentReturnTo} />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="inbound-platform" className="block text-xs font-medium text-ink">
                      {isEn ? 'Platform' : '来源渠道'}
                    </label>
                    <select
                      id="inbound-platform"
                      name="platform"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="LINKEDIN">LinkedIn</option>
                      <option value="FACEBOOK">Facebook</option>
                      <option value="INSTAGRAM">Instagram</option>
                      <option value="YOUTUBE">YouTube</option>
                      <option value="TIKTOK">TikTok</option>
                      <option value="X">X (Twitter)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="inbound-kind" className="block text-xs font-medium text-ink">
                      {isEn ? 'Type' : '互动类型'}
                    </label>
                    <select
                      id="inbound-kind"
                      name="interactionKind"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="COMMENT">{isEn ? 'Post Comment' : '帖子评论'}</option>
                      <option value="DIRECT_MESSAGE">{isEn ? 'Direct Message' : '私信留言'}</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="inbound-sender-name" className="block text-xs font-medium text-ink">
                      {isEn ? 'Buyer Name' : '买家称呼'}
                    </label>
                    <input
                      id="inbound-sender-name"
                      name="senderDisplayName"
                      required
                      placeholder="Henrik Lindqvist"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                  <div>
                    <label htmlFor="inbound-dm-hours" className="block text-xs font-medium text-ink">
                      {isEn ? 'DM Window Hours' : '私信距今小时数'}
                    </label>
                    <input
                      id="inbound-dm-hours"
                      name="dmWindowHours"
                      type="number"
                      min={0}
                      max={720}
                      defaultValue={1}
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="inbound-body-text" className="block text-xs font-medium text-ink">
                    {isEn ? 'Comment / Message Content' : '留言内容'}
                  </label>
                  <textarea
                    id="inbound-body-text"
                    name="bodyText"
                    required
                    rows={3}
                    placeholder="Can you share MOQ, FOB price and datasheet for IP65 commercial downlights?"
                    className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                  />
                </div>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Save & Triage Message' : '入库并智能分流起草'}
                </button>
              </form>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="create-rule-heading" className="text-base font-semibold text-ink">
                {isEn ? 'FAQ Auto-Reply & Keyword Triage Rules' : '常见问题自动回复与关键词分流规则'}
              </h2>
              <form method="POST" action="/api/r3/interactions" aria-labelledby="create-rule-heading" className="mt-3 space-y-3">
                <input type="hidden" name="action" value="create_rule" />
                <input type="hidden" name="returnTo" value={currentReturnTo} />
                <div>
                  <label htmlFor="rule-name" className="block text-xs font-medium text-ink">
                    {isEn ? 'Rule Name' : '规则名称'}
                  </label>
                  <input
                    id="rule-name"
                    name="ruleName"
                    required
                    placeholder={isEn ? 'e.g. FAQ Business Hours & Port' : '如：常见问题·营业时间与出货港'}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="rule-keywords" className="block text-xs font-medium text-ink">
                    {isEn ? 'Comma-Separated Keywords' : '触发关键词（逗号分隔）'}
                  </label>
                  <input
                    id="rule-keywords"
                    name="keywordPattern"
                    required
                    placeholder="business hours, loading port, warranty"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="rule-action-kind" className="block text-xs font-medium text-ink">
                      {isEn ? 'Rule Action' : '执行动作'}
                    </label>
                    <select
                      id="rule-action-kind"
                      name="actionKind"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="AUTO_REPLY_FAQ">{isEn ? 'Auto-Reply FAQ (Needs Grant)' : '常见问题自动回复（需常设授权）'}</option>
                      <option value="DRAFT_REPLY">{isEn ? 'Prepare Reply Draft Only' : '仅预填待审回复草稿'}</option>
                      <option value="FLAG_HIGH_INTENT">{isEn ? 'Flag High-Intent Lead' : '标记高意向线索'}</option>
                      <option value="HIDE_SPAM">{isEn ? 'Hide Spam / Malicious' : '自动隐藏垃圾评论'}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="rule-faq-category" className="block text-xs font-medium text-ink">
                      {isEn ? 'FAQ Category' : '常见问题分类'}
                    </label>
                    <select
                      id="rule-faq-category"
                      name="faqCategory"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="GENERAL_FAQ">{isEn ? 'General FAQ' : '通用常见问题'}</option>
                      <option value="BUSINESS_HOURS">{isEn ? 'Hours & Location' : '营业时间与厂址'}</option>
                      <option value="SHIPPING_INCOTERMS">{isEn ? 'Shipping & Ports' : '出货港口与贸易条款'}</option>
                      <option value="WARRANTY_SUPPORT">{isEn ? 'Warranty & Support' : '质保与售后说明'}</option>
                      <option value="CATALOG_ACCESS">{isEn ? 'Catalog Access' : '产品目录获取'}</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="rule-reply-template" className="block text-xs font-medium text-ink">
                    {isEn ? 'FAQ Standard Reply Template' : '常见问题标准回复模板'}
                  </label>
                  <textarea
                    id="rule-reply-template"
                    name="replyTemplate"
                    rows={2}
                    placeholder={
                      isEn
                        ? 'Required for AUTO_REPLY_FAQ: standard factual answer for this common question.'
                        : '常见问题自动回复必填：填写经核实的标准化答复文本。'
                    }
                    className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="rule-daily-cap" className="block text-xs font-medium text-ink">
                    {isEn ? 'Daily Cap (1-500)' : '每日触发上限（1-500）'}
                  </label>
                  <input
                    id="rule-daily-cap"
                    name="dailyCap"
                    type="number"
                    min={1}
                    max={500}
                    defaultValue={30}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Save Rule' : '保存分流或自动回复规则'}
                </button>
              </form>

              {data.rules.length > 0 ? (
                <ul className="mt-4 space-y-2 text-xs">
                  {data.rules.map((r) => (
                    <li key={r.id} className="space-y-1.5 rounded-[var(--radius-control)] bg-canvas px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">
                          {r.ruleName} ({r.keywordPattern})
                        </span>
                        <span className="text-ink-muted">
                          {r.actionKind} · {isEn ? `up to ${r.dailyCap}/day` : `每日上限 ${r.dailyCap} 条`}
                        </span>
                      </div>
                      {r.replyTemplate ? <p className="text-ink-muted">{r.replyTemplate}</p> : null}
                      <form method="POST" action="/api/r3/interactions">
                        <input type="hidden" name="action" value="toggle_rule" />
                        <input type="hidden" name="ruleId" value={r.id} />
                        <input type="hidden" name="enabled" value={r.enabled ? 'false' : 'true'} />
                        <input type="hidden" name="returnTo" value={currentReturnTo} />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {r.enabled ? (isEn ? 'Disable Rule' : '停用规则') : isEn ? 'Enable Rule' : '启用规则'}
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
