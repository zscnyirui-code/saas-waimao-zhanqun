import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type { PersistedLegalAcceptanceReceipt } from '@/server/legal-resign-gate'
import type { LegalDocDescriptor, LegalDocKind } from './legal-hold-model'

const COPY = {
  'zh-CN': {
    badge: '协议已签署',
    heading: '必签协议均已签署',
    desc: '现行版本的协议都已接受，网站发布不再因协议受限。协议发布新版本后，需要在这里重新确认。',
    versionLabel: '版本',
    acceptedAt: '签署日期',
    back: '继续使用',
  },
  en: {
    badge: 'Agreements accepted',
    heading: 'All required agreements are accepted',
    desc: 'You have accepted the current version of every required agreement, so publishing is not paused. A new version will ask for your acceptance here again.',
    versionLabel: 'Version',
    acceptedAt: 'Accepted on',
    back: 'Continue',
  },
} as const

export function LegalCleared({
  locale,
  receipts,
  nextPath,
  docCatalog,
}: {
  locale: string
  receipts: readonly PersistedLegalAcceptanceReceipt[]
  nextPath: string
  docCatalog: Readonly<Record<LegalDocKind, LegalDocDescriptor>>
}) {
  const zh = locale !== 'en'
  const c = zh ? COPY['zh-CN'] : COPY.en
  return (
    <section
      data-legal-state="cleared"
      className="mx-auto w-full max-w-2xl space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
    >
      <header className="space-y-2">
        <span className="inline-flex rounded-full bg-brand-soft px-3 py-1 text-xs font-medium text-brand-strong">{c.badge}</span>
        <h1 className="type-h1 text-ink">{c.heading}</h1>
        <p className="type-body text-ink-muted">{c.desc}</p>
      </header>
      <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas px-4">
        {receipts.map((receipt) => (
          <li key={receipt.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm">
            <span className="font-medium text-ink">{zh ? docCatalog[receipt.kind].titleZh : docCatalog[receipt.kind].titleEn}</span>
            <span className="text-xs text-ink-muted">
              {c.versionLabel} {receipt.docVersion} · {c.acceptedAt} {receipt.acceptedAt.slice(0, 10)}
            </span>
          </li>
        ))}
      </ul>
      <Button asChild className="min-h-11">
        <Link href={nextPath}>{c.back}</Link>
      </Button>
    </section>
  )
}
