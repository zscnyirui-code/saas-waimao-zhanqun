import { getLocale } from 'next-intl/server'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsStatementPage } from '@/components/ops-not-configured'
import { loadOpsAppeals } from '@/server/ops-appeals'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

export const dynamic = 'force-dynamic'

export default async function AppealsPage() {
  await requireOpsSession('/appeals')
  const [locale, appeals] = await Promise.all([getLocale(), loadOpsAppeals()])
  const en = locale === 'en'
  return (
    <OpsStatementPage
      slug="appeals"
      statement={{
        en: 'Merchant appeals on record. Deciding an appeal is not configured on this page.',
        zh: '已记录的商户申诉。本页尚未配置申诉裁决功能。',
      }}
    >
      {appeals === null ? (
        <p role="alert" className="text-sm text-danger">
          {en ? 'The appeal records could not be read.' : '申诉记录读取失败。'}
        </p>
      ) : appeals.length === 0 ? (
        <p className="text-sm text-ink-muted">{en ? 'No appeal has been submitted.' : '还没有任何申诉。'}</p>
      ) : (
        <ul className="divide-y divide-line">
          {appeals.map((a) => (
            <li key={a.id} className="py-2 text-sm text-ink [overflow-wrap:anywhere]">
              {a.tenant} · {formatOpsMalaysiaDateTime(a.submittedAtIso)} ·{' '}
              {a.outcome === 'UPHELD' ? (en ? 'Upheld' : '维持处置') : a.outcome ? (en ? 'Overturned' : '撤销处置') : en ? 'Awaiting decision' : '待裁决'}
            </li>
          ))}
        </ul>
      )}
    </OpsStatementPage>
  )
}
