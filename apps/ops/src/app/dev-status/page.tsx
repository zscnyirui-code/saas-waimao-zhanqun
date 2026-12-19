import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { isOpsDevStatusEnabled, OPS_MODULE_STATUS_MATRIX } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  if (!isOpsDevStatusEnabled()) return {}
  const locale = await getLocale()
  const copy = (locale === 'en' ? extEn : extZh).devStatus
  return { title: copy.title }
}

/** O00 研发验收状态页（Figma 237:29910）：仅在 APP_PROFILE=local 下开放，非 local 档位返回 404 */
export default async function OpsDevStatusPage() {
  if (!isOpsDevStatusEnabled()) notFound()

  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = (locale === 'en' ? extEn : extZh).devStatus

  const totalCount = OPS_MODULE_STATUS_MATRIX.length
  const liveCount = OPS_MODULE_STATUS_MATRIX.filter((m) => m.status === 'LIVE_ENDPOINT').length
  const localAuthCount = OPS_MODULE_STATUS_MATRIX.filter((m) => m.status === 'LOCAL_AUTH_ONLY').length
  const placeholderCount = OPS_MODULE_STATUS_MATRIX.filter((m) => m.status === 'READONLY_PLACEHOLDER' || m.status === 'PLACEHOLDER_ROUTE').length

  return (
    <OpsShell current="/dev-status" locale={locale} title={copy.title} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <div data-ops-dev-status="" className="space-y-5">
        <p role="note" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
          {copy.localOnlyNotice}
        </p>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs text-ink-muted">{copy.summaryTotal}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{totalCount}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs text-ink-muted">{copy.summaryLive}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{liveCount}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs text-ink-muted">{copy.summaryLocalAuth}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{localAuthCount}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs text-ink-muted">{copy.summaryPlaceholder}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{placeholderCount}</p>
          </div>
        </div>

        <div
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 可横向滚动数据表容器需键盘焦点以通过 WCAG 2.1.1（与 ResponsiveTable 一致）
          tabIndex={0}
          className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)] focus-visible:outline-2 focus-visible:outline-brand"
        >
          <table className="w-full min-w-[640px] border-collapse text-left text-sm">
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
                  {copy.colStatus}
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
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-ink">{entry.href}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
                      {copy.statusLabels[entry.status]}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2">
                    <Link
                      href={entry.href}
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                    >
                      {copy.openLink}
                    </Link>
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
