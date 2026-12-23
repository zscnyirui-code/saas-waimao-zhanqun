import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { EXTENSION_CATALOG, loadR4PartnersAndExtensions } from '@/server/r4-partner-extensions-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function ExtensionsSettingsPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadR4PartnersAndExtensions(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/settings" title={isEn ? 'Regional & AI Extension Capabilities' : '高级扩展能力与零抽佣策略状态'}>
      <div className="space-y-6">
        <section className="rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-base font-semibold text-ink">
                {isEn ? 'Non-Custodial Trade Settlement Policy: 0% Platform Commission Active' : '平台贸易货款抽佣总开关：当前严格关闭（0% 抽佣 · 平台不碰钱）'}
              </h1>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Per Decision 94, platform trade commission support is disabled by default (0 bps). All buyer payments settle straight into your own PSP account.'
                  : '严格执行总控决定 94：平台佣金引擎默认关闭（当前费率 0 bps），海外买家货款 100% 直达商户自有支付机构账户。'}
              </p>
            </div>
            <span className="rounded-full bg-ok-soft px-3 py-1 text-xs font-semibold text-ok">
              {!data.commissionPolicyReadable
                ? isEn
                  ? 'Policy Unreadable · Status Unknown'
                  : '佣金策略不可读 · 状态未知'
                : data.commissionEnabled
                  ? `${data.commissionRateBps} bps`
                  : isEn
                    ? '0% Commission (OFF)'
                    : '默认关闭 · 0% 抽佣'}
            </span>
          </div>
        </section>

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-lg font-semibold text-ink">{isEn ? 'Workspace Extension Modules' : '多区域通知、AI 多模态与合规扩展开关'}</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {EXTENSION_CATALOG.map((item) => {
              const isEnabled = Boolean(data.enabledMap[item.code])
              return (
                <div key={item.code} className="flex flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">{isEn ? item.enName : item.zhName}</span>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${isEnabled ? 'bg-ok-soft text-ok' : 'bg-surface text-ink-muted'}`}>
                        {isEnabled ? (isEn ? 'Enabled' : '已启用') : isEn ? 'Off' : '未启用'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-ink-muted">{isEn ? item.enDesc : item.zhDesc}</p>
                  </div>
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
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}
