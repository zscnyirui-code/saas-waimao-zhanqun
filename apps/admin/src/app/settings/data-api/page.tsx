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
            {isEn
              ? 'Role-Scoped CSV Portability · One-Time SHA-256 Keys & Controlled Webhook Dry-Run'
              : '按当前活跃角色鉴权的 CSV 导出 · 一次性明文回执密钥与本地签名干跑'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Bulk Data Exports, Open API & Webhooks' : '数据导出与开放接口中心'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Exports check live membership role on every request. API keys display a one-time plaintext receipt on issuance and authenticate Bearer requests by SHA-256 hash. External webhook egress is disabled.'
              : '每次导出实时核验成员当前数据库角色（VIEWER 禁止导出私密台账）；开放密钥仅在签发时返回一次性明文回执并按 SHA-256 校验 Bearer 请求；外部公网 Webhook 投递已禁用。'}
          </p>
        </header>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-base font-semibold text-ink">{isEn ? 'Role-Scoped CSV Bulk Export' : '按角色授权的业务数据 CSV 批量导出'}</h2>
          <div className="mt-4 flex flex-wrap gap-3">
            <a
              href="/api/r3r4/growth?export=inquiries"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {isEn ? 'Download Inquiries CSV' : '导出询盘 CSV'}
            </a>
            <a
              href="/api/r3r4/growth?export=products"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Download Products CSV' : '导出产品目录 CSV'}
            </a>
            <a
              href="/api/r3r4/growth?export=quotes"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Download Quotes CSV' : '导出报价台账 CSV'}
            </a>
            <a
              href="/api/r3r4/growth?export=trade-show-leads"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Download Trade Show Leads CSV' : '导出展会名片线索 CSV'}
            </a>
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Scoped Open API Keys (One-Time Receipt)' : '开放接口密钥（签发返回一次性明文，库内仅存 SHA-256）'}
            </h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 flex flex-wrap gap-2">
              <input type="hidden" name="action" value="create_api_key" />
              <input type="hidden" name="returnTo" value="/settings/data-api" />
              <fieldset className="flex w-full flex-wrap gap-x-4">
                <legend className="text-xs text-ink-muted">
                  {isEn ? 'Data this key can read (select at least one)' : '这把密钥可读取的数据（至少选一项）'}
                </legend>
                {(
                  [
                    ['inquiries:read', 'Inquiries', '询盘'],
                    ['products:read', 'Products', '产品'],
                    ['quotes:read', 'Quotes', '报价'],
                    ['trade_show_leads:read', 'Trade show leads', '展会线索'],
                  ] as const
                ).map(([scope, en, zh]) => (
                  <label key={scope} className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="scopes" value={scope} className="size-4" />
                    {isEn ? en : zh}
                  </label>
                ))}
              </fieldset>
              <input
                name="keyLabel"
                required
                placeholder={isEn ? 'Key label (e.g. ERP Sync)' : '密钥用途（如：ERP 订单同步）'}
                className="block min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Issue One-Time Key' : '签发一次性密钥'}
              </button>
            </form>
            {apiData.keys.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {apiData.keys.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-ink">
                        {k.keyLabel} · <span className="text-xs text-ink-muted">{k.active ? (isEn ? 'Active' : '有效') : isEn ? 'Revoked' : '已吊销'}</span>
                      </p>
                      <p className="font-mono text-xs text-ink-muted">
                        {k.keyPrefix}•••••••• · {k.scopes.join(', ')}
                      </p>
                    </div>
                    {k.active ? (
                      <form method="POST" action="/api/r3r4/growth">
                        <input type="hidden" name="action" value="revoke_api_key" />
                        <input type="hidden" name="keyId" value={k.id} />
                        <input type="hidden" name="returnTo" value="/settings/data-api" />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Revoke' : '吊销'}
                        </button>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'HTTPS Webhook Endpoints (Outbound Disabled)' : 'Webhook 订阅配置（外发已禁用 · 支持本地签名干跑）'}
            </h2>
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
                {isEn ? 'Register Config' : '登记配置'}
              </button>
            </form>
            {apiData.webhooks.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {apiData.webhooks.map((w) => (
                  <li key={w.id} className="space-y-2 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="truncate font-mono text-xs text-ink">{w.targetUrl}</p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {w.subscribedEvents.join(' · ')} ·{' '}
                          {w.deliveryVerified ? (isEn ? 'Verified' : '已验证投递') : isEn ? 'Config Only (No External Delivery)' : '仅登记配置（未外发投递）'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {w.active ? (
                          <form method="POST" action="/api/r3r4/growth">
                            <input type="hidden" name="action" value="dry_run_webhook_signature" />
                            <input type="hidden" name="webhookId" value={w.id} />
                            <input type="hidden" name="returnTo" value="/settings/data-api" />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Dry-Run Signature' : '本地签名干跑'}
                            </button>
                          </form>
                        ) : null}
                        <form method="POST" action="/api/r3r4/growth">
                          <input type="hidden" name="action" value="toggle_webhook" />
                          <input type="hidden" name="webhookId" value={w.id} />
                          <input type="hidden" name="active" value={w.active ? 'false' : 'true'} />
                          <input type="hidden" name="returnTo" value="/settings/data-api" />
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {w.active ? (isEn ? 'Disable' : '停用') : isEn ? 'Enable' : '启用'}
                          </button>
                        </form>
                      </div>
                    </div>
                    {w.lastDryRunSignature ? (
                      <p className="truncate rounded bg-canvas px-2 py-1 font-mono text-[11px] text-ink-muted">
                        Dry-run HMAC (no egress): {w.lastDryRunSignature}
                      </p>
                    ) : null}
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
