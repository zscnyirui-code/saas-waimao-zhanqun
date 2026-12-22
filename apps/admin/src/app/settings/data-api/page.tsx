import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function DataExportAndOpenApiPage() {
  const session = await requireSession()
  const [locale, apiData] = await Promise.all([getLocale(), loadG6OpenApiWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/settings" title={isEn ? 'Bulk Exports, Open API & Webhooks' : '数据批量导出、开放接口与 Webhook'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn ? 'Zero Lock-In Data Portability & ERP Sync' : '全量 CSV 随时可迁出 · SHA-256 开放密钥与 HTTPS Webhook'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Bulk Data Exports, Open API & Webhooks' : '数据导出与开放接口中心'}</h1>
        </header>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-base font-semibold text-ink">{isEn ? 'One-Click CSV Bulk Export' : '业务数据一键 CSV 批量导出'}</h2>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Export inquiries and catalog SKUs directly from PostgreSQL with tenant isolation.'
              : '从当前租户真实 PostgreSQL 数据库即时流式导出询盘台账与产品目录。'}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a
              href="/api/r3r4/growth?export=inquiries"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {isEn ? 'Download Inquiries CSV' : '导出全部询盘 CSV'}
            </a>
            <a
              href="/api/r3r4/growth?export=products"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Download Products CSV' : '导出产品目录 CSV'}
            </a>
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Scoped Open API Keys' : '开放接口密钥（仅存 SHA-256 摘要）'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 flex gap-2">
              <input type="hidden" name="action" value="create_api_key" />
              <input type="hidden" name="returnTo" value="/settings/data-api" />
              <input
                name="keyLabel"
                required
                placeholder={isEn ? 'Key label (e.g. Kingdee / Odoo ERP)' : '密钥用途（如：ERP 订单同步）'}
                className="block min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Issue Key' : '签发密钥'}
              </button>
            </form>
            {apiData.keys.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {apiData.keys.map((k) => (
                  <li key={k.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <p className="font-medium text-ink">{k.keyLabel}</p>
                      <p className="font-mono text-xs text-ink-muted">{k.keyPrefix}••••••••</p>
                    </div>
                    <span className="text-xs text-ink-muted">{k.scopes.join(', ')}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'HTTPS Webhook Subscriptions' : 'Webhook 实时事件推送订阅'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 flex gap-2">
              <input type="hidden" name="action" value="create_webhook" />
              <input type="hidden" name="returnTo" value="/settings/data-api" />
              <input
                name="targetUrl"
                type="url"
                required
                placeholder="https://erp.example.com/webhooks/trade-platform"
                className="block min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Add Webhook' : '添加订阅'}
              </button>
            </form>
            {apiData.webhooks.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {apiData.webhooks.map((w) => (
                  <li key={w.id} className="py-2.5">
                    <p className="truncate font-mono text-xs text-ink">{w.targetUrl}</p>
                    <p className="mt-0.5 text-xs text-ink-muted">{w.subscribedEvents.join(' · ')}</p>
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
