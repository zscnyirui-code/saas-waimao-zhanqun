import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function PartnersAndMultiBrandPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadR4PartnersAndExtensions(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/settings" title={isEn ? 'Agency Partners & Multi-Brand Hub' : '代理商代运营与多品牌工作台'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">
              {isEn ? 'Delegated Agency Access (Zero Payout Tampering) & Multi-Brand' : '代运营隔离授权（禁碰收款账号）与单租户多品牌矩阵'}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">
              {isEn ? 'Agency Delegation, White-Label & Multi-Brand' : '代理商协同、白标接入与多品牌档案'}
            </h1>
          </div>
          <Link
            href="/settings/extensions"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {isEn ? 'Extension Capabilities →' : '扩展功能与零抽佣状态 →'}
          </Link>
        </header>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Authorize Agency / Partner Workspace' : '授权代运营服务商（默认禁止触碰收款账户）'}</h2>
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
                <option value="OPERATE_NO_PAYOUT">
                  {isEn ? 'Site & Marketing Only (No Payout/Ownership Access)' : '建站与社媒代运营（严禁修改收款账号与所有权）'}
                </option>
                <option value="CONTENT_ONLY">{isEn ? 'Content & Catalog Drafts Only' : '仅产品资料与内容草稿协作'}</option>
              </select>
              <input
                name="whiteLabelDomain"
                placeholder={isEn ? 'Optional white-label portal domain' : '可选：代理商白标工作台域名'}
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Grant Scoped Partner Access' : '签发受限代运营授权'}
              </button>
            </form>
            <p className="mt-3 text-xs text-ink-muted">
              {isEn
                ? 'This records your authorization only. Agency sign-in and white-label domains are not available yet, and the agency is not notified.'
                : '这里只登记授权关系。代理商登录和白标域名尚未开放，系统也不会通知对方。'}
            </p>
            {data.partners.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {data.partners.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-ink">{p.agencyName}</p>
                      <p className="text-xs text-ink-muted">
                        {p.agencyContactEmail} · {p.accessScope}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs ${p.status === 'REVOKED' ? 'bg-canvas text-ink-muted' : 'bg-ok-soft text-ok'}`}>
                        {p.status}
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
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Multi-Brand Profiles' : '单租户多品牌矩阵管理'}</h2>
            <form method="POST" action="/api/r4/partners" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="add_brand" />
              <input type="hidden" name="returnTo" value="/partners" />
              <input
                name="brandName"
                required
                placeholder={isEn ? 'Sub-brand name (e.g. Northlight Architectural)' : '子品牌名称（如：诺光工程照明系列）'}
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <select name="tone" className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink">
                <option value="TECHNICAL">{isEn ? 'Technical & Engineering' : '严谨工程技术风'}</option>
                <option value="INDUSTRIAL">{isEn ? 'Industrial Manufacturing' : '重工制造实力风'}</option>
                <option value="PREMIUM">{isEn ? 'Architectural Premium' : '高端建筑设计风'}</option>
              </select>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {isEn ? 'Add Brand Profile' : '新增子品牌档案'}
              </button>
            </form>
            {data.brands.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {data.brands.map((b) => (
                  <li key={b.id} className="flex items-center justify-between py-2.5">
                    <span className="font-medium text-ink">
                      {b.brandName} ({b.brandCode})
                    </span>
                    <span className="text-xs text-ink-muted">{b.tone}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      </div>
    </AppShell>
  )
}
