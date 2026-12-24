// /compliance-map 的真库只读视图。没有记录就写没有记录，读取失败就写读取失败，不放样例。
import Link from 'next/link'
import type { ReactNode } from 'react'
import type { ComplianceMapData } from '@/server/compliance-map'
import { formatLegalUtc8DateTime, scrubRawUuids } from './legal-compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

const WORDING = {
  en: {
    readFailed: 'The compliance records could not be read. Nothing is shown in their place.',
    complaints: 'Intellectual property complaints',
    complaintsLead: 'Copyright and trademark reports received by the platform. Handle them in Trust & Safety or Notices & Authority.',
    noComplaints: 'No copyright or trademark complaints have been received.',
    trustSafety: 'Open Trust & Safety',
    notices: 'Open Notices & Authority',
    registry: 'Open the processing activity registry',
    dataMap: 'Data map (processing activities in force)',
    noDataMap: 'No processing activity is registered yet.',
    forbidden: 'Your staff role cannot read the processing activity registry.',
    subprocessors: 'Subprocessors',
    noSubprocessors: 'No subprocessor is registered yet.',
    policies: 'Policy versions in force',
    noPolicies: 'No legal document version is in force.',
    cols: {
      ref: 'Ref',
      category: 'Category',
      tenant: 'Tenant',
      url: 'Reported address',
      received: 'Received (UTC+8)',
      status: 'Status',
      counter: 'Counter-notice',
      activity: 'Activity',
      purpose: 'Purpose',
      basis: 'Legal basis',
      countries: 'Countries',
      retention: 'Retention',
      vendor: 'Vendor',
      from: 'Effective from (UTC+8)',
      document: 'Document',
      version: 'Version',
      reaccept: 'Re-acceptance required',
    },
    none: 'None recorded',
    yes: 'Yes',
    no: 'No',
    unassigned: 'Not yet assigned',
  },
  zh: {
    readFailed: '合规记录读取失败，页面不会用其他内容代替。',
    complaints: '知识产权投诉',
    complaintsLead: '平台收到的版权与商标举报。处置请到“信任与安全”或“官方来函”页。',
    noComplaints: '还没有收到版权或商标投诉。',
    trustSafety: '打开信任与安全',
    notices: '打开官方来函',
    registry: '打开处理活动登记册',
    dataMap: '数据地图（当前有效的处理活动）',
    noDataMap: '还没有登记任何处理活动。',
    forbidden: '当前员工角色无权读取处理活动登记册。',
    subprocessors: '子处理方',
    noSubprocessors: '还没有登记任何子处理方。',
    policies: '现行法务文档版本',
    noPolicies: '当前没有生效的法务文档版本。',
    cols: {
      ref: '编号',
      category: '类别',
      tenant: '租户',
      url: '被投诉网址',
      received: '收到时间（UTC+8）',
      status: '状态',
      counter: '反通知',
      activity: '处理活动',
      purpose: '用途',
      basis: '合法依据',
      countries: '存放国家',
      retention: '保留期限',
      vendor: '服务商',
      from: '生效时间（UTC+8）',
      document: '文档',
      version: '版本',
      reaccept: '需重新同意',
    },
    none: '无登记',
    yes: '是',
    no: '否',
    unassigned: '尚未归属',
  },
} as const

const LINK =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'
const CARD = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'

function Records({ caption, empty, head, rows }: { caption: string; empty: string; head: readonly string[]; rows: readonly (readonly ReactNode[])[] }) {
  if (rows.length === 0) return <p className="text-sm text-ink-muted">{empty}</p>
  return (
    <section
      aria-label={caption}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 可横向滚动的表格容器需要键盘焦点
      tabIndex={0}
      className="w-full overflow-x-auto rounded-[var(--radius-control)] border border-line"
    >
      <table className="w-full min-w-[640px] border-collapse text-left text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-line bg-surface-muted text-ink-muted">
          <tr>
            {head.map((label) => (
              <th key={label} scope="col" className="px-3 py-2.5 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={String(row[0])}>
              {row.map((cell, index) => (
                <td key={head[index]} className="px-3 py-2.5 align-top text-ink [overflow-wrap:anywhere]">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function LiveComplianceMap({ locale, data }: { locale: string; data: ComplianceMapData | null }) {
  const isEn = locale === 'en'
  const w = isEn ? WORDING.en : WORDING.zh
  const copy = isEn ? enCopy : zhCopy
  const time = (value: string) => formatLegalUtc8DateTime(value)
  const safe = (value: string) => scrubRawUuids(value)
  return (
    <div data-ops-compliance-map-root="" className="space-y-6">
      {data === null ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
          {w.readFailed}
        </p>
      ) : null}

      <section aria-labelledby="ip-complaints" data-legal-takedown-panel="" className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="ip-complaints" className="type-h2 text-ink">
            {w.complaints}
          </h2>
          <span data-restricted-vault-badge="RESTRICTED" className="rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">
            {copy.takedown.vault.restrictedBadge}
          </span>
        </div>
        <p className="text-sm text-ink-muted">{w.complaintsLead}</p>
        {data ? (
          <Records
            caption={w.complaints}
            empty={w.noComplaints}
            head={[w.cols.ref, w.cols.category, w.cols.tenant, w.cols.url, w.cols.received, w.cols.status, w.cols.counter]}
            rows={data.complaints.map((c) => [
              c.id.slice(0, 8).toUpperCase(),
              c.category,
              c.tenantName ? safe(c.tenantName) : w.unassigned,
              safe(c.targetUrl),
              time(c.receivedAt),
              c.status,
              c.counterNoticeAt ? time(c.counterNoticeAt) : w.none,
            ])}
          />
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Link href="/trust-safety" className={LINK}>
            {w.trustSafety}
          </Link>
          <Link href="/notice-authority" className={LINK}>
            {w.notices}
          </Link>
        </div>
      </section>

      <section aria-labelledby="data-registry" data-compliance-registry-panel="" className={CARD}>
        <h2 id="data-registry" className="type-h2 text-ink">
          {w.dataMap}
        </h2>
        {data ? (
          <>
            {data.dataMap === null ? (
              <p className="text-sm text-ink-muted">{w.forbidden}</p>
            ) : (
              <Records
                caption={w.dataMap}
                empty={w.noDataMap}
                head={[w.cols.activity, w.cols.purpose, w.cols.basis, w.cols.countries, w.cols.retention]}
                rows={data.dataMap.map((a) => [
                  `${safe(a.name)} · ${a.code} v${a.version}`,
                  safe(a.purpose),
                  a.legalBasis,
                  a.locations.join(', ') || w.none,
                  [a.retentionDataCategory, a.retentionPeriodText, a.retentionAnchor].filter(Boolean).join(' · ') || w.none,
                ])}
              />
            )}
            <h3 className="type-h3 text-ink">{w.subprocessors}</h3>
            <Records
              caption={w.subprocessors}
              empty={w.noSubprocessors}
              head={[w.cols.vendor, w.cols.purpose, w.cols.countries, w.cols.version, w.cols.from]}
              rows={data.subprocessors.map((s) => [safe(s.name), safe(s.purpose), s.locations.join(', ') || w.none, `v${s.version}`, time(s.effectiveFrom)])}
            />
            <h3 className="type-h3 text-ink">{w.policies}</h3>
            <Records
              caption={w.policies}
              empty={w.noPolicies}
              head={[w.cols.document, w.cols.version, w.cols.from, w.cols.reaccept]}
              rows={data.policies.map((p) => [p.docType, p.version, time(p.effectiveAt), p.reaccept ? w.yes : w.no])}
            />
          </>
        ) : null}
        <Link href="/compliance-registry" className={LINK}>
          {w.registry}
        </Link>
      </section>
    </div>
  )
}
