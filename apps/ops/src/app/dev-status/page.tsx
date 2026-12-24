import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { isOpsDevStatusEnabled, OPS_MODULE_STATUS_MATRIX } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { probeServices, readPlatformSettings, readProcessSecrets } from '@/server/ops-dev-status'
import { LiveState } from './live-state'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  if (!isOpsDevStatusEnabled()) return {}
  const locale = await getLocale()
  const copy = (locale === 'en' ? extEn : extZh).devStatus
  return { title: copy.title }
}

/** 当前员工会话下的现状；没有会话时不读（代理层本来就会先跳登录页）。 */
async function loadLiveState() {
  const session = await currentOpsCookieSession().catch(() => null)
  if (!session) return null
  const [services, settings] = await Promise.all([probeServices(), getOpsDb().then((db) => readPlatformSettings(db, session.staffId))]).catch(
    async () => [await probeServices(), []] as const,
  )
  return {
    staffStatusLabel: `${session.email} · ${session.role}`,
    checkedAtIso: new Date().toISOString(),
    databaseOk: settings.some((s) => s.state !== 'unreadable'),
    services,
    settings,
    secrets: readProcessSecrets(),
  }
}

/** O00 研发验收状态页（Figma 237:29910）：仅在 APP_PROFILE=local 下开放，非 local 档位返回 404 */
export default async function OpsDevStatusPage() {
  if (!isOpsDevStatusEnabled()) notFound()

  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = (locale === 'en' ? extEn : extZh).devStatus

  const live = await loadLiveState()

  return (
    <OpsShell
      current="/dev-status"
      locale={locale}
      title={copy.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={live?.staffStatusLabel}
    >
      <div data-ops-dev-status="" className="space-y-5">
        <p role="note" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
          {copy.localOnlyNotice}
        </p>

        {live ? (
          <LiveState
            locale={locale}
            checkedAtIso={live.checkedAtIso}
            databaseOk={live.databaseOk}
            services={live.services}
            settings={live.settings}
            secrets={live.secrets}
          />
        ) : null}

        <div
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 可横向滚动数据表容器需键盘焦点以通过 WCAG 2.1.1（与 ResponsiveTable 一致）
          tabIndex={0}
          className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)] focus-visible:outline-2 focus-visible:outline-brand"
        >
          <table className="w-full min-w-[520px] border-collapse text-left text-sm">
            <caption className="sr-only">{copy.tableCaption}</caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.colCode}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.colSlug}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.colRoute}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.colAction}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {OPS_MODULE_STATUS_MATRIX.map((entry) => (
                <tr key={entry.slug} className="hover:bg-surface-hover">
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-ink">{entry.code}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink-muted">{entry.slug}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink">
                    {entry.slug.endsWith('-detail') ? entry.href.replace(/[^/]+$/, ':id') : entry.href}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2">
                    {/* 详情页要有真实记录才能打开，不给假编号链接 */}
                    {entry.slug.endsWith('-detail') ? (
                      <span className="text-xs text-ink-muted">{copy.openFromList}</span>
                    ) : (
                      <Link
                        href={entry.href}
                        className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                      >
                        {copy.openLink}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </OpsShell>
  )
}
