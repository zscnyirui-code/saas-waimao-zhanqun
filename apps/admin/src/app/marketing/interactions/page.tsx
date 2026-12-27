import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import {
  AGGREGATOR_SUPPORTED_PLATFORMS,
  ALLOWED_DM_WINDOW_NOTE,
  EXPIRED_DM_WINDOW_NOTE,
  type F5InboxFilter,
  HELD_CLAIM_NOTE_PREFIX,
  HELD_LINK_NOTE_PREFIX,
  HELD_SCHEME_NOTE_PREFIX,
  HELD_UNCHECKED_NOTE,
  KILL_SWITCH_PAUSED_NOTE,
  loadF5InteractionsWorkspace,
  parseF5InboxFilter,
  RESTRICTED_DM_POLICY_NOTE,
} from '@/server/f5-interactions-pg'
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

/** Stored codes and server notes, in the viewer's language; anything unknown is shown as stored. */
const LABELS: Readonly<Record<string, readonly [en: string, zh: string]>> = {
  LINKEDIN: ['LinkedIn', 'LinkedIn'],
  FACEBOOK: ['Facebook', 'Facebook'],
  INSTAGRAM: ['Instagram', 'Instagram'],
  YOUTUBE: ['YouTube', 'YouTube'],
  TIKTOK: ['TikTok', 'TikTok'],
  X: ['X', 'X'],
  HIGH_INTENT: ['High intent', '高意向'],
  QUESTION: ['Question', '一般提问'],
  GENERAL: ['General', '普通互动'],
  SPAM: ['Spam', '垃圾内容'],
  UNREAD: ['Unread', '未读'],
  DRAFTED: ['Draft awaiting confirmation', '草稿待确认'],
  APPROVED: ['Approved', '已批准'],
  REPLIED: ['Replied', '已回复'],
  CONVERTED_INQUIRY: ['Converted to inquiry', '已转询盘'],
  HIDDEN: ['Hidden', '已隐藏'],
  AUTO_REPLY_FAQ: ['Auto-reply FAQ', '常见问题自动回复'],
  DRAFT_REPLY: ['Prepare reply draft', '预填回复草稿'],
  FLAG_HIGH_INTENT: ['Flag high-intent lead', '标记高意向线索'],
  HIDE_SPAM: ['Hide spam', '隐藏垃圾内容'],
  [RESTRICTED_DM_POLICY_NOTE]: ['Platform DM automation restricted: held as draft for human confirmation', '该平台限制私信自动化：留作草稿等待人工确认'],
  [EXPIRED_DM_WINDOW_NOTE]: [
    'Outside 24h customer-initiated DM window: held as draft for human confirmation',
    '已超出买家发起后的 24 小时私信窗口：留作草稿等待人工确认',
  ],
  [ALLOWED_DM_WINDOW_NOTE]: ['Within 24h customer-initiated DM window: FAQ auto-reply queued', '在买家发起后的 24 小时私信窗口内：常见问题自动回复已入队'],
  [KILL_SWITCH_PAUSED_NOTE]: ['Automation paused via kill-switch: held as draft for human confirmation', '自动化已被停止开关暂停：留作草稿等待人工确认'],
  'Built-in spam filter: crypto giveaway or airdrop scam': ['Built-in spam filter: crypto giveaway or airdrop scam', '内置过滤：加密货币赠送或空投诈骗'],
  'Built-in malicious filter: credential phishing or unsafe link': [
    'Built-in malicious filter: credential phishing or unsafe link',
    '内置过滤：账号钓鱼或不安全链接',
  ],
  'Built-in spam filter: unsolicited promotional bot spam': ['Built-in spam filter: unsolicited promotional bot spam', '内置过滤：机器人推广垃圾信息'],
  'Manually flagged and hidden by merchant': ['Manually flagged and hidden by merchant', '商户手动标记并隐藏'],
}

function label(value: string, isEn: boolean): string {
  if ([HELD_CLAIM_NOTE_PREFIX, HELD_LINK_NOTE_PREFIX, HELD_SCHEME_NOTE_PREFIX].some((prefix) => value.startsWith(prefix))) return heldReplyText(value, isEn)
  if (value === HELD_UNCHECKED_NOTE)
    return isEn
      ? 'Not sent automatically. We could not check this reply against your confirmed facts. Please read it before you send it.'
      : '没有自动回复。系统暂时无法把这条回复和你确认过的事实核对，请看过后再发送。'
  const rulePrefix = 'Matched spam filter rule: '
  if (!isEn && value.startsWith(rulePrefix)) return `命中垃圾过滤规则：${value.slice(rulePrefix.length)}`
  return LABELS[value]?.[isEn ? 0 : 1] ?? cleanDisplayNote(value)
}

function heldReplyText(note: string, isEn: boolean): string {
  return note
    .split('\n')
    .map((line) => {
      if (line.startsWith(HELD_LINK_NOTE_PREFIX)) {
        const links = line.slice(HELD_LINK_NOTE_PREFIX.length)
        return isEn
          ? `Not sent automatically. This link goes to a website that is not yours: ${links}. Remove it, or use a page on your own site.`
          : `没有自动回复。这个链接指向的不是你自己的网站：${links}。请删掉它，或改用你自己网站上的页面。`
      }
      if (line.startsWith(HELD_SCHEME_NOTE_PREFIX)) {
        const links = line.slice(HELD_SCHEME_NOTE_PREFIX.length)
        return isEn
          ? `Not sent automatically. This link is not allowed: ${links}. Only http, https, mailto and tel links can be sent.`
          : `没有自动回复。这个链接不允许发送：${links}。只能使用 http、https、mailto 和 tel 链接。`
      }
      const words = line.slice(HELD_CLAIM_NOTE_PREFIX.length)
      return isEn
        ? `Not sent automatically. Nothing you have confirmed backs this wording: “${words}”. Rewrite the reply without it. A product claim, figure or certificate can stay if you first confirm a fact that says the same thing.`
        : `没有自动回复。这些说法没有你确认过的事实支撑：“${words}”。请改掉这些话；如果是产品功效、数字或认证，也可以先确认一条写明同样内容的事实。`
    })
    .join(' ')
}

function firstString(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return String(val[0] ?? '').trim()
  return String(val ?? '').trim()
}

function formatErrorMessage(code: string, isEn: boolean): string | null {
  if (!code) return null
  const map: Record<string, { readonly en: string; readonly zh: string }> = {
    unsupported_aggregator_platform: {
      en: `Unsupported social platform. Unified inbox only aggregates: ${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}.`,
      zh: `不支持该社媒平台。统一收件箱仅支持聚合商覆盖的渠道：${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}。`,
    },
    youtube_dm_not_supported: {
      en: 'YouTube does not support Direct Messages. Please choose Post Comment for YouTube interactions.',
      zh: 'YouTube 不支持私信（Direct Message）能力，YouTube 渠道请仅选择帖子评论。',
    },
    invalid_buyer_email: {
      en: 'Please enter a valid buyer work email address (or leave it blank) before converting to an inquiry.',
      zh: '请输入有效的买家邮箱地址（或留空）后再转为正式询盘。',
    },
    already_converted: {
      en: 'This social interaction has already been converted into an inquiry.',
      zh: '该条社媒互动已转为正式询盘，无需重复转换。',
    },
    cannot_convert_spam: {
      en: 'Hidden or spam items cannot be converted into inquiries until restored.',
      zh: '已标记为垃圾或隐藏的互动无法直接转询盘，如属误判请先解除隐藏。',
    },
    empty_reply_draft: {
      en: 'Reply content cannot be empty. Generate or enter a reply draft before confirming.',
      zh: '回复草稿内容不能为空，请先生成或输入回复内容后再确认批准。',
    },
    reply_template_required: {
      en: 'FAQ Auto-Reply rules require a standard reply template (2-2000 characters).',
      zh: '常见问题自动回复（AUTO_REPLY_FAQ）规则必须填写标准化回复模板（2-2000 字）。',
    },
    invalid_rule_input: {
      en: 'Please provide both a valid rule name and comma-separated trigger keywords.',
      zh: '请填写有效的规则名称以及逗号分隔的触发关键词。',
    },
    invalid_daily_cap: {
      en: 'Daily trigger cap must be an integer between 1 and 500.',
      zh: '每日触发上限必须为 1 至 500 之间的整数。',
    },
    forbidden_autoreply_grant_role: {
      en: 'Only Owner or Admin members with standing-authorization permission can change FAQ Auto-Reply authorization.',
      zh: '仅具备常设授权权限的店主（OWNER）或管理员（ADMIN）可变更常见问题自动回复授权。',
    },
    forbidden_role: {
      en: 'Your current workspace role has read-only access to the social engagement inbox.',
      zh: '您当前的角色对社媒互动收件箱仅有只读查看权限。',
    },
  }
  const entry = map[code]
  if (entry) return isEn ? entry.en : entry.zh
  return isEn ? `Action could not be completed (${code}). Please review your input and try again.` : `操作未能完成（${code}），请核对输入内容后重试。`
}

export default async function SocialInteractionsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const [session, locale, resolvedParams] = await Promise.all([requireSession(), getLocale(), searchParams ?? Promise.resolve(undefined)])
  const isEn = locale === 'en'
  const parsed = parseF5InboxFilter(resolvedParams)
  const data = await loadF5InteractionsWorkspace(session, parsed.filter)
  const currentReturnTo = buildInboxHref(data.filter)
  const errorBannerText = formatErrorMessage(firstString(resolvedParams?.error), isEn)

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
                ? 'Aggregates comments and direct messages strictly for aggregator-supported platforms (LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X). AI drafts cite ACTIVE products and confirmed facts only; human-confirmed or standing-grant FAQ replies queue as APPROVED without fabricating outbound delivery receipts.'
                : '严格按社媒聚合商支持范围汇总评论与私信（LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X）。AI 回复建议仅引用已上架产品与已确认事实，人工编辑确认或常设授权常见问题回复仅入队存档（无真实外部投递回执绝不虚标已送达）。'}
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

        {errorBannerText ? (
          <div role="alert" className="rounded-[var(--radius-card)] border border-line-strong bg-canvas px-4 py-3 text-sm font-medium text-ink">
            {errorBannerText}
          </div>
        ) : null}

        {parsed.errorCode === 'unsupported_aggregator_platform' ? (
          <div role="status" className="rounded-[var(--radius-card)] border border-line-strong bg-canvas px-4 py-3 text-xs text-ink">
            {isEn
              ? `Unsupported platform filter ignored. Unified inbox only supports aggregator platforms: ${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}.`
              : `已忽略不受聚合商支持的平台筛选条件。统一收件箱仅支持：${AGGREGATOR_SUPPORTED_PLATFORMS.join(', ')}。`}
          </div>
        ) : null}

        {data.automationPausedBy ? (
          <div role="status" className="rounded-[var(--radius-card)] border border-line-strong bg-canvas px-4 py-3 text-xs text-ink">
            {isEn
              ? `Global automation kill-switch is currently PAUSED (${data.automationPausedBy}). FAQ auto-replies are held as DRAFTED for human confirmation until resumed.`
              : `全局自动化停止开关当前处于暂停状态（${data.automationPausedBy}），常见问题自动回复将一律留作待审草稿由人工确认。`}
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
                      {label(p, isEn)}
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
                  const needsDraftGeneration = !item.aiReplyDraft && !isHiddenOrSpam && item.status !== 'APPROVED' && item.status !== 'REPLIED'
                  return (
                    <li key={item.id} className="space-y-3 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{label(item.platform, isEn)}</span>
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
                            {label(item.intentTier, isEn)} · {label(item.status, isEn)}
                          </span>
                        </div>
                      </div>

                      <p className="text-sm text-ink">{item.bodyText}</p>

                      {item.dmPolicyNote ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                          {isEn ? 'DM / Automation Policy: ' : '私信与自动化策略说明：'}
                          {label(item.dmPolicyNote, isEn)}
                        </p>
                      ) : null}

                      {item.spamReason ? (
                        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                          {isEn ? 'Spam Filter Reason: ' : '垃圾过滤原因：'}
                          {label(item.spamReason, isEn)}
                        </p>
                      ) : null}

                      {needsDraftGeneration && data.canOperateInbox ? (
                        <form method="POST" action="/api/r3/interactions">
                          <input type="hidden" name="action" value="generate_draft" />
                          <input type="hidden" name="interactionId" value={item.id} />
                          <input type="hidden" name="returnTo" value={currentReturnTo} />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Generate AI Reply Suggestion' : '依据产品与已确认事实生成 AI 回复草稿'}
                          </button>
                        </form>
                      ) : null}

                      {item.status === 'APPROVED' || item.status === 'REPLIED' || (item.status === 'CONVERTED_INQUIRY' && item.approvedAt) ? (
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted">
                          <p className="font-medium text-ink">
                            {isEn
                              ? 'Approved Reply (Outbound aggregator egress disabled, awaiting live channel delivery receipt):'
                              : '已批准回复内容（外部社媒聚合投递未开启，待真实渠道回执后才标为已送达）：'}
                          </p>
                          <p className="mt-1 text-ink">{item.aiReplyDraft ?? ''}</p>
                        </div>
                      ) : !isHiddenOrSpam && data.canOperateInbox ? (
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
                              ? 'AI Reply Suggestion (Grounded on ACTIVE Products & Confirmed Facts, Edit & Confirm to Queue)'
                              : 'AI 回复草稿建议（仅依据已上架产品与已确认事实生成，可人工修改后确认入队）'}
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
                      ) : !isHiddenOrSpam && item.aiReplyDraft ? (
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted">
                          <p className="font-medium text-ink">{isEn ? 'AI Reply Draft (Read-Only View):' : 'AI 回复草稿（只读视图）：'}</p>
                          <p className="mt-1 text-ink">{item.aiReplyDraft}</p>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-end gap-2">
                        {item.convertedInquiryId ? (
                          <Link
                            href={`/inquiries/${item.convertedInquiryId}`}
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-ok-soft px-3.5 text-xs font-medium text-ok"
                          >
                            {isEn ? 'Converted · Open Inquiry →' : '已转正式询盘 · 查看详情 →'}
                          </Link>
                        ) : !isHiddenOrSpam && data.canOperateInbox ? (
                          <form method="POST" action="/api/r3/interactions" className="flex flex-wrap items-end gap-2">
                            <input type="hidden" name="action" value="convert_to_inquiry" />
                            <input type="hidden" name="interactionId" value={item.id} />
                            <input type="hidden" name="returnTo" value={currentReturnTo} />
                            <div>
                              <label htmlFor={`buyer-email-${item.id}`} className="block text-xs font-medium text-ink-muted">
                                {isEn ? 'Buyer Email (Optional, links CRM Contact)' : '买家邮箱（选填，自动关联客户名录）'}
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

                        {data.canOperateInbox ? (
                          isHiddenOrSpam ? (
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
                          ) : null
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
                  ? 'Scope strictly limited to enabled AUTO_REPLY_FAQ rules under daily cap when H6 kill-switch is not paused. LinkedIn & TikTok DMs prohibit automation and stay DRAFTED; YouTube supports comments only; Facebook, Instagram & X DMs only auto-queue within the 24h customer-initiated window.'
                  : '仅在全局停止开关未暂停且未超每日上限时对常见问题（AUTO_REPLY_FAQ）规则生效。LinkedIn 与 TikTok 私信一律留作草稿；YouTube 仅支持公开评论；Facebook、Instagram 与 X 私信仅在买家发起 24 小时窗口内允许自动回复。'}
              </p>
              {data.canManageAutoreplyGrant ? (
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
              ) : (
                <div className="mt-3 space-y-1.5">
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="inline-flex min-h-11 w-full cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-4 text-xs font-medium text-ink-muted opacity-70"
                  >
                    {isEn ? 'Standing Authorization Locked (Owner / Admin Required)' : '常设授权开关只读（需店主或管理员权限）'}
                  </button>
                </div>
              )}
            </section>

            {data.canOperateInbox ? (
              <>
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
                          <option value="YOUTUBE">{isEn ? 'YouTube (Comments Only)' : 'YouTube（仅公开评论）'}</option>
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
                          aria-describedby="inbound-kind-note"
                          className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                        >
                          <option value="COMMENT">{isEn ? 'Post Comment' : '帖子评论'}</option>
                          <option value="DIRECT_MESSAGE">{isEn ? 'Direct Message (Non-YouTube)' : '私信留言（YouTube 不适用）'}</option>
                        </select>
                      </div>
                    </div>
                    <p id="inbound-kind-note" className="text-xs text-ink-muted">
                      {isEn
                        ? 'Note: YouTube only supports public video/post comments and does not provide a Direct Message channel.'
                        : '提示：YouTube 平台无私信功能，仅支持公开视频与帖子评论。'}
                    </p>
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
                              {label(r.actionKind, isEn)} · {isEn ? `up to ${r.dailyCap}/day` : `每日上限 ${r.dailyCap} 条`}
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
              </>
            ) : (
              <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-xs text-ink-muted shadow-[var(--shadow-card)]">
                {isEn
                  ? 'Read-only role: inbox triage, inquiry conversion, and rule editing are disabled for your current account.'
                  : '只读角色视图：您当前的成员角色仅可查看社媒收件箱，不能执行回复审批、转询盘或编辑规则。'}
              </section>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  )
}
