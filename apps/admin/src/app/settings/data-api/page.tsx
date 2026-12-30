import { randomUUID } from 'node:crypto'
import { cookies } from 'next/headers'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { ReaderTime } from '@/components/local-time'
import { memberRole } from '@/server/member-may'
import { DATASET_ALLOWED_ROLES, loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { OUTSIDE_CONNECTOR_CATALOG } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'
import { decodeOneTimeWebhookReceiptCookie, ONE_TIME_WEBHOOK_RECEIPT_COOKIE } from '@/server/tenant-webhooks'
import { ShownOnce } from './shown-once'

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

function describeDataApiError(code: string, isEn: boolean): string {
  switch (code) {
    case 'invalid_key_scopes':
      return isEn ? 'Select at least one read-only dataset scope before issuing a key.' : '签发密钥前请至少勾选一项只读数据集作用域。'
    case 'invalid_key_label':
      return isEn ? 'Enter a descriptive key label between 2 and 120 characters.' : '请输入 2–120 个字符的密钥用途名称。'
    case 'invalid_or_private_webhook_url':
      return isEn
        ? 'Webhook URL must be a public https:// endpoint (localhost, private IPs, and credentials in URL are rejected).'
        : 'Webhook 地址必须为公网 https:// 地址（禁止 localhost、内网 IP 或在 URL 中附带账号口令）。'
    case 'invalid_webhook_events':
      return isEn ? 'Select valid merchant webhook events.' : '请选择有效的订阅事件类型。'
    case 'no_active_subscribed_webhooks':
      return isEn ? 'No active webhook endpoint is subscribed to that event type.' : '当前没有已启用且订阅该事件类型的 Webhook 端点。'
    case 'event_not_subscribed_by_webhook':
      return isEn ? 'The selected webhook endpoint is not subscribed to that event type.' : '所选 Webhook 端点未订阅该事件类型。'
    case 'webhook_inactive':
      return isEn ? 'Enable the webhook endpoint before dispatching a test event.' : '请先启用该 Webhook 端点后再发送测试事件。'
    case 'webhook_secret_key_unavailable':
      return isEn
        ? 'The signing secret cannot be stored or read right now because encryption is not set up on the server. Nothing was changed; contact support.'
        : '服务器未配置加密密钥，暂时无法保存或读取签名密钥。本次未做任何改动，请联系客服。'
    case 'api_key_form_already_used':
      return isEn
        ? 'This form already issued its key, which is shown only once. Check the list below; submit again if you need another key.'
        : '这张表单已经签发过密钥，密钥只显示一次。请查看下面的列表；需要另一把密钥请重新提交。'
    case 'forbidden_api_key_role':
    case 'forbidden_webhook_role':
      return isEn ? 'Only OWNER and ADMIN members can manage API keys and webhooks.' : '仅所有者（OWNER）与管理员（ADMIN）可管理开放密钥与 Webhook。'
    default:
      return isEn ? `Request rejected (${code}). Please check your inputs.` : `操作未通过校验（${code}），请检查输入项。`
  }
}

export default async function DataExportAndOpenApiPage(props?: { readonly searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession()
  const role = await memberRole(session)
  // 密钥与事件推送接口只放所有者和管理员；导出按数据集白名单
  const manages = role === null || role === 'OWNER' || role === 'ADMIN'
  const [locale, apiData, cookieStore, resolvedSearch] = await Promise.all([
    getLocale(),
    loadG6OpenApiWorkspace(session),
    cookies(),
    props?.searchParams ? props.searchParams : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ])
  const isEn = locale === 'en'
  const rawError = resolvedSearch?.error
  const errorCode = typeof rawError === 'string' ? rawError.trim() : Array.isArray(rawError) ? (rawError[0] ?? '').trim() : ''

  const rawWebhookCookie = cookieStore.get(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)?.value
  const oneTimeWebhookReceipt = decodeOneTimeWebhookReceiptCookie(rawWebhookCookie, session)

  return (
    <AppShell current="/settings" title={isEn ? 'Bulk Exports, Open API & Webhooks' : '数据批量导出、开放接口与 Webhook'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn
              ? 'Role-Scoped 5-Dataset Portability · Nginx-Safe Read-Only Open API v1 & Signed HTTPS Event Webhooks'
              : '五大核心数据集按角色导出 · 兼容反向代理的只读 Open API v1 与签名 HTTPS 事件推送'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Bulk Data Exports, Open API & Webhooks' : '数据导出与开放接口中心'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Bulk exports enforce live membership RBAC across facts, products, inquiries, customers, and ledger transactions. Tenant API keys are read-only via X-API-Key. Subscribed business events deliver HMAC-SHA256 signed HTTPS POST payloads with DNS SSRF protection.'
              : '批量导出覆盖事实、产品、询盘、客户与流水五大核心数据集并实时校验成员角色；只读开放密钥支持 X-API-Key；事件订阅在询盘、收款、站点发布与报价发送时经 DNS 防内网探测校验后推送 HMAC-SHA256 签名 HTTPS 请求。'}
          </p>
        </header>

        {errorCode ? (
          <div role="alert" className="rounded-[var(--radius-control)] border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-ink">
            {describeDataApiError(errorCode, isEn)}
          </div>
        ) : null}

        {oneTimeWebhookReceipt ? (
          <ShownOnce key={oneTimeWebhookReceipt.issuedCredential} receipt={oneTimeWebhookReceipt.issuedCredential}>
            <div role="status" className="rounded-[var(--radius-card)] border border-brand bg-brand-soft/40 p-4 text-sm text-ink shadow-[var(--shadow-card)]">
              <p className="font-semibold text-brand-strong">
                {isEn ? 'Webhook Signing Secret Issued (Copy Now — Shown Once)' : 'Webhook 签名密钥已生成（仅本次显示，请立即复制保存）'}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? `Endpoint: ${oneTimeWebhookReceipt.targetUrl} · Verify incoming POST requests with X-Webhook-Timestamp and X-Webhook-Signature: sha256=HMAC_SHA256(secret, timestamp + "." + rawBody).`
                  : `目标端点：${oneTimeWebhookReceipt.targetUrl} · 请使用 X-Webhook-Timestamp 与 X-Webhook-Signature: sha256=HMAC_SHA256(secret, timestamp + "." + rawBody) 验签。`}
              </p>
              <pre className="mt-2 overflow-x-auto rounded-[var(--radius-control)] bg-surface p-3 font-mono text-xs text-ink">
                {oneTimeWebhookReceipt.issuedCredential}
              </pre>
            </div>
          </ShownOnce>
        ) : null}

        {apiData.canManage ? null : (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-sm text-ink">
            {isEn ? 'Only owners and admins can manage API keys and webhooks.' : '仅所有者与管理员可管理开放密钥与 Webhook。'}
          </p>
        )}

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
            {EXPORT_BUTTONS.filter((btn) => role === null || (DATASET_ALLOWED_ROLES[btn.dataset] as readonly string[]).includes(role)).map((btn) => (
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

        {manages ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="g6-open-api-heading" className="text-base font-semibold text-ink">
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

              {apiData.canManage ? (
                <form method="POST" action="/api/r3r4/growth" aria-labelledby="g6-open-api-heading" className="mt-4 space-y-3">
                  <input type="hidden" name="action" value="create_api_key" />
                  <input type="hidden" name="formToken" value={randomUUID()} />
                  <input type="hidden" name="returnTo" value="/settings/data-api" />
                  <fieldset className="flex w-full flex-wrap gap-x-4">
                    <legend className="text-xs text-ink-muted">
                      {isEn ? 'Read-only dataset scopes (select at least one)' : '这把只读密钥可读取的数据集作用域（至少选一项）'}
                    </legend>
                    {KEY_SCOPE_OPTIONS.map(([scope, en, zh]) => {
                      const checkboxId = `scope-${scope.replace(/[^a-z0-9]/gi, '-')}`
                      return (
                        <div key={scope} className="flex min-h-11 items-center gap-2 text-xs text-ink">
                          <input id={checkboxId} type="checkbox" name="scopes" value={scope} className="size-4" />
                          <label htmlFor={checkboxId}>{isEn ? en : zh}</label>
                        </div>
                      )
                    })}
                  </fieldset>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[200px] flex-1">
                      <label htmlFor="g6-key-label" className="block text-xs font-medium text-ink">
                        {isEn ? 'Key Label' : '密钥用途名称'}
                      </label>
                      <input
                        id="g6-key-label"
                        name="keyLabel"
                        required
                        aria-invalid="false"
                        placeholder={isEn ? 'e.g. ERP Read-Only Sync' : '如：ERP 只读同步'}
                        className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                      />
                    </div>
                    <button
                      type="submit"
                      className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {isEn ? 'Issue One-Time Key' : '签发一次性密钥'}
                    </button>
                  </div>
                </form>
              ) : null}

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
                        <p className="text-xs text-ink-muted">
                          <ReaderTime
                            value={
                              k.lastUsedAt
                                ? isEn
                                  ? `Last used ${k.lastUsedAt.slice(0, 16).replace('T', ' ')} UTC`
                                  : `最近使用：${k.lastUsedAt.slice(0, 16).replace('T', ' ')} UTC`
                                : isEn
                                  ? 'Never used'
                                  : '从未使用'
                            }
                          />
                        </p>
                      </div>
                      {k.active && apiData.canManage ? (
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

            <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="g6-webhooks-heading" className="text-base font-semibold text-ink">
                {isEn ? 'HTTPS Webhook Event Subscriptions (Live Signed Delivery)' : 'HTTPS Webhook 事件订阅（实时签名推送）'}
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Automatically pushes HMAC-SHA256 signed HTTPS POST notifications on inquiry.created, payment.received, site.published, and quote.sent with DNS SSRF protection.'
                  : '在新询盘提交、收款确认、站点发布上线与报价单签发时，自动经 DNS 安全校验后向商户 HTTPS 端点发送带 X-Webhook-Signature (sha256=...) 签名的 JSON 通知。'}
              </p>
              <p className="mt-1 text-xs text-ink-muted [overflow-wrap:anywhere]">
                {isEn ? 'Verify a request: ' : '验签方法：'}
                <code>X-Webhook-Signature = &quot;sha256=&quot; + HMAC_SHA256(secret, X-Webhook-Timestamp + &quot;.&quot; + rawBody)</code>
              </p>

              {apiData.canManage ? (
                <form method="POST" action="/api/r3r4/growth" aria-labelledby="g6-webhooks-heading" className="mt-4 space-y-3">
                  <input type="hidden" name="action" value="create_webhook" />
                  <input type="hidden" name="returnTo" value="/settings/data-api" />
                  <fieldset className="flex flex-wrap gap-x-4">
                    <legend className="text-xs text-ink-muted">{isEn ? 'Subscribed merchant events' : '要推送到商户系统的订阅事件'}</legend>
                    {WEBHOOK_EVENT_OPTIONS.map(([ev, en, zh, checkedByDefault]) => {
                      const checkboxId = `wh-event-${ev.replace(/[^a-z0-9]/gi, '-')}`
                      return (
                        <div key={ev} className="flex min-h-11 items-center gap-2 text-xs text-ink">
                          <input id={checkboxId} type="checkbox" name="subscribedEvents" value={ev} defaultChecked={checkedByDefault} className="size-4" />
                          <label htmlFor={checkboxId}>{isEn ? en : zh}</label>
                        </div>
                      )
                    })}
                  </fieldset>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[220px] flex-1">
                      <label htmlFor="g6-webhook-target-url" className="block text-xs font-medium text-ink">
                        {isEn ? 'Merchant HTTPS Endpoint URL' : '商户接收 HTTPS 地址'}
                      </label>
                      <input
                        id="g6-webhook-target-url"
                        name="targetUrl"
                        type="url"
                        required
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-invalid="false"
                        placeholder="https://erp.example.com/webhooks/trade-platform"
                        className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                      />
                    </div>
                    <button
                      type="submit"
                      className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {isEn ? 'Register Endpoint' : '登记事件订阅'}
                    </button>
                  </div>
                </form>
              ) : null}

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
                              {w.latestDeliveryStatus === 'FAILED'
                                ? isEn
                                  ? `Last delivery failed${w.latestDeliveryHttpStatus !== null ? ` (HTTP ${w.latestDeliveryHttpStatus})` : ''}`
                                  : `最近一次投递失败${w.latestDeliveryHttpStatus !== null ? `（HTTP ${w.latestDeliveryHttpStatus}）` : ''}`
                                : w.deliveryVerified
                                  ? isEn
                                    ? `Verified (HTTP ${w.lastStatusCode ?? 200})`
                                    : `已验证投递（HTTP ${w.lastStatusCode ?? 200}）`
                                  : isEn
                                    ? 'Awaiting First Delivery'
                                    : '待首次触发投递'}
                            </p>
                          </div>
                          {apiData.canManage ? (
                            <div className="flex flex-wrap items-center gap-2">
                              {w.active ? (
                                <form method="POST" action="/api/r3r4/growth">
                                  <input type="hidden" name="action" value="test_webhook" />
                                  <input type="hidden" name="webhookId" value={w.id} />
                                  <input type="hidden" name="returnTo" value="/settings/data-api" />
                                  <button
                                    type="submit"
                                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                                  >
                                    {isEn ? 'Send Live Test' : '发送实时测试'}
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
                              {(
                                [
                                  [
                                    'rotate_webhook_secret',
                                    isEn ? 'New secret' : '更换密钥',
                                    isEn ? 'The current secret stops working at once.' : '现在的签名密钥会立即失效。',
                                    isEn ? 'Replace secret' : '确认更换',
                                  ],
                                  [
                                    'delete_webhook',
                                    isEn ? 'Delete' : '删除',
                                    isEn ? 'This also removes its delivery records.' : '它的推送记录会一并删除。',
                                    isEn ? 'Delete endpoint' : '确认删除',
                                  ],
                                ] as const
                              ).map(([action, label, warning, confirm]) => (
                                <details key={action} className="text-xs text-ink">
                                  <summary className="ui-interactive inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 font-medium hover:bg-surface-hover">
                                    {label}
                                  </summary>
                                  <form method="POST" action="/api/r3r4/growth" className="mt-1 space-y-1">
                                    <input type="hidden" name="action" value={action} />
                                    <input type="hidden" name="webhookId" value={w.id} />
                                    <input type="hidden" name="returnTo" value="/settings/data-api" />
                                    <p className="text-ink-muted">{warning}</p>
                                    <button
                                      type="submit"
                                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                                    >
                                      {confirm}
                                    </button>
                                  </form>
                                </details>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        {w.lastDryRunSignature ? (
                          <p className="truncate rounded bg-canvas px-2 py-1 font-mono text-[11px] text-ink-muted">
                            X-Webhook-Signature: {w.lastDryRunSignature}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>

                  {apiData.canManage ? (
                    <form method="POST" action="/api/r3r4/growth" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                      <input type="hidden" name="action" value="enqueue_webhook_event" />
                      <input type="hidden" name="returnTo" value="/settings/data-api" />
                      <p className="text-xs font-medium text-ink">{isEn ? 'Dispatch Signed HTTPS Domain Event' : '触发签名领域事件实时 HTTPS 推送'}</p>
                      <div className="mt-2 flex flex-wrap items-end gap-2">
                        <div>
                          <label htmlFor="g6-dispatch-event-type" className="block text-[11px] text-ink-muted">
                            {isEn ? 'Event Type' : '事件类型'}
                          </label>
                          <select
                            id="g6-dispatch-event-type"
                            name="eventType"
                            defaultValue="inquiry.created"
                            aria-invalid="false"
                            className="mt-1 block min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                          >
                            {WEBHOOK_EVENT_OPTIONS.map(([ev, en, zh]) => (
                              <option key={ev} value={ev}>
                                {isEn ? en : zh}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="min-w-[180px] flex-1">
                          <label htmlFor="g6-dispatch-summary" className="block text-[11px] text-ink-muted">
                            {isEn ? 'Payload Note' : '事件备注'}
                          </label>
                          <input
                            id="g6-dispatch-summary"
                            name="eventSummary"
                            placeholder={isEn ? 'e.g. Integration verification ping' : '如：ERP 联调签名校验'}
                            className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs text-ink"
                          />
                        </div>
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Send Signed Webhook' : '立即推送签名事件'}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </>
              ) : null}

              {apiData.deliveries.length > 0 ? (
                <div className="mt-4 space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    {isEn ? 'Recent Webhook Deliveries' : '最近 Webhook 推送记录'}
                  </h3>
                  <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs">
                    {apiData.deliveries.map((d) => (
                      <li key={d.id} className="space-y-1 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-ink">
                            {d.eventType} ·{' '}
                            <span className="font-normal text-ink-muted">
                              {d.deliveryStatus}
                              {d.httpStatusCode !== null ? ` (HTTP ${d.httpStatusCode})` : ''}
                            </span>
                          </span>
                          <span className="text-[11px] text-ink-muted">
                            <ReaderTime value={`${d.createdAt.slice(0, 19).replace('T', ' ')} UTC`} />
                          </span>
                        </div>
                        <p className="truncate text-ink-muted">
                          {d.targetUrl} — {!isEn && d.payloadSummary.startsWith(`Signed ${d.eventType} `) ? `${d.eventType} 签名事件推送` : d.payloadSummary}
                          {d.responseExcerpt && !['', '{}'].includes(d.responseExcerpt.trim()) ? ` · ${d.responseExcerpt}` : ''}
                        </p>
                        {d.resendOf ? (
                          <p data-delivery-resend="" className="text-ink-muted">
                            {isEn ? `A new sending of delivery ${d.resendOf.slice(0, 8)}.` : `这是对投递 ${d.resendOf.slice(0, 8)} 的又一次发送。`}
                          </p>
                        ) : null}
                        <p className="truncate font-mono text-[11px] text-ink-muted">{d.signatureHeader}</p>
                        {d.deliveryStatus === 'FAILED' ? (
                          <p data-delivery-retry="" className="text-ink-muted">
                            <ReaderTime
                              value={
                                d.nextAttemptAt
                                  ? isEn
                                    ? `Attempts: ${d.attempts}. Sent again automatically after ${d.nextAttemptAt.slice(0, 16).replace('T', ' ')} UTC.`
                                    : `已发送 ${d.attempts} 次，${d.nextAttemptAt.slice(0, 16).replace('T', ' ')} UTC 之后自动重发。`
                                  : isEn
                                    ? `Attempts: ${d.attempts}. No further automatic attempts.`
                                    : `已发送 ${d.attempts} 次，不再自动重发。`
                              }
                            />
                          </p>
                        ) : null}
                        {d.deliveryStatus === 'FAILED' && apiData.canManage ? (
                          <form method="POST" action="/api/r3r4/growth">
                            <input type="hidden" name="action" value="retry_webhook_delivery" />
                            <input type="hidden" name="deliveryId" value={d.id} />
                            <input type="hidden" name="returnTo" value="/settings/data-api" />
                            <button
                              type="submit"
                              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                            >
                              {isEn ? 'Send again' : '重新发送'}
                            </button>
                          </form>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          </div>
        ) : (
          <p data-role-note="" className="text-sm text-ink-muted">
            {isEn ? 'Only a workspace owner or admin can manage API keys and webhooks.' : '只有工作区所有者或管理员可以管理接口密钥和 Webhook。'}
          </p>
        )}

        <section data-outside-connectors-section="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-base font-semibold text-ink">{isEn ? 'Outside CRM, ERP & Workflow Connectors' : '外部 CRM、ERP 与自动化连接器状态'}</h2>
          <p className="mt-1 text-xs text-ink-muted">
            {isEn
              ? 'Read-Only Open API v1 (X-API-Key) and Standard Webhooks HMAC-SHA256 event delivery above are live. Native third-party OAuth CRM/ERP connectors are not connected; run governed OSS Trigger.dev (Apache-2.0) jobs or self-hosted n8n workflows against these endpoints.'
              : '上方的只读 Open API v1（X-API-Key）与 Standard Webhooks（HMAC-SHA256）事件推送已真实接通；平台内置第三方 OAuth CRM/ERP 连接器尚未接入，建议使用受治理开源运行时 Trigger.dev（Apache-2.0）或自托管 n8n 对接。'}
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {OUTSIDE_CONNECTOR_CATALOG.map((item) => {
              const activeCount =
                !manages || !apiData.canManage
                  ? null
                  : item.countKind === 'open_api_keys'
                    ? apiData.keys.filter((k) => k.active).length
                    : item.countKind === 'webhooks'
                      ? apiData.webhooks.filter((w) => w.active).length
                      : null
              return (
                <article
                  key={item.code}
                  data-connector-code={item.code}
                  data-connector-status={item.connected ? 'connected' : 'not-connected'}
                  className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                    {item.connected ? (
                      <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                        {activeCount !== null
                          ? isEn
                            ? `Connected (${activeCount} active)`
                            : `已接通（${activeCount} 个生效中）`
                          : isEn
                            ? 'Connected'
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
    </AppShell>
  )
}
