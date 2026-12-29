import { headers } from 'next/headers'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { derivePublicOriginFromHeaders, loadF7CompliantOutreachWorkspace } from '@/server/d6-f7-operations-pg'
import { memberRole } from '@/server/member-may'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

function describeOutreachBanner(
  notice: string | null,
  errorCode: string | null,
  sentParam: string | null,
  isEn: boolean,
): { readonly tone: 'ok' | 'warn'; readonly text: string; readonly link?: { readonly href: string; readonly label: string } } | null {
  if (notice === 'outreach_dispatched') {
    const count = Number(sentParam ?? '0')
    return {
      tone: 'ok',
      text: isEn
        ? `Sequence activated and ${Number.isFinite(count) ? count : 0} country-compliant email(s) dispatched via Resend with signed 1-click unsubscribe links.`
        : `序列已启用并通过 Resend 真实外发 ${Number.isFinite(count) ? count : 0} 封附带收件人国别法定声明与签名一键退订链接的首封邮件。`,
    }
  }
  if (notice === 'mail_unconfigured') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Outbound email sender (RESEND_API_KEY) is not configured yet. Sequence was not falsely marked sent (0 dispatched).'
        : '邮件发信通道密钥（RESEND_API_KEY）尚未配置，系统拒绝虚标已发送（实际外发 0 封）。',
    }
  }
  if (notice === 'mail_send_failed') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Upstream email provider rejected or timed out on the dispatch batch (0 delivered). Please verify sender domain configuration.'
        : '上游发信服务商拒绝或请求超时（实际送达 0 封），请核对发信域授权配置后重试。',
    }
  }
  if (errorCode === 'sender_postal_address_required') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Nothing was sent: the recipient country rules require your company postal address, and none is saved yet.'
        : '本次未发送：收件人所在国的规则要求邮件带上贵公司的通信地址，目前尚未填写。',
      link: { href: '/settings/profile-brand', label: isEn ? 'Add the company address' : '填写公司地址' },
    }
  }
  if (errorCode === 'unsubscribe_public_origin_unconfigured') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Nothing was sent: a resolvable public admin domain is required to sign working 1-click unsubscribe links (localhost and test hosts are refused).'
        : '本次未发送：生成买家可访问的一键退订链接需要配置可解析的公网管理端域名（拒绝使用本地或测试域名外发）。',
    }
  }
  if (errorCode === 'all_recipients_already_sent') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Nothing was sent: every eligible recipient of this campaign has already received the first email.'
        : '本次未发送：本活动的合格收件人都已收到首封邮件。',
    }
  }
  if (errorCode === 'daily_send_cap_reached') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Nothing was sent: the daily send limit for this warmup stage is used up. Send the next batch after 24 hours.'
        : '本次未发送：当前预热档位的单日额度已用完，请在 24 小时后发送下一批。',
    }
  }
  if (errorCode === 'forbidden_viewer_mutation') {
    return {
      tone: 'warn',
      text: isEn
        ? 'You have view-only access, so nothing was changed. Ask a workspace owner or admin.'
        : '你是只读成员，本次没有做任何改动。请联系工作区的所有者或管理员。',
    }
  }
  if (errorCode && errorCode !== 'no_valid_declared_contacts') {
    return {
      tone: 'warn',
      text: isEn
        ? `Action blocked by compliance gate (${errorCode}). Verify human first-email confirmation, recipient country rules, and sender protection status.`
        : `操作被合规门禁拦截（${errorCode}），请核对首封人工确认、收件人国别准入及发信保护状态。`,
    }
  }
  return null
}

/** The four country rules a recipient can fall under. */
const REGIME_LABELS: Record<string, readonly [en: string, zh: string]> = {
  STRICT_PRIOR_OPT_IN: ['Prior opt-in required', '须事前同意'],
  B2B_OPT_OUT_CAN_SPAM: ['Opt-out allowed (CAN-SPAM)', '允许退订制（CAN-SPAM）'],
  DEFAULT_PRIOR_OPT_IN: ['Prior opt-in required by platform policy', '按平台规则须事前同意'],
  UNVERIFIED_COUNTRY: ['Country not verified', '国家未核实'],
}

/** Stored codes as a Chinese reader sees them. */
const ZH_CODES: Record<string, string> = {
  TRADE_SHOW_OPTIN: '自有展会线索',
  EXISTING_BUYERS: '自有历史老客',
  GATED_WHITEPAPER_LEADS: '官网订阅客户',
  OWN_TRADE_SHOW_LIST: '自有展会名单',
  OWN_PAST_CUSTOMERS: '自有成交老客',
  OWN_WEBSITE_SUBSCRIBERS: '官网主动订阅',
  DRAFT: '草稿',
  ACTIVE: '运行中',
  PAUSED: '已暂停',
}

export default async function CompliantOutreachPage(props?: { readonly searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession()
  const viewer = (await memberRole(session)) === 'VIEWER'
  // 只读成员：所有提交表单整个不渲染
  const ActionForm = (viewer ? () => null : 'form') as 'form'
  let requestOrigin: string | null = null
  try {
    requestOrigin = derivePublicOriginFromHeaders(await headers())
  } catch {
    requestOrigin = null
  }
  const [locale, workspace, resolvedParams] = await Promise.all([
    getLocale(),
    loadF7CompliantOutreachWorkspace(session, requestOrigin),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ])
  const isEn = locale === 'en'
  const { mailConfigured, sequences, declaredContacts, countryBreakdown, suppressedTotalCount } = workspace
  const noticeParam = typeof resolvedParams?.notice === 'string' ? resolvedParams.notice : null
  const errorParam = typeof resolvedParams?.error === 'string' ? resolvedParams.error : null
  const sentParam = typeof resolvedParams?.sent === 'string' ? resolvedParams.sent : null
  const banner = describeOutreachBanner(noticeParam, errorParam, sentParam, isEn)
  const rowCount = (value: string | string[] | undefined) => (typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : null)
  const importedRows = rowCount(resolvedParams?.outreachImported)
  const rejectedRows = rowCount(resolvedParams?.outreachRejected)

  return (
    <AppShell current="/marketing" title={isEn ? 'Compliant Outbound Sequences' : '合规主动开发与老客激活'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn
              ? 'Merchant Own-List Provenance · Per-Country Statutory Disclosures · Signed 1-Click Unsubscribe & Human 1st-Email Approval'
              : '仅限商户自有名单声明来源 · 逐国法定声明与签名一键退订 · 发信域预热/退信投诉熔断 · 首封人工确认后外发'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Compliant Outbound & Reactivation Sequences' : '合规的主动开发与老客激活序列'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Only merchant-owned lists with declared provenance are supported (no email scraping, no buyer data sales). Every email appends the recipient country statutory disclosure and a live signed 1-click unsubscribe URL, obeys domain warmup daily caps, auto-pauses on bounce (>=5%) or complaint (>=0.1%), and dispatches via Resend only after human first-email confirmation.'
              : '平台只支持导入商户自己的名单并声明来源（绝不提供邮箱抓取、绝不出售买家数据）；每封邮件自动附加收件人所在国法定合规声明与真实签名一键退订链接，受发信域预热日限额与退订/退信（>=5%）/投诉（>=0.1%）自动暂停保护，经人工确认首封邮件后方可通过 Resend 真实发送。'}
          </p>
        </header>

        {banner ? (
          <div
            role={banner.tone === 'warn' ? 'alert' : 'status'}
            className={`rounded-[var(--radius-control)] border border-line px-4 py-3 text-sm ${
              banner.tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
            }`}
          >
            {banner.text}
            {banner.link ? (
              <a href={banner.link.href} className="ml-2 inline-flex min-h-11 items-center font-medium underline">
                {banner.link.label}
              </a>
            ) : null}
          </div>
        ) : null}

        {viewer ? (
          <p data-role-note="" className="text-sm text-ink-muted">
            {isEn
              ? 'You have view-only access. A workspace owner, admin, editor, sales or finance member can change outbound sequences.'
              : '你是只读成员。主动开发序列由工作区的所有者、管理员、编辑、业务或财务成员操作。'}
          </p>
        ) : null}

        {importedRows !== null && rejectedRows !== null ? (
          <div
            role={rejectedRows > 0 ? 'alert' : 'status'}
            className={`rounded-[var(--radius-control)] border border-line px-4 py-3 text-sm ${rejectedRows > 0 ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'}`}
          >
            <p>
              {isEn ? 'Rows imported: ' : '已导入行数：'}
              <span data-outreach-imported>{importedRows}</span>
              {isEn ? ' · Rows rejected: ' : ' · 未导入行数：'}
              <span data-outreach-rejected>{rejectedRows}</span>
            </p>
            {rejectedRows > 0 ? (
              <p>
                {isEn
                  ? 'A row needs a valid e-mail address and a two-letter country code (for example DE, not Germany). Correct the rejected rows and import them again.'
                  : '每行需要有效的邮箱地址和两位国家代码（例如 DE，而不是 Germany）。请修改未导入的行后重新导入。'}
              </p>
            ) : null}
          </div>
        ) : null}

        {!mailConfigured ? (
          <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">
            {isEn
              ? 'Resend email transport (RESEND_API_KEY) is currently not configured: you can import own-list contacts, preview country statutory disclosures, and record human first-email approvals; live dispatch stays fail-closed (0 sent) until configured.'
              : '当前环境尚未配置 Resend 发信密钥（RESEND_API_KEY）：您可导入自有名单、预览逐国法定声明并完成首封邮件人工确认；在密钥就绪前发信保持失败关闭（0 虚标外发）。'}
          </div>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">
                  {isEn ? 'Sequences, Warmup Protection & First-Email Human Approval' : '主动开发序列、发信保护与首封人工确认'}
                </h2>
                <span className="rounded-full bg-canvas px-3 py-1 text-xs font-medium text-ink-muted">
                  {isEn ? 'Tenant Suppression List' : '全局退订/抑制名单'}: {suppressedTotalCount}
                </span>
              </div>

              {sequences.length > 0 ? (
                <ul className="mt-4 divide-y divide-line">
                  {sequences.map((seq) => (
                    <li key={seq.id} className="space-y-3 py-4 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <p className="font-semibold text-ink">{seq.sequenceName}</p>
                          <p className="text-xs text-ink-muted">
                            {isEn ? seq.audienceSource : (ZH_CODES[seq.audienceSource] ?? seq.audienceSource)} · {seq.stepsCount} {isEn ? 'steps' : '步触达'} ·{' '}
                            {isEn ? 'Warmup Stage' : '预热阶段'} S{seq.warmupStage} ({isEn ? 'Effective cap' : '实际日限额'} {seq.effectiveDailyCap}/
                            {isEn ? 'day' : '日'}; {isEn ? 'configured' : '设定'} {seq.dailySendCap}/{isEn ? 'day' : '日'})
                          </p>
                          <p className="text-xs text-ink-muted">
                            {isEn ? 'Country-Eligible' : '逐国核验合格'} {seq.eligibleContactsCount} · {isEn ? 'Enrolled' : '已入组'} {seq.enrolledCount} ·{' '}
                            {isEn ? 'Delivered' : '累计真实送达'} {seq.sentCount} ({isEn ? 'Last batch' : '最近批次'} {seq.queuedDispatchCount}) ·{' '}
                            {isEn ? 'Samples' : '监控样本'} {seq.sentSampleCount} · {isEn ? 'Bounces' : '退信'} {seq.bounceCount} ·{' '}
                            {isEn ? 'Complaints' : '投诉'} {seq.complaintCount} · {isEn ? 'Unsubscribed' : '退订'} {seq.unsubscribedCount}
                          </p>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            seq.protectionPausedReason
                              ? 'bg-danger-soft text-danger'
                              : seq.status === 'ACTIVE'
                                ? 'bg-ok-soft text-ok'
                                : 'bg-canvas text-ink-muted'
                          }`}
                        >
                          {isEn ? seq.status : (ZH_CODES[seq.status] ?? seq.status)}
                          {seq.firstMessageApprovedAt
                            ? isEn
                              ? ' · 1st Email Approved'
                              : ' · 首封已人工确认'
                            : isEn
                              ? ' · Needs Human Confirm'
                              : ' · 待人工确认首封'}
                        </span>
                      </div>

                      {seq.protectionPausedReason ? (
                        <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-danger-soft p-3 text-xs text-danger">
                          <p className="font-semibold">
                            {isEn ? 'Auto-Paused by Sender Protection: ' : '发信保护已自动熔断暂停：'}
                            {seq.protectionPausedReason}
                          </p>
                          <ActionForm method="POST" action="/api/r3r4/d6-f7" className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="action" value="resolve_sender_protection" />
                            <input type="hidden" name="sequenceId" value={seq.id} />
                            <input type="hidden" name="returnTo" value="/marketing/outreach" />
                            <input
                              name="resolutionNote"
                              required
                              minLength={5}
                              placeholder={isEn ? 'Remediation note (e.g. cleaned bounced addresses)' : '填写整改说明（如已剔除退信地址并核验域名）'}
                              className="min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                            />
                            <label className="flex min-h-11 items-center gap-1.5 text-xs text-ink">
                              <input type="checkbox" name="confirmProtectionResolved" value="true" required className="h-4 w-4" />
                              <span>{isEn ? 'Confirm remediated' : '确认已整改'}</span>
                            </label>
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Clear Protection Hold' : '解除发信保护熔断'}
                            </button>
                          </ActionForm>
                        </div>
                      ) : null}

                      <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                        <dl data-buyer-head className="space-y-1 text-xs text-ink [overflow-wrap:anywhere]">
                          <div>
                            <dt className="inline text-ink-muted">{isEn ? 'Subject the buyer sees: ' : '买家看到的主题：'}</dt>
                            <dd className="inline font-medium">{seq.buyerSubject}</dd>
                          </div>
                          <div>
                            <dt className="inline text-ink-muted">{isEn ? 'From: ' : '发件人：'}</dt>
                            <dd className="inline font-medium">{seq.senderName}</dd>
                          </div>
                          {seq.replyTo ? (
                            <div>
                              <dt className="inline text-ink-muted">{isEn ? 'Replies go to: ' : '回复发往：'}</dt>
                              <dd className="inline font-medium">{seq.replyTo}</dd>
                            </div>
                          ) : null}
                        </dl>
                        <ActionForm method="POST" action="/api/r3r4/d6-f7" className="space-y-2">
                          <input type="hidden" name="action" value="approve_sequence_first_message" />
                          <input type="hidden" name="sequenceId" value={seq.id} />
                          <input type="hidden" name="returnTo" value="/marketing/outreach" />
                          <label className="block w-full text-xs font-medium text-ink">
                            {isEn ? 'Subject the buyer sees' : '买家看到的邮件主题'}
                            <input
                              name="subject"
                              maxLength={180}
                              defaultValue={seq.writtenSubject}
                              placeholder={isEn ? `Empty: ${seq.senderName}` : `不填则为 ${seq.senderName}`}
                              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                            />
                          </label>
                          <label className="block text-xs font-medium text-ink">
                            {isEn
                              ? 'First Email Body (Human Confirmation Required; Editing Clears Existing Approval)'
                              : '活动首封邮件正文（须由人工核验确认；确认后若修改正文将自动清除审批并暂停）'}
                            <textarea
                              name="firstMessageDraft"
                              rows={2}
                              defaultValue={seq.draftBody}
                              placeholder={
                                isEn
                                  ? 'Enter factual first-message copy (country statutory disclosure & signed 1-click unsubscribe URL are appended automatically)...'
                                  : '填写基于真实事实的首封邮件正文（系统按收件人国别自动附加法定声明与签名一键退订链接）...'
                              }
                              className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2 text-xs font-normal text-ink"
                            />
                          </label>
                          <details className="text-xs text-ink-muted">
                            <summary className="cursor-pointer font-medium text-ink">
                              {isEn
                                ? `Preview First Email with Statutory Disclosure (${seq.previewRecipientCountry}) & Signed Unsubscribe URL`
                                : `预览附带国别法定合规声明（${seq.previewRecipientCountry}）与真实签名退订链接的首封邮件`}
                            </summary>
                            <pre className="mt-2 whitespace-pre-wrap break-all rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs text-ink">
                              {seq.firstEmailPreviewWithFooter}
                            </pre>
                          </details>
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <label className="flex min-h-11 items-center gap-2 text-xs text-ink">
                              <input type="checkbox" name="confirmFirstMessageApproved" value="true" className="h-4 w-4" />
                              <span>
                                {isEn
                                  ? 'I confirm first-email facts, country declarations & opt-in scope'
                                  : '我已人工核对首封事实、国别法定声明与收件人许可范围'}
                              </span>
                            </label>
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Confirm & Approve First Email' : '人工确认并保存首封回执'}
                            </button>
                          </div>
                        </ActionForm>

                        {seq.firstMessageApprovedAt ? (
                          <ActionForm method="POST" action="/api/r3r4/d6-f7" className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
                            <input type="hidden" name="action" value="update_first_message_draft" />
                            <input type="hidden" name="sequenceId" value={seq.id} />
                            <input type="hidden" name="returnTo" value="/marketing/outreach" />
                            <label className="block w-full text-xs font-medium text-ink">
                              {isEn ? 'Subject the buyer sees' : '买家看到的邮件主题'}
                              <input
                                name="subject"
                                maxLength={180}
                                defaultValue={seq.writtenSubject}
                                placeholder={isEn ? `Empty: ${seq.senderName}` : `不填则为 ${seq.senderName}`}
                                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                              />
                            </label>
                            <textarea
                              name="firstMessageDraft"
                              required
                              minLength={10}
                              rows={4}
                              defaultValue={seq.draftBody}
                              aria-label={isEn ? 'First email body' : '首封邮件正文'}
                              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2 text-xs text-ink"
                            />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Revise Draft (Resets Approval)' : '修订首封草稿（需重新确认）'}
                            </button>
                          </ActionForm>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {seq.status !== 'ACTIVE' ? (
                          <ActionForm method="POST" action="/api/r3r4/d6-f7">
                            <input type="hidden" name="action" value="toggle_sequence" />
                            <input type="hidden" name="sequenceId" value={seq.id} />
                            <input type="hidden" name="status" value="ACTIVE" />
                            <input type="hidden" name="returnTo" value="/marketing/outreach" />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
                            >
                              {isEn ? 'Activate & Dispatch Approved First Email' : '启用并按预热日限额外发已确认首封邮件'}
                            </button>
                          </ActionForm>
                        ) : (
                          <>
                            <ActionForm method="POST" action="/api/r3r4/d6-f7">
                              <input type="hidden" name="action" value="send_approved_outreach" />
                              <input type="hidden" name="sequenceId" value={seq.id} />
                              <input type="hidden" name="returnTo" value="/marketing/outreach" />
                              <button
                                type="submit"
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
                              >
                                {isEn ? 'Send Next Capped Batch' : '外发下一批合规邮件'}
                              </button>
                            </ActionForm>
                            <ActionForm method="POST" action="/api/r3r4/d6-f7">
                              <input type="hidden" name="action" value="toggle_sequence" />
                              <input type="hidden" name="sequenceId" value={seq.id} />
                              <input type="hidden" name="status" value="PAUSED" />
                              <input type="hidden" name="returnTo" value="/marketing/outreach" />
                              <button
                                type="submit"
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                              >
                                {isEn ? 'Pause Sequence' : '暂停序列'}
                              </button>
                            </ActionForm>
                          </>
                        )}

                        <ActionForm method="POST" action="/api/r3r4/d6-f7" className="flex items-center gap-1.5">
                          <input type="hidden" name="action" value="update_warmup_stage" />
                          <input type="hidden" name="sequenceId" value={seq.id} />
                          <input type="hidden" name="returnTo" value="/marketing/outreach" />
                          <select
                            name="warmupStage"
                            defaultValue={String(seq.warmupStage)}
                            aria-label={isEn ? 'Domain warmup stage' : '发信域预热阶段'}
                            className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs text-ink"
                          >
                            <option value="1">{isEn ? 'Stage 1 (≤20/day)' : '阶段 1（每日不超过 20）'}</option>
                            <option value="2">{isEn ? 'Stage 2 (≤50/day)' : '阶段 2（每日不超过 50）'}</option>
                            <option value="3">{isEn ? 'Stage 3 (≤100/day)' : '阶段 3（每日不超过 100）'}</option>
                            <option value="4">{isEn ? 'Stage 4 (≤200/day)' : '阶段 4（每日不超过 200）'}</option>
                          </select>
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Set Warmup' : '更新预热档位'}
                          </button>
                        </ActionForm>

                        <ActionForm method="POST" action="/api/r3r4/d6-f7" className="flex items-center gap-1.5">
                          <input type="hidden" name="action" value="record_bounce_or_complaint" />
                          <input type="hidden" name="sequenceId" value={seq.id} />
                          <input type="hidden" name="returnTo" value="/marketing/outreach" />
                          <select
                            name="signalType"
                            aria-label={isEn ? 'Bounce or complaint signal' : '退信或投诉信号'}
                            className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs text-ink"
                          >
                            <option value="BOUNCE">{isEn ? 'Record Hard Bounce' : '登记退信'}</option>
                            <option value="COMPLAINT">{isEn ? 'Record Abuse Complaint' : '登记投诉'}</option>
                          </select>
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Log Signal' : '记录信号'}
                          </button>
                        </ActionForm>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-4 text-sm text-ink-muted">
                  {isEn
                    ? 'No outreach sequences configured yet. Import your own declared contact list and save a sequence draft on the right.'
                    : '当前尚未创建主动开发序列；请先导入声明合法来源的自有名单，并在右侧保存序列草稿、完成首封人工确认后启用。'}
                </p>
              )}
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">
                {isEn ? 'Per-Country Compliance Matrix & Required Statutory Disclosures' : '逐国发送准入规则与必带法定声明矩阵'}
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Strict prior-opt-in jurisdictions (GDPR / UK-GDPR / CASL / PDPA: DE, FR, GB, CA, SG, JP, VN, etc.) block non-opt-in contacts; US CAN-SPAM requires verified country, clear commercial sender identity, physical postal address, and 1-click opt-out.'
                  : '严格事前许可国家（欧盟 GDPR / 英国 / 加拿大 CASL / 新加坡及东南亚 PDPA 等）自动拦截无明确 opt-in 联系人；美国 CAN-SPAM 要求核实国别、商业发件主体身份、实体通信地址及一键退订声明。'}
              </p>
              {countryBreakdown.length > 0 ? (
                <ul className="mt-4 divide-y divide-line text-xs">
                  {countryBreakdown.map((row) => (
                    <li key={row.country} className="space-y-1 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {!isEn && row.country === 'Unknown' ? '未知' : row.country} · {REGIME_LABELS[row.regime]?.[isEn ? 0 : 1] ?? row.regime}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-ok-soft px-2.5 py-0.5 font-medium text-ok">
                            {isEn ? 'Sendable' : '可发'}: {row.eligibleCount}
                          </span>
                          <span className="rounded-full bg-warn-soft px-2.5 py-0.5 font-medium text-warn">
                            {isEn ? 'Blocked by Rule' : '被国别规则拦截'}: {row.blockedCount}
                          </span>
                          <span className="rounded-full bg-canvas px-2.5 py-0.5 text-ink-muted">
                            {isEn ? 'Suppressed' : '已退订抑制'}: {row.suppressedCount}
                          </span>
                        </div>
                      </div>
                      <p className="text-ink-muted">
                        {!isEn && row.regime === 'UNVERIFIED_COUNTRY' ? '从原始记录核实收件人的两位国家代码之前，不会发送。' : row.requiredDeclaration}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-ink-muted">
                  {isEn
                    ? 'Import declared contacts or capture verified booth leads to see per-country compliance breakdown.'
                    : '导入自有名单或录入已核实国别的展会线索后，此处自动展示逐国准入统计与必带法定声明。'}
                </p>
              )}
            </section>
          </div>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">
                {isEn ? 'Import Merchant Own List with Source Declaration' : '导入商户自有名单并声明合法来源'}
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Platform policy: no email scraping tools and no third-party buyer data sales. Scraped or purchased lists are rejected.'
                  : '合规红线：只接受商户自有客户/订阅者/展会名单，严禁抓取或购买第三方买家数据。'}
              </p>
              <ActionForm method="POST" action="/api/r3r4/d6-f7" encType="multipart/form-data" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="import_declared_contacts" />
                <input type="hidden" name="returnTo" value="/marketing/outreach" />
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Declared Own-List Provenance' : '自有名单合法来源类型'}</span>
                  <select
                    name="declaredSource"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  >
                    <option value="OWN_TRADE_SHOW_LIST">{isEn ? 'Own Exhibition / Booth Contact List' : '商户自有参展签到/名片名单'}</option>
                    <option value="OWN_PAST_CUSTOMERS">{isEn ? 'Own Historical Quoted / Invoiced Buyers' : '商户自有历史报价/成交老客户'}</option>
                    <option value="OWN_WEBSITE_SUBSCRIBERS">{isEn ? 'Own Website Opt-In Subscribers' : '商户官网主动留资订阅名单'}</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Provenance Statement (Required, >= 5 chars)' : '名单来源书面声明（必填，至少 5 个字符）'}</span>
                  <input
                    name="sourceStatement"
                    required
                    minLength={5}
                    placeholder={isEn ? 'e.g. 2025 ERP invoiced valve customers & signed booth cards' : '例如：2025 年度本公司 ERP 已成交老客户导出'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Consent Level Recorded on List' : '名单授权级别确认'}</span>
                  {/* consent is never preselected: a list counts as opted in only when the merchant says so */}
                  <select
                    name="explicitOptIn"
                    defaultValue="false"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  >
                    <option value="true">
                      {isEn ? 'Explicit outreach opt-in recorded (GDPR / CASL / PDPA eligible)' : '已取得明确邮件接收授权（可发 GDPR/PDPA 等严格国家）'}
                    </option>
                    <option value="false">
                      {isEn
                        ? 'B2B commercial contact without prior opt-in (blocked in GDPR/PDPA countries)'
                        : '无事前 opt-in 的自有 B2B 名单（严格许可国将自动拦截）'}
                    </option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Upload Own CSV File (optional)' : '上传自有 CSV 名单文件（可选）'}</span>
                  <input
                    type="file"
                    name="contactsFile"
                    accept=".csv,.txt"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-normal text-ink"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Contacts (email, name, company, ISO-2 country)' : '联系人明细（邮箱, 姓名, 公司, 二位国家码 ISO-2）'}</span>
                  <textarea
                    name="contactsText"
                    rows={3}
                    placeholder="claire@lyon-fluid.example, Claire Dubois, Lyon Fluid SAS, FR"
                    className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2.5 text-xs font-normal text-ink"
                  />
                </label>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Declare Provenance & Import Own Contacts' : '提交来源声明并导入自有名单'}
                </button>
              </ActionForm>

              {declaredContacts.length > 0 ? (
                <ul className="mt-4 divide-y divide-line text-xs">
                  {declaredContacts.slice(0, 8).map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <div>
                        <p className="font-medium text-ink">
                          {c.buyerName} ({c.buyerCountry}) · {c.buyerEmailNorm}
                        </p>
                        <p className="text-ink-muted">
                          {isEn ? c.declaredSource : (ZH_CODES[c.declaredSource] ?? c.declaredSource)} ·{' '}
                          {c.explicitOptIn ? (isEn ? 'Opt-In' : '已同意接收邮件') : isEn ? 'No Prior Opt-In' : '无事前同意'} · {c.sourceStatement}
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 font-medium ${
                          c.suppressed ? 'bg-danger-soft text-danger' : c.canSendByCountryRule ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                        }`}
                      >
                        {c.suppressed ? (isEn ? 'Suppressed' : '已退订') : c.canSendByCountryRule ? (isEn ? 'Allowed' : '准入') : isEn ? 'Blocked' : '拦截'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Create Sequence Draft' : '新建合规跟进序列草稿'}</h2>
              <ActionForm method="POST" action="/api/r3r4/d6-f7" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="create_sequence" />
                <input type="hidden" name="returnTo" value="/marketing/outreach" />
                <input
                  name="sequenceName"
                  required
                  placeholder={isEn ? 'Sequence name (only you see it)' : '序列名称（仅自己可见）'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <select
                  name="audienceSource"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="TRADE_SHOW_OPTIN">{isEn ? 'Own Trade Show & Booth Leads' : '自有展会名单与展位核实线索'}</option>
                  <option value="EXISTING_BUYERS">{isEn ? 'Own Historical / Quoted Buyers' : '自有历史报价与成交老客名单'}</option>
                  <option value="GATED_WHITEPAPER_LEADS">{isEn ? 'Own Website / Whitepaper Subscribers' : '自有官网订阅与白皮书留资客户'}</option>
                </select>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{isEn ? 'Target Daily Cap' : '目标日上限'}</span>
                    <input
                      name="dailySendCap"
                      type="number"
                      min="1"
                      max="200"
                      defaultValue="40"
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{isEn ? 'Domain Warmup Stage' : '发信域预热档位'}</span>
                    <select
                      name="warmupStage"
                      defaultValue="1"
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                    >
                      <option value="1">{isEn ? 'Stage 1 (max 20/day)' : '阶段 1（每日最多 20）'}</option>
                      <option value="2">{isEn ? 'Stage 2 (max 50/day)' : '阶段 2（每日最多 50）'}</option>
                      <option value="3">{isEn ? 'Stage 3 (max 100/day)' : '阶段 3（每日最多 100）'}</option>
                      <option value="4">{isEn ? 'Stage 4 (max 200/day)' : '阶段 4（每日最多 200）'}</option>
                    </select>
                  </label>
                </div>
                <label className="block w-full text-xs font-medium text-ink">
                  {isEn ? 'Subject the buyer sees' : '买家看到的邮件主题'}
                  <input
                    name="subject"
                    maxLength={180}
                    placeholder={isEn ? 'Empty: your company name' : '不填则为公司名称'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <textarea
                  name="firstMessageDraft"
                  rows={3}
                  placeholder={
                    isEn ? 'Initial first-email draft (remains DRAFT until human approval)' : '填写首封邮件草稿（保存后仍为 DRAFT，须人工确认后方可启用）'
                  }
                  className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
                />
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Save as Draft (Requires Human Confirmation)' : '保存为草稿（需首封人工确认后启用）'}
                </button>
              </ActionForm>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Immediate Unsubscribe Suppression' : '退订即时全局抑制登记'}</h2>
              <ActionForm method="POST" action="/api/r3r4/d6-f7" className="mt-3 flex flex-wrap items-center gap-2">
                <input type="hidden" name="action" value="record_unsubscribe" />
                <input type="hidden" name="returnTo" value="/marketing/outreach" />
                <input
                  name="email"
                  type="email"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="recipient@buyer.example"
                  className="min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Suppress Email' : '立即加入退订抑制'}
                </button>
              </ActionForm>
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  )
}
