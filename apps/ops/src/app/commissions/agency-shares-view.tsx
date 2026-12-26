// 代理商分润台账（纯服务端渲染）：授权、比例、当月计算金额与员工核对记录。
import type { AgencyShareRow } from '@/server/ops-commissions'

const COPY = {
  en: {
    heading: 'Agency revenue share',
    intro:
      'Authorizations and rates are the ones merchants saved. Amounts are share % × the client wallet usage charges of the month (UTC), counted from acceptance. The platform takes no commission and pays nothing out: agency and client settle directly.',
    month: 'Month',
    show: 'Show',
    empty: 'No merchant has authorized an agency yet.',
    caption: 'Agency authorizations and the computed share for the selected month',
    client: 'Client',
    agency: 'Agency',
    rate: 'Share',
    status: 'Status',
    basis: 'Usage charges',
    share: 'Agency share',
    review: 'Staff review',
    statuses: { PENDING: 'Waiting for acceptance', ACTIVE: 'Active', REVOKED: 'Revoked' },
    none: 'No charges',
    notActive: 'Not computed',
    notReviewed: 'Not reviewed',
    reviewedBy: 'Reviewed by',
    note: 'Review note (4–500 characters, visible in the client audit log)',
    record: 'Record review',
    recordHint: 'Records that staff checked these figures. It does not pay anything or mark anything as paid.',
    results: {
      saved: 'Review recorded.',
      already: 'This month was already reviewed for this authorization; nothing new was recorded.',
      forbidden: 'Your role can view this page but cannot record a review.',
      invalid_input: 'Enter a note of 4 to 500 characters.',
      not_found: 'That authorization no longer exists.',
      conflict: 'Only an active authorization can be reviewed.',
    },
  },
  'zh-CN': {
    heading: '代理商分润台账',
    intro:
      '授权与比例是商户保存的记录。金额 = 分润比例 × 客户钱包当月（UTC）实际用量扣费，从代理商接受授权起计。平台不抽佣，也不代付任何款项：由代理商与客户直接结算。',
    month: '月份',
    show: '查看',
    empty: '还没有商户授权过代理商。',
    caption: '代理商授权与所选月份的计算分润',
    client: '客户',
    agency: '代理商',
    rate: '分润比例',
    status: '状态',
    basis: '用量扣费',
    share: '应分金额',
    review: '员工核对',
    statuses: { PENDING: '待接受', ACTIVE: '生效中', REVOKED: '已撤销' },
    none: '无扣费',
    notActive: '不计算',
    notReviewed: '未核对',
    reviewedBy: '核对人',
    note: '核对备注（4–500 字，客户的审计日志可见）',
    record: '记录已核对',
    recordHint: '只记录员工核对过这些数字，不付任何款，也不把任何款项标成已付。',
    results: {
      saved: '已记录核对。',
      already: '这条授权本月已经核对过，没有重复记录。',
      forbidden: '你的角色只能查看，不能记录核对。',
      invalid_input: '请填写 4 到 500 字的备注。',
      not_found: '这条授权已不存在。',
      conflict: '只有生效中的授权可以核对。',
    },
  },
}

const money = (currency: string, micros: string) => `${currency} ${(Number(micros) / 1_000_000).toFixed(2)}`
const thClass = 'px-3 py-2 text-left text-xs font-medium text-ink-muted'
const tdClass = 'px-3 py-3 align-top text-sm text-ink [overflow-wrap:anywhere]'
const controlClass = 'min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink'

export function AgencySharesView({
  locale,
  month,
  rows,
  canWrite,
  status,
  action,
}: {
  readonly locale: string
  readonly month: string
  readonly rows: readonly AgencyShareRow[]
  readonly canWrite: boolean
  readonly status: string | null
  readonly action: string | ((formData: FormData) => void | Promise<void>)
}) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const result = status && Object.hasOwn(copy.results, status) ? copy.results[status as keyof typeof copy.results] : null
  return (
    <section aria-labelledby="agency-share-heading" className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
      <h2 id="agency-share-heading" className="text-lg font-semibold text-ink">
        {copy.heading}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{copy.intro}</p>
      {result ? (
        <p
          role={status === 'saved' || status === 'already' ? 'status' : 'alert'}
          className={`mt-3 rounded-[var(--radius-control)] px-4 py-3 text-sm ${status === 'saved' ? 'bg-ok-soft text-ok' : 'bg-warning-soft text-warning'}`}
        >
          {result}
        </p>
      ) : null}
      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-ink-muted">
          {copy.month}
          <input type="month" name="month" defaultValue={month} required className={`mt-1 block ${controlClass}`} />
        </label>
        <button type="submit" className={`ui-interactive ${controlClass}`}>
          {copy.show}
        </button>
      </form>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-ink-muted">{copy.empty}</p>
      ) : (
        // 窄屏每条授权堆成一块，不用横向滚动
        <table className="mt-4 block w-full border-collapse md:table">
          <caption className="sr-only">{copy.caption}</caption>
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr className="border-b border-line">
              {[copy.client, copy.agency, copy.rate, copy.basis, copy.share, copy.review].map((label) => (
                <th key={label} scope="col" className={thClass}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block divide-y divide-line md:table-row-group">
            {rows.map((row) => (
              <tr key={row.linkId} className="block py-3 md:table-row md:py-0">
                <th scope="row" className={`block text-left font-medium md:table-cell ${tdClass}`}>
                  {row.tenantName}
                </th>
                <td className={`block md:table-cell ${tdClass}`}>
                  {row.agencyName}
                  <span className="block text-xs text-ink-muted">{row.agencyEmail}</span>
                </td>
                <td className={`block md:table-cell ${tdClass}`}>
                  <span className="text-xs text-ink-muted md:hidden">{copy.rate}: </span>
                  {(row.shareBps / 100).toFixed(2)}%
                  <span className="block text-xs text-ink-muted">{copy.statuses[row.status as keyof typeof copy.statuses] ?? row.status}</span>
                </td>
                {(['basisMicros', 'shareMicros'] as const).map((key) => (
                  <td key={key} className={`block tabular-nums md:table-cell ${tdClass}`}>
                    <span className="text-xs text-ink-muted md:hidden">{key === 'basisMicros' ? copy.basis : copy.share}: </span>
                    {row.status !== 'ACTIVE'
                      ? copy.notActive
                      : row.amounts.length === 0
                        ? copy.none
                        : row.amounts.map((a) => money(a.currency, a[key])).join(' · ')}
                  </td>
                ))}
                <td className={`block md:table-cell ${tdClass}`}>
                  {row.review ? (
                    <>
                      {copy.reviewedBy} {row.review.by} · {row.review.atIso.slice(0, 16).replace('T', ' ')} UTC
                      <span className="block text-xs text-ink-muted">{row.review.note}</span>
                    </>
                  ) : canWrite && row.status === 'ACTIVE' ? (
                    <form action={action} className="space-y-2">
                      <input type="hidden" name="linkId" value={row.linkId} />
                      <input type="hidden" name="month" value={month} />
                      <label className="block text-xs text-ink-muted">
                        {copy.note}
                        <input type="text" name="note" required minLength={4} maxLength={500} className={`mt-1 block w-full ${controlClass}`} />
                      </label>
                      <button type="submit" className={`ui-interactive ${controlClass}`}>
                        {copy.record}
                      </button>
                      <p className="text-xs text-ink-muted">{copy.recordHint}</p>
                    </form>
                  ) : (
                    copy.notReviewed
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
