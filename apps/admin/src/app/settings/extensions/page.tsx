import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { EXTENSION_CATALOG, loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function ExtensionsSettingsPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadR4PartnersAndExtensions(session)])
  const isEn = locale === 'en'
  const policyVerified = data.commissionPolicyState === 'verified'
  const extVerified = data.extensionsReadState === 'verified'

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
                    ? `VERIFIED · ENABLED (${data.commissionRateBps ?? 0} bps)`
                    : `已核实 · 已开启（${data.commissionRateBps ?? 0} bps）`
                  : isEn
                    ? 'VERIFIED · 0% Commission (OFF)'
                    : '已核实 · 已关闭（0% 抽佣）'}
            </span>
          </div>
        </section>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-lg font-semibold text-ink">{isEn ? 'Workspace Extension Modules' : '多区域通知、AI 多模态与合规扩展开关'}</h2>
          {!extVerified ? (
            <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-warning-soft px-3 py-2 text-xs font-medium text-warning">
              {isEn
                ? 'Extension capability states could not be verified from the database. Controls are locked to prevent overwriting unknown states.'
                : '未能从数据库核实当前租户的扩展启用状态；已锁定开关按钮以防凭默认假状态误改。'}
            </p>
          ) : null}
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {EXTENSION_CATALOG.map((item) => {
              const isEnabled = extVerified ? Boolean(data.enabledMap[item.code]) : false
              return (
                <div key={item.code} className="flex flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          !extVerified ? 'bg-warning-soft text-warning' : isEnabled ? 'bg-ok-soft text-ok' : 'bg-surface text-ink-muted'
                        }`}
                      >
                        {!extVerified ? (isEn ? 'Unknown' : '未核实') : isEnabled ? (isEn ? 'Enabled' : '已启用') : isEn ? 'Off' : '未启用'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-ink-muted">{isEn ? item.enDesc : item.zhDesc}</p>
                  </div>
                  {extVerified ? (
                    <form method="POST" action="/api/r4/partners">
                      <input type="hidden" name="action" value="toggle_extension" />
                      <input type="hidden" name="capabilityCode" value={item.code} />
                      <input type="hidden" name="nextEnabled" value={isEnabled ? 'false' : 'true'} />
                      <input type="hidden" name="returnTo" value="/settings/extensions" />
                      <button
                        type="submit"
                        className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                      >
                        {isEnabled ? (isEn ? 'Disable Capability' : '停用该扩展') : isEn ? 'Enable Capability' : '启用该扩展'}
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      disabled
                      aria-disabled="true"
                      className="inline-flex min-h-11 w-full cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted opacity-60"
                    >
                      {isEn ? 'State Unverified (Locked)' : '状态未核实（禁止修改）'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}
