import { headers } from 'next/headers'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadAgencyWorkspace, microsToAmount, statementMonth } from '@/server/agency-pg'
import { derivePublicOriginFromHeaders } from '@/server/d6-f7-operations-pg'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { card, errorText, field, primaryButton, scopeLabel, secondaryButton } from './copy'

export const dynamic = 'force-dynamic'

function Action({ action, id, label, className }: { action: string; id: string; label: string; className: string }) {
  return (
    <form method="POST" action="/api/agency">
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" className={className}>
        {label}
      </button>
    </form>
  )
}

export default async function AgencyPage({ searchParams }: { searchParams?: Promise<{ month?: string; error?: string }> }) {
  const session = await requireSession()
  const [locale, params] = await Promise.all([getLocale(), searchParams])
  const isEn = locale === 'en'
  const range = statementMonth(params?.month)
  const data = await loadAgencyWorkspace(await getDb(), session.userId, range)
  const pending = data.clients.filter((c) => c.status === 'PENDING')
  const active = data.clients.filter((c) => c.status === 'ACTIVE')
  // shown to the inviter only, so the address their own browser used will do
  const passOn = params?.error === 'admin_address_missing' ? (derivePublicOriginFromHeaders(await headers()) ?? '') : ''
  const inviteStatus = (i: (typeof data.invites)[number]): string => {
    if (i.status === 'APPROVED') return isEn ? 'Approved' : '已同意'
    if (i.status === 'DECLINED') return isEn ? 'Declined' : '已拒绝'
    if (i.signed_up) return isEn ? 'Signed up, awaiting approval' : '已注册，待同意'
    return i.status === 'SENT' ? (isEn ? 'Invitation sent' : '邀请已发送') : isEn ? 'Email failed' : '邮件发送失败'
  }

  return (
    <AppShell current="/settings" title={isEn ? 'Agency workspace' : '代理商工作台'}>
      <div className="min-w-0 space-y-6 [overflow-wrap:anywhere]">
        <header>
          <h1 className="text-2xl font-semibold text-ink">{isEn ? 'Agency workspace' : '代理商工作台'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Client workspaces that authorised your sign-in email. A client can revoke access at any time.'
              : '授权给你登录邮箱的客户工作区。客户可随时撤销。'}
          </p>
        </header>
        {params?.error ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            {errorText(params.error, isEn)}
          </p>
        ) : null}
        {passOn ? (
          <ol data-invite-pass-on="" className="list-decimal space-y-1 pl-5 text-sm text-ink">
            <li>{isEn ? `Sign up with the invited email address: ${passOn}/signup` : `用受邀邮箱注册：${passOn}/signup`}</li>
            <li>{isEn ? `Then approve or decline under ${passOn}/partners` : `注册后在 ${passOn}/partners 同意或拒绝授权`}</li>
          </ol>
        ) : null}

        {pending.length > 0 ? (
          <section className={card}>
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Waiting for your acceptance' : '待你接受的授权'}</h2>
            <ul className="mt-3 divide-y divide-line text-sm">
              {pending.map((c) => (
                <li key={c.link_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{c.company}</p>
                    <p className="text-xs text-ink-muted">
                      {scopeLabel(c.access_scope, isEn)} · {isEn ? 'Revenue share' : '分润'} {c.revenue_share_bps / 100}%
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Action action="accept" id={c.link_id} label={isEn ? 'Accept' : '接受'} className={primaryButton} />
                    <Action action="decline" id={c.link_id} label={isEn ? 'Decline' : '拒绝'} className={secondaryButton} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className={card}>
          <h2 className="text-base font-semibold text-ink">{isEn ? 'Client workspaces' : '客户工作区'}</h2>
          {active.length === 0 ? (
            <p className="mt-3 text-sm text-ink-muted">
              {isEn
                ? 'None yet. Ask the client to authorise your sign-in email on their Partners page, or invite them below.'
                : '暂无。请客户在他的“代理商”页面授权你的登录邮箱，或在下方邀请客户开户。'}
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-line text-sm">
              {active.map((c) => (
                <li key={c.link_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">
                      {c.company} <span className="font-normal text-ink-muted">({c.slug})</span>
                      {c.tenant_id === session.tenantId ? <span className="ml-2 text-xs text-brand">{isEn ? 'Open now' : '当前打开'}</span> : null}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {scopeLabel(c.access_scope, isEn)} · {isEn ? 'Site' : '网站'}{' '}
                      {c.site_status === 'LIVE'
                        ? isEn
                          ? 'live'
                          : '已上线'
                        : c.site_status === 'SUSPENDED'
                          ? isEn
                            ? 'suspended'
                            : '已暂停'
                          : isEn
                            ? 'not published'
                            : '未发布'}{' '}
                      · {isEn ? 'Revenue share' : '分润'} {c.revenue_share_bps / 100}%
                    </p>
                  </div>
                  <Action action="open" id={c.tenant_id} label={isEn ? 'Open workspace' : '进入工作区'} className={secondaryButton} />
                </li>
              ))}
            </ul>
          )}
          {data.workspaces.length > 0 ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
              <span className="text-sm text-ink-muted">{isEn ? 'Your own workspaces:' : '你自己的工作区：'}</span>
              {data.workspaces.map((w) => (
                <Action key={w.tenant_id} action="open" id={w.tenant_id} label={w.company} className={secondaryButton} />
              ))}
            </div>
          ) : null}
        </section>

        <section className={card}>
          <h2 className="text-base font-semibold text-ink">{isEn ? 'Revenue share statement' : '分润对账单'}</h2>
          <p className="mt-1 text-xs text-ink-muted">
            {isEn
              ? 'Share % × the client wallet usage charges recorded in the month (UTC), counted from when you accepted. The platform takes no commission and pays nothing out: settle with the client directly.'
              : '分润比例 × 客户钱包当月（UTC）实际用量扣费，自你接受授权起计。平台不抽佣、不代付：请与客户直接结算。'}
          </p>
          <form method="GET" action="/agency" className="mt-3 flex flex-wrap items-end gap-2">
            <label className="text-sm text-ink">
              {isEn ? 'Month' : '月份'}
              <input type="month" name="month" defaultValue={range.month} className={field} />
            </label>
            <button type="submit" className={secondaryButton}>
              {isEn ? 'Show' : '查看'}
            </button>
            <Link prefetch={false} href={`/api/agency/statement?month=${range.month}`} className={secondaryButton}>
              {isEn ? 'Export CSV' : '导出 CSV'}
            </Link>
          </form>
          {data.statement.length === 0 ? (
            <p className="mt-3 text-sm text-ink-muted">{isEn ? 'No usage charges in this month.' : '该月没有用量扣费。'}</p>
          ) : (
            <ul className="mt-3 divide-y divide-line text-sm">
              {data.statement.map((r) => (
                <li key={`${r.company}-${r.currency}`} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span className="text-ink">{r.company}</span>
                  <span className="tabular-nums text-ink-muted">
                    {r.currency} {microsToAmount(r.basis_micros)} × {r.revenue_share_bps / 100}% ={' '}
                    <strong className="text-ink">
                      {r.currency} {microsToAmount(r.share_micros)}
                    </strong>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={card}>
          <h2 className="text-base font-semibold text-ink">{isEn ? 'Invite several clients' : '批量邀请客户开户'}</h2>
          <p className="mt-1 text-xs text-ink-muted">
            {isEn
              ? 'Each owner gets an email with the signup link. They sign up, accept the agreements and approve your access themselves; nothing is opened on their behalf.'
              : '每位所有者收到一封带注册链接的邮件。由他本人注册、接受协议并同意授权；不会代客户开户。'}
          </p>
          <form method="POST" action="/api/agency" className="mt-3 space-y-3">
            <input type="hidden" name="action" value="invite_batch" />
            <label className="block text-sm text-ink">
              {isEn ? 'Your agency name' : '你的代理机构名称'}
              <input name="agencyName" required minLength={2} maxLength={160} className={field} />
            </label>
            <label className="block text-sm text-ink">
              {isEn ? 'Clients, one per line: company name, owner email (up to 20)' : '客户，每行一个：公司名称, 所有者邮箱（最多 20 行）'}
              <textarea name="clients" required rows={5} className={`${field} py-2`} placeholder="Example Co, owner@example.com" />
            </label>
            <label className="block text-sm text-ink">
              {isEn ? 'Access you are asking for' : '申请的授权范围'}
              <select name="accessScope" className={field}>
                <option value="OPERATE_NO_PAYOUT">{scopeLabel('OPERATE_NO_PAYOUT', isEn)}</option>
                <option value="CONTENT_ONLY">{scopeLabel('CONTENT_ONLY', isEn)}</option>
              </select>
            </label>
            <label className="block text-sm text-ink">
              {isEn ? 'Revenue share % (0 to 50)' : '分润比例 %（0 到 50）'}
              <input name="revenueSharePct" type="number" min={0} max={50} step={0.01} defaultValue={0} required className={field} />
            </label>
            <button type="submit" className={primaryButton}>
              {isEn ? 'Send invitations' : '发送邀请'}
            </button>
          </form>
          {data.invites.length > 0 ? (
            <ul className="mt-4 divide-y divide-line text-sm">
              {data.invites.map((i) => (
                <li key={i.client_email} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span className="min-w-0 text-ink">
                    {i.company} <span className="text-ink-muted">· {i.client_email}</span>
                  </span>
                  <span className="text-ink-muted">{inviteStatus(i)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section data-white-label-proxy-status="not-connected" className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'White-label agency portal & custom domain routing' : '代理商白标门户与自定义域名路由'}
            </h2>
            <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">{isEn ? 'Not connected' : '未接入'}</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">
            {isEn
              ? 'Client workspace owners and admins can record your target agency white-label hostname on their Agency access (/partners) grant. Custom CNAME reverse-proxy routing, automated TLS issuance, and white-label sign-in branding are not connected yet; access client workspaces from this standard Agency workspace.'
              : '客户工作区的所有者或管理员可在“代理商授权”（/partners）页面将你的目标白标域名登记到授权记录；但自定义 CNAME 管理台反向代理、自动 TLS 证书签发与白标登录品牌壳层尚未接入，请继续通过本标准代理商工作台切换进入客户工作区。'}
          </p>
        </section>
      </div>
    </AppShell>
  )
}
