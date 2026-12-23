const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'

export const dynamic = 'force-dynamic'

async function loadCommissionPolicy() {
  if (!hasConfiguredOpsDatabase()) {
    return { connected: false, enabled: false, rateBps: 0, mode: 'DISABLED', advanceNoticeDays: 30 }
  }
  try {
    const db = await getOpsDb()
    return await db.asPlatform({ staffId: SYSTEM_STAFF_ID, reason: '运营台读取 E5 平台佣金默认关闭策略状态' }, async (tx) => {
      const res = await tx.query<{
        commission_enabled: boolean
        default_rate_bps: number
        collection_mode: string
        advance_notice_days: number
      }>('SELECT commission_enabled, default_rate_bps, collection_mode, advance_notice_days FROM platform_commission_config LIMIT 1')
      const row = res.rows[0]
      if (!row) {
        return { connected: false, enabled: false, rateBps: 0, mode: 'UNKNOWN', advanceNoticeDays: 30 }
      }
      return {
        connected: true,
        enabled: Boolean(row.commission_enabled),
        rateBps: Number(row.default_rate_bps),
        mode: String(row.collection_mode),
        advanceNoticeDays: Number(row.advance_notice_days),
      }
    })
  } catch {
    return { connected: false, enabled: false, rateBps: 0, mode: 'DISABLED', advanceNoticeDays: 30 }
  }
}

export default async function OpsCommissionsPage() {
  const [locale, t, policy] = await Promise.all([getLocale(), getTranslations(), loadCommissionPolicy()])
  const isEn = locale === 'en'

  return (
    <OpsShell
      current="/wallet-metering"
      locale={locale}
      title={isEn ? 'Platform Commission PolicySwitch (Default OFF)' : '平台佣金治理总开关（默认关闭）'}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <div className="space-y-6">
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-ink">
                {isEn ? 'Trade Commission Governance (Decision 94: Default OFF)' : '贸易货款抽佣总开关与阶梯规则（总控决定 94：默认严格关闭）'}
              </h1>
              <p className="mt-1 text-sm text-ink-muted">
                {!policy.connected
                  ? isEn
                    ? 'Commission policy could not be read from the database; live switch state, effective rate, and notice window are currently unknown.'
                    : '未能从数据库读取当前佣金策略，全局开关状态、生效费率与提前公告期当前均为未知。'
                  : isEn
                    ? `Current policy: ${policy.enabled ? 'ENABLED' : 'DISABLED'} (${policy.rateBps} bps). Any future change requires owner authorization and a mandatory ${policy.advanceNoticeDays}-day advance public notice.`
                    : `当前数据库策略：${policy.enabled ? '已开启' : '已关闭'}（${policy.rateBps} bps）。未来任何费率变更须经所有者双人审批并提前至少 ${policy.advanceNoticeDays} 天公开公告。`}
              </p>
            </div>
            <span className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${!policy.connected ? 'bg-warning-soft text-warning' : 'bg-ok-soft text-ok'}`}>
              {!policy.connected
                ? isEn
                  ? 'UNKNOWN · Policy Unreadable'
                  : '状态未知 · 策略库不可读'
                : policy.enabled
                  ? `ACTIVE (${policy.rateBps} bps)`
                  : isEn
                    ? 'DISABLED · 0% Commission'
                    : '已关闭 · 0% 零抽佣'}
            </span>
          </div>
          <dl className="mt-6 grid gap-4 sm:grid-cols-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Global Switch' : '全局计提状态'}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {!policy.connected ? (isEn ? 'UNKNOWN (Unreadable)' : '状态未知（不可读）') : policy.enabled ? 'ON' : 'OFF (Default)'}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Effective Rate' : '当前生效佣金率'}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {!policy.connected ? (isEn ? 'Unknown' : '未知') : `${(policy.rateBps / 100).toFixed(2)}%`}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Mandatory Notice Window' : '法定提前公告期'}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {!policy.connected ? (isEn ? 'Unknown' : '未知') : `${policy.advanceNoticeDays} ${isEn ? 'days' : '天'}`}
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </OpsShell>
  )
}
