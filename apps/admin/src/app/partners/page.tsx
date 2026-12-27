import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { errorText, scopeLabel } from '@/app/agency/copy'
import { AppShell } from '@/components/app-shell'
import { loadMerchantAgency } from '@/server/agency-pg'
import { getDb } from '@/server/db'
import { loadR4PartnersAndExtensions, OUTSIDE_CONNECTOR_CATALOG } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function PartnersAndMultiBrandPage({ searchParams }: { searchParams?: Promise<{ error?: string }> } = {}) {
  const session = await requireSession()
  const [locale, data, agency, params] = await Promise.all([
    getLocale(),
    loadR4PartnersAndExtensions(session),
    getDb().then((db) => loadMerchantAgency(db, session)),
    searchParams,
  ])
  const isEn = locale === 'en'
  const statusLabel = (id: string, status: string): string => {
    if (status === 'PENDING') return isEn ? 'PENDING' : '待对方接受'
    if (status === 'REVOKED') return isEn ? 'REVOKED' : '已撤销'
    if (agency.withoutAccess.includes(id)) return isEn ? 'NO ACCESS (removed on Team)' : '已无访问权（已在团队中移除）'
    return isEn ? 'ACTIVE' : '已生效'
  }

  return (
    <AppShell current="/settings" title={isEn ? 'Agency access' : '代理商授权'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">
              {isEn ? 'You choose what an agency can do and can revoke it any time' : '由你决定代理商能做什么，可随时撤销'}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Agency access' : '代理商授权'}</h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/agency"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'I am an agency: my clients →' : '我是代理商：我的客户 →'}
            </Link>
            <Link
              href="/settings/data-api"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Open API & Signed Webhooks →' : '开放接口与签名 Webhook →'}
            </Link>
            <Link
              href="/settings/extensions"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Extension Capabilities →' : '扩展功能与零抽佣状态 →'}
            </Link>
          </div>
        </header>

        {params?.error ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            {errorText(params.error, isEn)}
          </p>
        ) : null}

        {agency.invites.length > 0 ? (
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Agencies asking for your approval' : '申请代运营、待你同意'}</h2>
            <ul className="mt-3 divide-y divide-line text-sm">
              {agency.invites.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p className="font-medium text-ink">
                      {i.agency_name} · {i.agency_email}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {scopeLabel(i.access_scope, isEn)} · {isEn ? 'Revenue share' : '分润'} {i.revenue_share_bps / 100}%
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {(['approve_invite', 'decline_invite'] as const).map((action) => (
                      <form key={action} method="POST" action="/api/agency">
                        <input type="hidden" name="action" value={action} />
                        <input type="hidden" name="id" value={i.id} />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
                        >
                          {action === 'approve_invite' ? (isEn ? 'Approve' : '同意') : isEn ? 'Decline' : '拒绝'}
                        </button>
                      </form>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Authorize Agency / Partner Workspace' : '授权代运营服务商（默认禁止触碰收款账户）'}</h2>
            {!data.canManagePartners ? (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn ? 'Only the owner or an admin can see and change agency access.' : '只有所有者或管理员可以查看和更改代理商授权。'}
              </p>
            ) : (
              <>
                <form method="POST" action="/api/r4/partners" className="mt-4 space-y-3">
                  <input type="hidden" name="action" value="authorize_partner" />
                  <input type="hidden" name="returnTo" value="/partners" />
                  <input
                    name="agencyName"
                    required
                    placeholder={isEn ? 'Partner agency name' : '代运营机构名称'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                  <input
                    name="agencyContactEmail"
                    type="email"
                    required
                    placeholder="ops@partner-agency.example"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                  <select
                    name="accessScope"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="OPERATE_NO_PAYOUT">{scopeLabel('OPERATE_NO_PAYOUT', isEn)}</option>
                    <option value="CONTENT_ONLY">{scopeLabel('CONTENT_ONLY', isEn)}</option>
                  </select>
                  <label className="block text-sm text-ink">
                    {isEn ? 'Agency white-label portal hostname (optional, stored on grant)' : '代理商白标门户域名（选填，登记于本条授权）'}
                    <input
                      name="whiteLabelDomain"
                      placeholder="portal.partner-agency.example"
                      autoCapitalize="none"
                      spellCheck={false}
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </label>
                  <label className="block text-sm text-ink">
                    {isEn ? 'Revenue share % of your wallet usage charges (0 to 50)' : '分润比例 %（按你的钱包用量扣费计，0 到 50）'}
                    <input
                      name="revenueSharePct"
                      type="number"
                      min={0}
                      max={50}
                      step={0.01}
                      defaultValue={0}
                      required
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </label>
                  <button
                    type="submit"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {isEn ? 'Grant Scoped Partner Access' : '签发受限代运营授权'}
                  </button>
                </form>
                <div
                  data-white-label-proxy-status="not-connected"
                  className="mt-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-ink">
                      {isEn ? 'White-label custom-domain admin proxy & TLS routing' : '白标自定义域名管理后台反向代理与 TLS 路由'}
                    </span>
                    <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">{isEn ? 'Not connected' : '未接入'}</span>
                  </div>
                  <p className="mt-1">
                    {isEn
                      ? 'The agency white-label hostname above is saved in PostgreSQL on the partner grant record. Custom CNAME reverse-proxy termination and branded admin sign-in pages are not connected; agencies sign in via the standard admin host (/agency).'
                      : '上方填写的代理商白标域名已真实写入 PostgreSQL 授权记录；但自定义 CNAME 管理台反向代理、TLS 签发与白标登录页尚未接入，代理商当前仍通过标准后台地址（/agency）登录。'}
                  </p>
                </div>
                <p className="mt-3 text-xs text-ink-muted">
                  {isEn
                    ? 'No access is given until the agency signs in with exactly this email and accepts on the Agency page (/agency). If they have no account yet, they sign up with it first. The system does not email them, so tell them. They will see the monthly usage total the share is based on. Revoking removes their access immediately.'
                    : '对方用这个邮箱登录并在“代理商工作台”（/agency）接受后才有访问权。对方还没有账号的，先用该邮箱注册。系统不会发邮件通知，请你告知对方。对方能看到作为分润基数的当月用量总额。撤销后访问权立即取消。'}
                </p>
                {data.partners.length > 0 ? (
                  <ul className="mt-4 divide-y divide-line text-sm">
                    {data.partners.map((p) => (
                      <li key={p.id} className="space-y-2.5 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <p className="font-medium text-ink">{p.agencyName}</p>
                            <p className="text-xs text-ink-muted">
                              {p.agencyContactEmail} · {scopeLabel(p.accessScope, isEn)} · {isEn ? 'Revenue share' : '分润'} {p.revenueShareBps / 100}%
                            </p>
                            <p className="mt-0.5 text-xs text-ink-muted">
                              {isEn ? 'White-label hostname:' : '已登记白标域名：'}{' '}
                              <span className="font-mono text-ink">{p.whiteLabelDomain ?? (isEn ? 'None recorded' : '未登记')}</span>
                              {p.whiteLabelDomain ? ` · ${isEn ? 'DNS proxy not connected' : 'DNS 反向代理未接入'}` : ''}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs ${p.status === 'REVOKED' ? 'bg-canvas text-ink-muted' : 'bg-ok-soft text-ok'}`}
                            >
                              {statusLabel(p.id, p.status)}
                            </span>
                            {p.status !== 'REVOKED' ? (
                              <form method="POST" action="/api/r4/partners">
                                <input type="hidden" name="action" value="revoke_partner" />
                                <input type="hidden" name="linkId" value={p.id} />
                                <input type="hidden" name="returnTo" value="/partners" />
                                <button
                                  type="submit"
                                  aria-label={isEn ? `Revoke ${p.agencyName}` : `撤销 ${p.agencyName} 的授权`}
                                  className="ui-interactive inline-flex min-h-11 whitespace-nowrap items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                                >
                                  {isEn ? 'Revoke' : '撤销授权'}
                                </button>
                              </form>
                            ) : null}
                          </div>
                        </div>
                        {p.status !== 'REVOKED' ? (
                          <form method="POST" action="/api/r4/partners" className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="action" value="update_white_label" />
                            <input type="hidden" name="linkId" value={p.id} />
                            <input type="hidden" name="returnTo" value="/partners" />
                            <input
                              name="whiteLabelDomain"
                              defaultValue={p.whiteLabelDomain ?? ''}
                              aria-label={isEn ? `White-label hostname for ${p.agencyName}` : `${p.agencyName} 的白标域名`}
                              placeholder={isEn ? 'portal.partner-agency.example (leave blank to clear)' : 'portal.partner-agency.example（留空清除）'}
                              autoCapitalize="none"
                              spellCheck={false}
                              className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                            />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Save hostname' : '保存白标域名'}
                            </button>
                          </form>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Multi-Brand Profiles' : '单租户多品牌矩阵管理'}</h2>
              <p className="mt-2 text-sm text-ink-muted">{isEn ? 'Brand profiles have their own page.' : '品牌档案在单独页面管理。'}</p>
              <Link
                href="/brands"
                className="ui-interactive mt-3 inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {isEn ? 'Manage brands →' : '管理品牌 →'}
              </Link>
            </section>

            <section data-outside-connectors-section="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-ink">{isEn ? 'Outside CRM, ERP & Workflow Connectors' : '外部 CRM、ERP 与自动化连接器'}</h2>
                <Link
                  href="/settings/data-api"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
                >
                  {isEn ? 'Configure Open API & Webhooks →' : '配置开放接口与 Webhook →'}
                </Link>
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Read-only Open API v1 (X-API-Key) and Standard Webhooks HMAC-SHA256 event subscriptions are live. Native third-party OAuth CRM/ERP connectors are not connected; bridge external systems via governed OSS Trigger.dev (Apache-2.0) or self-hosted n8n.'
                  : '只读 Open API v1（X-API-Key）与 Standard Webhooks（HMAC-SHA256）签名事件推送已真实接通。平台内置第三方 OAuth CRM/ERP 连接器尚未接入；建议使用受治理开源方案 Trigger.dev（Apache-2.0）或自托管 n8n 对接。'}
              </p>
              <div className="mt-3 grid gap-2.5">
                {OUTSIDE_CONNECTOR_CATALOG.map((item) => {
                  const liveCount =
                    item.countKind === 'open_api_keys' ? data.activeOpenApiKeysCount : item.countKind === 'webhooks' ? data.activeWebhooksCount : null
                  return (
                    <article
                      key={item.code}
                      data-connector-code={item.code}
                      data-connector-status={item.connected ? 'connected' : 'not-connected'}
                      className="rounded-[var(--radius-control)] border border-line bg-canvas p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                        {item.connected ? (
                          <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                            {liveCount !== null
                              ? isEn
                                ? `Live (${liveCount} active)`
                                : `已接通（${liveCount} 个生效中）`
                              : isEn
                                ? 'Live on Data & API'
                                : '已接通'}
                          </span>
                        ) : (
                          <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">{isEn ? 'Not connected' : '未接入'}</span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">{isEn ? item.enDesc : item.zhDesc}</p>
                    </article>
                  )
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  )
}
