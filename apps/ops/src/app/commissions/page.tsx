import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { listAgencyShares, parseMonth } from '@/server/ops-commissions'
import { OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { recordAgencyShareReviewAction } from './actions'
import { AgencySharesView } from './agency-shares-view'
import { requireCommissionsStaff } from './ops-route-session'

const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'

export const dynamic = 'force-dynamic'

export type CommissionVerificationState =
  | {
      readonly status: 'verified'
      readonly enabled: boolean
      readonly rateBps: number
      readonly mode: string
      readonly advanceNoticeDays: number
    }
  | {
      readonly status: 'unverified'
      readonly reason: 'db_unconfigured' | 'missing_row' | 'query_failed'
    }

export async function loadCommissionPolicy(): Promise<CommissionVerificationState> {
  if (!hasConfiguredOpsDatabase()) {
    return { status: 'unverified', reason: 'db_unconfigured' }
  }
  try {
    const db = await getOpsDb()
    return await db.asPlatform({ staffId: SYSTEM_STAFF_ID, reason: '运营台读取 E5 平台佣金默认关闭策略已核实状态' }, async (tx) => {
      const res = await tx.query<{
        commission_enabled: boolean
        default_rate_bps: number
        collection_mode: string
        advance_notice_days: number
      }>('SELECT commission_enabled, default_rate_bps, collection_mode, advance_notice_days FROM platform_commission_config LIMIT 1')
      const row = res.rows[0]
      if (!row) {
        return { status: 'unverified', reason: 'missing_row' } as const
      }
      return {
        status: 'verified',
        enabled: Boolean(row.commission_enabled),
        rateBps: Number(row.default_rate_bps),
        mode: String(row.collection_mode),
        advanceNoticeDays: Number(row.advance_notice_days),
      } as const
    })
  } catch {
    return { status: 'unverified', reason: 'query_failed' }
  }
}

function describeUnverifiedReason(reason: 'db_unconfigured' | 'missing_row' | 'query_failed', isEn: boolean): string {
  if (reason === 'missing_row') {
    return isEn ? 'Unverified: platform_commission_config has no persisted record yet.' : '未核实：数据库中尚无 platform_commission_config 配置记录。'
  }
  if (reason === 'db_unconfigured') {
    return isEn ? 'Unverified: database connection is not configured.' : '未核实：当前运行环境未连接数据库。'
  }
  return isEn ? 'Unverified: database read failed.' : '未核实：数据库配置查询失败。'
}

export default async function OpsCommissionsPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{ month?: string | string[]; status?: string | string[] }>
}) {
  const { db, staff, qaTenantIds, label } = await requireCommissionsStaff()
  const [locale, t, policy, query] = await Promise.all([
    getLocale(),
    getTranslations(),
    loadCommissionPolicy(),
    searchParams ?? Promise.resolve<{ month?: string | string[]; status?: string | string[] }>({}),
  ])
  const month = parseMonth(query.month)
  const shares = await listAgencyShares(db, staff.staffId, month, qaTenantIds)
  const isEn = locale === 'en'
  const isVerified = policy.status === 'verified'

  return (
    <OpsShell
      current="/wallet-metering"
      locale={locale}
      title={isEn ? 'Commissions' : '佣金与分润'}
      staffStatusLabel={label}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <div className="space-y-6">
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-ink">
                {isEn ? 'Trade Commission Governance (Phase-1 Policy & Live DB Verification)' : '贸易货款抽佣总开关（首期政策基线与数据库已核实状态）'}
              </h1>
              <p className="mt-1 text-sm text-ink-muted">
                {isEn
                  ? 'Phase-1 baseline policy (Decision 94): default 0% (DISABLED). Database configuration reflects internal platform switch settings only and does not constitute PSP settlement or fee-free transaction receipts.'
                  : '首期政策基线（总控决定 94）：默认 0%（关闭 DISABLED）。本页数据库配置仅代表平台内部计提开关状态，不等同于实际支付机构（PSP）分账结算或无扣费交易凭证。'}
              </p>
            </div>
            <span
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                !isVerified ? 'bg-warning-soft text-warning' : policy.enabled ? 'bg-warning-soft text-warning' : 'bg-ok-soft text-ok'
              }`}
            >
              {!isVerified
                ? isEn
                  ? 'UNVERIFIED · Live State Not Confirmed'
                  : '未核实 · 当前状态未确认'
                : policy.enabled
                  ? isEn
                    ? `VERIFIED · ENABLED (${policy.rateBps} bps)`
                    : `已核实当前状态 · 已开启（${policy.rateBps} bps）`
                  : isEn
                    ? 'VERIFIED · DISABLED (0 bps)'
                    : '已核实当前状态 · 已关闭（0 bps）'}
            </span>
          </div>

          <div className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-xs text-ink-muted">
            {!isVerified
              ? describeUnverifiedReason(policy.reason, isEn)
              : isEn
                ? `Verified database row: collection_mode=${policy.mode}, commission_enabled=${String(policy.enabled)}, default_rate_bps=${policy.rateBps}. Any future adjustment requires dual-owner approval and at least ${policy.advanceNoticeDays} days advance platform announcement.`
                : `已核实数据库记录：collection_mode=${policy.mode}，commission_enabled=${String(policy.enabled)}，default_rate_bps=${policy.rateBps}。未来若调整费率须经所有者双人审批并按平台协议提前至少 ${policy.advanceNoticeDays} 天公开公告。`}
          </div>

          <dl className="mt-6 grid gap-4 sm:grid-cols-4">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Phase-1 Policy Baseline' : '首期政策基线（决定 94）'}</dt>
              <dd className="mt-1 text-base font-semibold text-ink">{isEn ? 'Default 0% (OFF)' : '默认 0%（关闭）'}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Verified Live Switch' : '已核实的当前开关状态'}</dt>
              <dd className="mt-1 text-base font-semibold text-ink">
                {!isVerified
                  ? isEn
                    ? 'Unverified'
                    : '未核实'
                  : policy.enabled
                    ? isEn
                      ? `ON (${policy.mode})`
                      : `已开启（${policy.mode}）`
                    : isEn
                      ? `OFF (${policy.mode})`
                      : `已关闭（${policy.mode}）`}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Verified Configured Rate' : '已核实的当前配置费率'}</dt>
              <dd className="mt-1 text-base font-semibold text-ink">
                {!isVerified ? (isEn ? 'Unverified' : '未核实') : `${(policy.rateBps / 100).toFixed(2)}%`}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs text-ink-muted">{isEn ? 'Contractual Notice Window' : '平台内部提前公告要求'}</dt>
              <dd className="mt-1 text-base font-semibold text-ink">
                {!isVerified ? (isEn ? 'Unverified' : '未核实') : `${policy.advanceNoticeDays} ${isEn ? 'days' : '天'}`}
              </dd>
            </div>
          </dl>
        </section>
        <AgencySharesView
          locale={locale}
          month={month}
          rows={shares}
          canWrite={OPS_WRITE_ROLES.has(staff.staffRole) && !qaTenantIds}
          status={typeof query.status === 'string' ? query.status : null}
          action={recordAgencyShareReviewAction}
        />
      </div>
    </OpsShell>
  )
}
