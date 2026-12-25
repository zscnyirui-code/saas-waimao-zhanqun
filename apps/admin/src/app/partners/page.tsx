import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { errorText, scopeLabel } from '@/app/agency/copy'
import { AppShell } from '@/components/app-shell'
import { loadMerchantAgency } from '@/server/agency-pg'
import { getDb } from '@/server/db'
import { loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'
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
                <p className="mt-3 text-xs text-ink-muted">
                  {isEn
                    ? 'No access is given until the agency signs in with exactly this email and accepts on the Agency page (/agency). If they have no account yet, they sign up with it first. The system does not email them, so tell them. They will see the monthly usage total the share is based on. Revoking removes their access immediately.'
                    : '对方用这个邮箱登录并在“代理商工作台”（/agency）接受后才有访问权。对方还没有账号的，先用该邮箱注册。系统不会发邮件通知，请你告知对方。对方能看到作为分润基数的当月用量总额。撤销后访问权立即取消。'}
                </p>
                {data.partners.length > 0 ? (
                  <ul className="mt-4 divide-y divide-line text-sm">
                    {data.partners.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          <p className="font-medium text-ink">{p.agencyName}</p>
                          <p className="text-xs text-ink-muted">
                            {p.agencyContactEmail} · {scopeLabel(p.accessScope, isEn)} · {isEn ? 'Revenue share' : '分润'} {p.revenueShareBps / 100}%
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className={`rounded-full px-2.5 py-0.5 text-xs ${p.status === 'REVOKED' ? 'bg-canvas text-ink-muted' : 'bg-ok-soft text-ok'}`}>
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
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </section>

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
        </div>
      </div>
    </AppShell>
  )
}
