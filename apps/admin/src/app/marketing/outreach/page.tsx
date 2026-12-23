import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF7OutreachWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function CompliantOutreachPage() {
  const session = await requireSession()
  const [locale, sequences] = await Promise.all([getLocale(), loadF7OutreachWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/marketing" title={isEn ? 'Compliant Outbound Sequences' : '合规主动开发与老客激活'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn ? 'Draft-First · Human First-Message Approval & Verified Country/Consent Gate' : '默认保存草稿 · 强制首封人工审批与买家国别/授权资格核验'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Compliant Outbound & Reactivation Sequences' : '合规的主动开发与老客激活序列'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'New sequences start in DRAFT with 0 enrolled contacts. Activation requires human approval of the first message and at least 1 recipient with verified country & opt-in provenance (outbound dispatch remains disabled).'
              : '新建序列一律保存为 DRAFT 草稿（0 入组、0 外发）；启用前必须完成首封邮件人工审批且存在已核实国别与明确许可的合格联系人（当前环境外部发信已关闭）。'}
          </p>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Follow-Up Sequences & Review Controls' : '跟进序列与首封人工审批门禁'}</h2>
            {sequences.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {sequences.map((seq) => (
                  <li key={seq.id} className="space-y-3 py-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium text-ink">{seq.sequenceName}</p>
                        <p className="text-xs text-ink-muted">
                          {seq.audienceSource} · {seq.stepsCount} {isEn ? 'steps' : '步触达'} · {isEn ? 'Daily cap' : '日上限'} {seq.dailySendCap} ·{' '}
                          {isEn ? 'Eligible' : '合格受众'} {seq.eligibleContactsCount} · {isEn ? 'Enrolled' : '已入组'} {seq.enrolledCount} ·{' '}
                          {isEn ? 'Dispatched' : '实际外发'} {seq.queuedDispatchCount}
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          seq.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : 'bg-canvas text-ink-muted'
                        }`}
                      >
                        {seq.status}
                        {seq.firstMessageApprovedAt ? (isEn ? ' · 1st Msg Approved' : ' · 首封已审') : isEn ? ' · Pending Review' : ' · 待审首封'}
                      </span>
                    </div>

                    <form method="POST" action="/api/r3r4/growth" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                      <input type="hidden" name="action" value="approve_sequence_first_message" />
                      <input type="hidden" name="sequenceId" value={seq.id} />
                      <input type="hidden" name="returnTo" value="/marketing/outreach" />
                      <label className="block text-xs font-medium text-ink">
                        {isEn ? 'First Message Draft (Human Review Required)' : '首封触达邮件正文（启用前须人工核验批准）'}
                        <textarea
                          name="firstMessageDraft"
                          rows={2}
                          defaultValue={seq.firstMessageDraft ?? ''}
                          placeholder={
                            isEn
                              ? 'Enter factual first-message copy with 1-click unsubscribe notice...'
                              : '填写经核实的首封跟进正文（系统自动附带一键退订页脚）...'
                          }
                          className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2 text-xs text-ink"
                        />
                      </label>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-xs text-ink">
                          <input type="checkbox" name="confirmFirstMessageApproved" value="true" className="h-4 w-4" />
                          <span>{isEn ? 'Approve first message facts & opt-in scope' : '我已核对首封事实与受众许可范围'}</span>
                        </label>
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Record Approval Receipt' : '保存首封审批回执'}
                        </button>
                      </div>
                    </form>

                    <div className="flex flex-wrap items-center gap-2">
                      {seq.status !== 'ACTIVE' ? (
                        <form method="POST" action="/api/r3r4/growth">
                          <input type="hidden" name="action" value="toggle_sequence" />
                          <input type="hidden" name="sequenceId" value={seq.id} />
                          <input type="hidden" name="status" value="ACTIVE" />
                          <input type="hidden" name="returnTo" value="/marketing/outreach" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] bg-brand px-3 text-xs font-medium text-on-brand hover:bg-brand-strong"
                          >
                            {isEn ? 'Activate Sequence (Requires Approval & Eligible Contacts)' : '申请启用序列（校验首封回执与合格受众）'}
                          </button>
                        </form>
                      ) : (
                        <form method="POST" action="/api/r3r4/growth">
                          <input type="hidden" name="action" value="toggle_sequence" />
                          <input type="hidden" name="sequenceId" value={seq.id} />
                          <input type="hidden" name="status" value="PAUSED" />
                          <input type="hidden" name="returnTo" value="/marketing/outreach" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Pause Sequence' : '暂停序列'}
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn ? 'No outreach sequences configured yet.' : '当前尚未创建跟进序列，可在右侧先保存一条合规草稿，完成首封审批后再启用。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Create Sequence Draft' : '新建合规跟进序列草稿'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_sequence" />
              <input type="hidden" name="returnTo" value="/marketing/outreach" />
              <input
                name="sequenceName"
                required
                placeholder={isEn ? 'Sequence name' : '序列名称'}
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <select
                name="audienceSource"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              >
                <option value="TRADE_SHOW_OPTIN">{isEn ? 'Trade Show Booth Opt-In Leads' : '展会已授权且国别已核实客户'}</option>
                <option value="EXISTING_BUYERS">{isEn ? 'Historical Quoted / Past Buyers' : '历史已报价且国别已核实老客'}</option>
                <option value="GATED_WHITEPAPER_LEADS">{isEn ? 'Whitepaper Opt-In Subscribers' : '白皮书主动留资且国别已核实客户'}</option>
              </select>
              <input
                name="dailySendCap"
                type="number"
                min="1"
                max="200"
                defaultValue="40"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <textarea
                name="firstMessageDraft"
                rows={3}
                placeholder={isEn ? 'Optional initial first-message draft (remains DRAFT until approved)' : '可选填写首封邮件草稿（保存后仍为 DRAFT 待审状态）'}
                className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Save as Draft (Requires Human Review)' : '保存为草稿（需首封人工审批后启用）'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
