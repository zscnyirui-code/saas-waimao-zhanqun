// 真库模式下的 /compliance-map：只展示已落库的记录或明确的空态。这里没有启封、审批、反通知等操作，处置在 /trust-safety 进行。
import Link from 'next/link'
import type { OpsComplianceMapData } from '@/server/ops-compliance-map'
import { ResponsiveTable } from '../workbench/primitives'
import { formatLegalUtc8DateTime, scrubRawUuids } from './legal-compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

const LINK_CLASS =
  'ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover'

export function StoredComplianceView({ locale, data }: { readonly locale: string; readonly data: OpsComplianceMapData }) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const c = copy.stored
  const list = (values: readonly string[]) => (values.length ? scrubRawUuids(values.join(', ')) : '—')

  return (
    <div data-ops-compliance-map-root="" className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
        <p className="max-w-3xl text-sm text-ink-muted">{c.subtitle}</p>
        <Link href="/" className={LINK_CLASS}>
          {copy.common.backToOverview}
        </Link>
      </div>

      <section data-legal-takedown-panel="" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="type-h2 text-ink">{c.noticesHeading}</h2>
          <Link href="/trust-safety" className={LINK_CLASS}>
            {c.handleLink}
          </Link>
        </div>
        {data.notices === null ? (
          <p className="text-sm text-ink-muted">{c.noAccess}</p>
        ) : (
          <ResponsiveTable
            caption={c.noticesCaption}
            columns={[c.received, c.category, c.tenant, c.url, c.reporter, c.status]}
            emptyMessage={c.noticesEmpty}
            rows={data.notices.map((row) => ({
              id: row.id,
              cells: [
                formatLegalUtc8DateTime(row.receivedAt),
                c.categories[row.category as keyof typeof c.categories] ?? row.category,
                scrubRawUuids(row.tenantLegalName ?? '—'),
                <span key="url" className="break-all">
                  {scrubRawUuids(row.targetUrl)}
                </span>,
                row.reporterEmailMasked ?? '—',
                c.statuses[row.status],
              ],
            }))}
          />
        )}
      </section>

      <section data-compliance-registry-panel="" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="type-h2 text-ink">{c.registryHeading}</h2>
          <Link href="/compliance-registry" className={LINK_CLASS}>
            {c.registryLink}
          </Link>
        </div>
        {data.registry === null ? (
          <p className="text-sm text-ink-muted">{c.noAccess}</p>
        ) : (
          <>
            <ResponsiveTable
              caption={c.activitiesCaption}
              columns={[c.activity, c.purpose, c.legalBasis, c.dataCategories, c.locations, c.effective]}
              emptyMessage={c.activitiesEmpty}
              rows={data.registry.activities.map((row) => ({
                id: row.code,
                cells: [
                  scrubRawUuids(`${row.name} (${row.code} v${row.version})`),
                  scrubRawUuids(row.purpose),
                  row.legalBasis,
                  list(row.dataCategories),
                  list(row.locations),
                  formatLegalUtc8DateTime(row.effectiveFromIso),
                ],
              }))}
            />
            <ResponsiveTable
              caption={c.subprocessorsCaption}
              columns={[c.vendor, c.purpose, c.dataCategories, c.locations, c.effective]}
              emptyMessage={c.subprocessorsEmpty}
              rows={data.registry.subprocessors.map((row) => ({
                id: row.code,
                cells: [
                  scrubRawUuids(`${row.name} (${row.code} v${row.version})`),
                  scrubRawUuids(row.purpose),
                  list(row.dataLevels),
                  list(row.locations),
                  `${formatLegalUtc8DateTime(row.effectiveFromIso)}${row.effectiveUntilIso ? ` → ${formatLegalUtc8DateTime(row.effectiveUntilIso)}` : ''}`,
                ],
              }))}
            />
          </>
        )}
        <p role="note" className="text-sm text-ink-muted">
          {c.notRecorded}
        </p>
      </section>
    </div>
  )
}
