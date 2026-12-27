import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { EXTENSION_CATALOG, loadR4PartnersAndExtensions, OUTSIDE_CONNECTOR_CATALOG } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function ExtensionsSettingsPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadR4PartnersAndExtensions(session)])
  const isEn = locale === 'en'
  const policyVerified = data.commissionPolicyState === 'verified'

  return (
    <AppShell current="/settings" title={isEn ? 'Regional & AI Extension Capabilities' : '高级扩展能力与平台佣金策略核验'}>
      <div className="space-y-6">
        <section
          className={`rounded-[var(--radius-card)] border p-5 ${
            policyVerified && data.commissionEnabled === false ? 'border-ok/30 bg-ok-soft/50' : 'border-warning/30 bg-warning-soft/40'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-base font-semibold text-ink">
                {isEn ? 'Trade Settlement Policy (Phase-1 Baseline: Default 0% OFF)' : '贸易货款抽佣治理（首期政策基线：默认 0% 关闭）'}
              </h1>
              <p className="mt-1 text-xs text-ink-muted">
                {!policyVerified
                  ? data.commissionPolicyState === 'missing_row'
                    ? isEn
                      ? 'Phase-1 policy defaults to 0% (Decision 94), but no persisted platform_commission_config record was found; current switch status is unverified.'
                      : '首期政策基线默认 0%（总控决定 94），但数据库尚无 platform_commission_config 配置记录，当前状态标为未核实。'
                    : isEn
                      ? 'Phase-1 policy defaults to 0% (Decision 94), but reading platform_commission_config failed; current switch status is unverified.'
                      : '首期政策基线默认 0%（总控决定 94），但读取 platform_commission_config 失败，当前状态标为未核实。'
                  : isEn
                    ? `Verified DB config: mode=${data.commissionCollectionMode}, rate=${data.commissionRateBps ?? 0} bps, advance notice=${data.commissionAdvanceNoticeDays ?? 30} days. Platform switch settings do not replace PSP settlement receipts.`
                    : `已核实数据库配置：模式=${data.commissionCollectionMode}，当前费率=${data.commissionRateBps ?? 0} bps，提前公告期=${data.commissionAdvanceNoticeDays ?? 30} 天。平台配置不等同于支付机构（PSP）实际结算或无扣费凭证。`}
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                policyVerified && data.commissionEnabled === false ? 'bg-ok-soft text-ok' : 'bg-warning-soft text-warning'
              }`}
            >
              {!policyVerified
                ? data.commissionPolicyState === 'missing_row'
                  ? isEn
                    ? 'UNVERIFIED · Missing Policy Row'
                    : '未核实 · 缺少策略记录'
                  : isEn
                    ? 'UNVERIFIED · Policy Read Failed'
                    : '未核实 · 策略读取失败'
                : data.commissionEnabled
                  ? isEn
                    ? `VERIFIED · ACTIVE (${data.commissionRateBps ?? 0} bps)`
                    : `已核实 · 已开启（${data.commissionRateBps ?? 0} bps）`
                  : isEn
                    ? 'VERIFIED · 0% Commission (OFF)'
                    : '已核实 · 已关闭（0% 抽佣）'}
            </span>
          </div>
        </section>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-lg font-semibold text-ink">{isEn ? 'Workspace Extension Modules' : '多区域通知、AI 多模态与合规扩展'}</h2>
          <p className="mt-1 text-xs text-ink-muted">
            {isEn ? 'Open an available feature directly. The others are not connected yet.' : '可用的功能可直接打开，其余尚未接入。'}
          </p>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {EXTENSION_CATALOG.map((item) => (
              <div key={item.code} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                  {item.href ? (
                    <Link href={item.href} className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium text-brand hover:underline">
                      {isEn ? 'Open' : '打开'}
                    </Link>
                  ) : (
                    <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                      {isEn ? 'Not connected' : '未接入'}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs leading-5 text-ink-muted">{isEn ? item.enDesc : item.zhDesc}</p>
              </div>
            ))}
          </div>
        </section>

        <section data-outside-connectors-section="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-ink">{isEn ? 'Outside CRM, ERP & Workflow Connectors' : '外部 CRM、ERP 与自动化连接器'}</h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Read-Only Open API v1 (X-API-Key) and Standard Webhooks HMAC-SHA256 HTTPS delivery are connected in PostgreSQL. Native third-party OAuth CRM/ERP connectors are not connected; integrate external systems via governed OSS Trigger.dev (Apache-2.0) or self-hosted n8n.'
                  : '只读 Open API v1（X-API-Key）与 Standard Webhooks（HMAC-SHA256）HTTPS 签名推送已接通 PostgreSQL。原生第三方 OAuth CRM/ERP 连接器尚未接入；建议使用受治理开源运行时 Trigger.dev（Apache-2.0）或自托管 n8n 对接。'}
              </p>
            </div>
            <Link
              href="/settings/data-api"
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
            >
              {isEn ? 'Manage API Keys & Webhooks →' : '管理开放密钥与 Webhook →'}
            </Link>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {OUTSIDE_CONNECTOR_CATALOG.map((item) => {
              const liveCount =
                item.countKind === 'open_api_keys' ? data.activeOpenApiKeysCount : item.countKind === 'webhooks' ? data.activeWebhooksCount : null
              return (
                <article
                  key={item.code}
                  data-connector-code={item.code}
                  data-connector-status={item.connected ? 'connected' : 'not-connected'}
                  className="rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                    {item.connected && item.href ? (
                      <div className="flex items-center gap-2">
                        {liveCount !== null ? (
                          <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                            {isEn ? `${liveCount} active` : `${liveCount} 个生效中`}
                          </span>
                        ) : null}
                        <Link href={item.href} className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium text-brand hover:underline">
                          {isEn ? 'Open' : '打开'}
                        </Link>
                      </div>
                    ) : (
                      <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                        {isEn ? 'Not connected' : '未接入'}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-5 text-ink-muted">{isEn ? item.enDesc : item.zhDesc}</p>
                </article>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}
