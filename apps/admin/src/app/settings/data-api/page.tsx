import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const EXPORT_BUTTONS = [
  { dataset: 'facts', en: 'Download Facts CSV', zh: '导出事实账本 CSV', primary: true },
  { dataset: 'products', en: 'Download Products CSV', zh: '导出产品目录 CSV', primary: false },
  { dataset: 'inquiries', en: 'Download Inquiries CSV', zh: '导出询盘台账 CSV', primary: false },
  { dataset: 'customers', en: 'Download Customers CSV', zh: '导出客户联系人 CSV', primary: false },
  { dataset: 'ledger', en: 'Download Ledger CSV', zh: '导出流水台账 CSV', primary: false },
  { dataset: 'quotes', en: 'Download Quotes CSV', zh: '导出报价单 CSV', primary: false },
  { dataset: 'trade-show-leads', en: 'Download Trade Show Leads CSV', zh: '导出展会线索 CSV', primary: false },
] as const

const KEY_SCOPE_OPTIONS = [
  ['facts:read', 'Facts', '事实'],
  ['products:read', 'Products', '产品'],
  ['inquiries:read', 'Inquiries', '询盘'],
  ['customers:read', 'Customers', '客户'],
  ['ledger:read', 'Ledger', '流水'],
  ['quotes:read', 'Quotes', '报价'],
  ['trade_show_leads:read', 'Trade show leads', '展会线索'],
] as const

const WEBHOOK_EVENT_OPTIONS = [
  ['inquiry.created', 'New Inquiry (inquiry.created)', '新询盘（inquiry.created）', true],
  ['payment.received', 'Payment Received (payment.received)', '收款到账（payment.received）', true],
  ['site.published', 'Site Published (site.published)', '站点发布（site.published）', true],
  ['quote.sent', 'Quote Sent (quote.sent)', '报价发送（quote.sent）', false],
] as const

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
              ? 'Role-Scoped 5-Dataset Portability · Nginx-Safe Read-Only Open API v1 & Signed Event Subscriptions'
              : '五大核心数据集按角色导出 · 兼容反向代理的只读 Open API v1 与签名事件订阅'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Bulk Data Exports, Open API & Webhooks' : '数据导出与开放接口中心'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Bulk exports enforce live membership RBAC across facts, products, inquiries, customers, and ledger transactions. Tenant API keys are read-only, stored as SHA-256 hashes, and support X-API-Key behind reverse proxies.'
              : '批量导出覆盖事实、产品、询盘、客户与流水五大核心数据集并实时校验当前成员角色；租户只读开放密钥仅存 SHA-256 摘要，支持 X-API-Key 请求头穿透反向代理。'}
          </p>
        </header>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Role-Scoped CSV Bulk Export (Facts, Products, Inquiries, Customers, Ledger)' : '按角色授权的核心业务数据 CSV 批量导出'}
            </h2>
            <span className="text-xs text-ink-muted">
              {isEn
                ? 'Facts/Products: OWNER·ADMIN·EDITOR · Inquiries: +SALES · Customers: OWNER·ADMIN · Ledger/Quotes: +FINANCE'
                : '事实/产品：OWNER·ADMIN·EDITOR · 询盘：含 SALES · 客户：OWNER·ADMIN · 流水/报价：含 FINANCE'}
            </span>
          </div>
          <div className="mt-4 flex flex-wrap gap-3">
            {EXPORT_BUTTONS.map((btn) => (
              <a
                key={btn.dataset}
                href={`/api/r3r4/growth?export=${btn.dataset}`}
                className={
                  btn.primary
                    ? 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong'
                    : 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'
                }
              >
                {isEn ? btn.en : btn.zh}
              </a>
            ))}
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Read-Only Open API v1 Keys (One-Time Receipt)' : '只读开放接口密钥（Open API v1 · 一次性明文回执）'}
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              {isEn
                ? 'Pass your tenant key via X-API-Key (recommended behind Nginx/CDN proxies) or Authorization: Bearer. Write methods return 405.'
                : '建议使用 X-API-Key 请求头调用只读接口（避免反向代理剥离 Authorization 头）；一切写入方法均固定返回 405。'}
            </p>

            <pre className="mt-3 overflow-x-auto rounded-[var(--radius-control)] bg-canvas p-3 font-mono text-xs text-ink">
              {`curl -sS -H "X-API-Key: tp_live_<your_key>" \\
  https://admin.residential-agent.com/api/open/v1/products

# Supported read-only resources (?format=json default, or ?format=csv):
# /api/open/v1/{facts,products,inquiries,customers,ledger,quotes,trade-show-leads}`}
            </pre>

            <form method="POST" action="/api/r3r4/growth" className="mt-4 flex flex-wrap gap-2">
              <input type="hidden" name="action" value="create_api_key" />
              <input type="hidden" name="returnTo" value="/settings/data-api" />
              <fieldset className="flex w-full flex-wrap gap-x-4">
                <legend className="text-xs text-ink-muted">
                  {isEn ? 'Read-only dataset scopes (select at least one)' : '这把只读密钥可读取的数据集作用域（至少选一项）'}
                </legend>
                {KEY_SCOPE_OPTIONS.map(([scope, en, zh]) => (
                  <label key={scope} className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="scopes" value={scope} className="size-4" />
                    {isEn ? en : zh}
                  </label>
                ))}
              </fieldset>
              <input
                name="keyLabel"
                required
                aria-invalid="false"
                placeholder={isEn ? 'Key label (e.g. ERP Read-Only Sync)' : '密钥用途（如：ERP 只读同步）'}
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
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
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
              {isEn ? 'HTTPS Webhook Event Subscriptions & Signed Outbox' : 'HTTPS Webhook 事件订阅（新询盘、收款、发布、报价）'}
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              {isEn
                ? 'Subscribe merchant endpoints to inquiry, payment, site release, and quote events. Payloads are HMAC-SHA256 signed into the tenant delivery ledger (external egress disabled in sandbox).'
                : '订阅新询盘、收款到账、站点发布与报价发送事件；每条事件按端点专属密钥生成 HMAC-SHA256 签名并记入租户事件队列表（当前环境禁用公网直连外发）。'}
            </p>

            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_webhook" />
              <input type="hidden" name="returnTo" value="/settings/data-api" />
              <fieldset className="flex flex-wrap gap-x-4">
                <legend className="text-xs text-ink-muted">{isEn ? 'Subscribed merchant events' : '要推送到商户系统的订阅事件'}</legend>
                {WEBHOOK_EVENT_OPTIONS.map(([ev, en, zh, checkedByDefault]) => (
                  <label key={ev} className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="subscribedEvents" value={ev} defaultChecked={checkedByDefault} className="size-4" />
                    {isEn ? en : zh}
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-wrap gap-2">
                <input
                  name="targetUrl"
                  type="url"
                  required
                  aria-invalid="false"
                  placeholder="https://erp.example.com/webhooks/trade-platform"
                  className="block min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Register Endpoint' : '登记事件订阅'}
                </button>
              </div>
            </form>

            {apiData.webhooks.length > 0 ? (
              <>
                <ul className="mt-4 divide-y divide-line text-sm">
                  {apiData.webhooks.map((w) => (
                    <li key={w.id} className="space-y-2 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="truncate font-mono text-xs text-ink">{w.targetUrl}</p>
                          <p className="mt-0.5 text-xs text-ink-muted">
                            {w.subscribedEvents.join(' · ')} ·{' '}
                            {w.deliveryVerified
                              ? isEn
                                ? 'Verified'
                                : '已验证投递'
                              : isEn
                                ? 'Signed Outbox Mode (No Public Egress)'
                                : '签名队列模式（未外发投递）'}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {w.active ? (
                            <form method="POST" action="/api/r3r4/growth">
                              <input type="hidden" name="action" value="dry_run_webhook_signature" />
                              <input type="hidden" name="webhookId" value={w.id} />
                              <input type="hidden" name="returnTo" value="/settings/data-api" />
                              <button
                                type="submit"
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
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
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {w.active ? (isEn ? 'Disable' : '停用') : isEn ? 'Enable' : '启用'}
                            </button>
                          </form>
                        </div>
                      </div>
                      {w.lastDryRunSignature ? (
                        <p className="truncate rounded bg-canvas px-2 py-1 font-mono text-[11px] text-ink-muted">HMAC-SHA256: {w.lastDryRunSignature}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>

                <form method="POST" action="/api/r3r4/growth" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <input type="hidden" name="action" value="enqueue_webhook_event" />
                  <input type="hidden" name="returnTo" value="/settings/data-api" />
                  <p className="text-xs font-medium text-ink">{isEn ? 'Queue Signed Domain Event Envelope' : '生成并排入签名领域事件（按订阅路由匹配）'}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <select
                      name="eventType"
                      defaultValue="inquiry.created"
                      aria-invalid="false"
                      className="block min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                    >
                      {WEBHOOK_EVENT_OPTIONS.map(([ev, en, zh]) => (
                        <option key={ev} value={ev}>
                          {isEn ? en : zh}
                        </option>
                      ))}
                    </select>
                    <input
                      name="eventSummary"
                      placeholder={isEn ? 'Event note (e.g. Release v2 published)' : '事件摘要（如：新站点版本已上线）'}
                      className="block min-h-11 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                    />
                    <button
                      type="submit"
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {isEn ? 'Queue Signed Event' : '写入签名事件队列'}
                    </button>
                  </div>
                </form>
              </>
            ) : null}

            {apiData.deliveries.length > 0 ? (
              <div className="mt-4 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  {isEn ? 'Recent Signed Event Deliveries' : '最近已签名事件记录'}
                </h3>
                <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs">
                  {apiData.deliveries.map((d) => (
                    <li key={d.id} className="space-y-1 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {d.eventType} · <span className="font-normal text-ink-muted">{d.deliveryStatus}</span>
                        </span>
                        <span className="text-[11px] text-ink-muted">{d.createdAt.slice(0, 19).replace('T', ' ')} UTC</span>
                      </div>
                      <p className="truncate text-ink-muted">
                        {d.targetUrl} — {d.payloadSummary}
                      </p>
                      <p className="truncate font-mono text-[11px] text-ink-muted">{d.signatureHeader}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </AppShell>
  )
}
