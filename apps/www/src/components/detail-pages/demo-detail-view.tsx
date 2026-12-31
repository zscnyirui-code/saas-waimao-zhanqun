import type { BuiltinDemo } from '@platform/renderer/builtin-demos'
import type { ReactNode } from 'react'
import { buildJoinWizardHref } from '@/components/join-handoff'
import { getWwwCopy, WwwShell } from '@/components/www-shell'
import { DemoFrame } from './demo-frame'

/** The trades the sign-up form knows. Another trade arrives without one rather than with a wrong one. */
const JOIN_TRADES: Readonly<Record<string, 'lighting' | 'appliances'>> = { lighting: 'lighting', small_appliance: 'appliances' }

export function DemoDetailView({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  demo,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  demo: BuiltinDemo
}) {
  const copy = getWwwCopy(locale).pages.templates.demos
  const lang = locale === 'zh-CN' ? 'zh-CN' : 'en'
  const name = demo.name[lang]
  const industry = JOIN_TRADES[demo.industry]
  return (
    <WwwShell locale={locale} activePath="/templates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <article>
        <header className="border-b border-line bg-surface px-4 py-8 md:px-8 md:py-10">
          <div className="mx-auto max-w-6xl space-y-4">
            <a
              href="/templates"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 text-sm font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
            >
              {copy.back}
            </a>
            <p className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-brand-strong">{copy.trades[demo.industry as keyof typeof copy.trades]}</span>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.sample}</span>
            </p>
            <h1 className="text-[28px] font-bold leading-[36px] text-ink md:text-[40px] md:leading-[48px]">{name}</h1>
            <p className="max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.note}</p>
            <p className="max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.yours}</p>
            <a
              href={buildJoinWizardHref(industry ? { industry } : {})}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.use}
            </a>
          </div>
        </header>
        <div className="px-4 py-8 md:px-8">
          <div className="mx-auto max-w-6xl">
            <DemoFrame
              src={`/templates/${demo.id}/site${lang === 'en' ? '' : '/zh-CN'}`}
              title={copy.frameTitle.replace('{name}', name)}
              deviceLabel={copy.deviceLabel}
              labels={{ desktop: copy.desktop, phone: copy.phone }}
            />
          </div>
        </div>
      </article>
    </WwwShell>
  )
}
