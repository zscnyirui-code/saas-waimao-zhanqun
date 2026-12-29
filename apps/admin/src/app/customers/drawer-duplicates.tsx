'use client'

import { useRouter } from 'next/navigation'
import { ContactMerge } from '@/app/customers/directory/contact-merge'
import en from '@/app/customers/directory/messages.en.json'
import zhCN from '@/app/customers/directory/messages.zh-CN.json'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'

const COPY = {
  en: {
    heading: 'Possible duplicates',
    note: 'Same company name or company mail domain. Merge only records of one person; colleagues stay separate records. Nothing is merged on its own.',
    more: '{n} more not listed here.',
  },
  'zh-CN': {
    heading: '可能重复的客户',
    note: '公司名称或企业邮箱域名相同。只有同一个人的记录才应合并，同事请分开保留。系统不会自动合并。',
    more: '另有 {n} 条未在此列出。',
  },
} as const

/** D4-01: the other records that match this one, with the existing merge next to them for members who may use it. */
export function DrawerDuplicates({ row, locale, canMerge }: { readonly row: DesktopCustomerRow; readonly locale: string; readonly canMerge: boolean }) {
  const router = useRouter()
  const lang = locale === 'en' ? 'en' : 'zh-CN'
  const suggested = row.duplicates ?? []
  const more = (row.duplicateCount ?? suggested.length) - suggested.length
  return (
    <section data-crm-duplicates="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h3 className="type-h3 text-ink">{COPY[lang].heading}</h3>
      <p className="type-caption text-ink-muted">{COPY[lang].note}</p>
      {canMerge ? (
        <ContactMerge
          contact={{ id: row.id, contactName: row.contact, company: row.companyName ?? '', email: row.email }}
          locale={locale}
          copy={(lang === 'en' ? en : zhCN).merge}
          suggested={suggested}
          onMerged={() => router.refresh()}
        />
      ) : (
        <ul className="divide-y divide-line">
          {suggested.map((other) => (
            <li key={other.id} className="py-2 text-sm text-ink [overflow-wrap:anywhere]">
              {[other.contactName, other.company, other.email].filter(Boolean).join(' · ')}
            </li>
          ))}
        </ul>
      )}
      {more > 0 ? <p className="type-caption text-ink-muted">{COPY[lang].more.replace('{n}', String(more))}</p> : null}
    </section>
  )
}
