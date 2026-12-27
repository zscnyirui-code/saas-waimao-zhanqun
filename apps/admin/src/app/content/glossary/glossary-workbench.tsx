'use client'

import Link from 'next/link'
import { DntGlossarySection } from './dnt-glossary-section'
import type { GlossaryWorkbenchLocale, ParseJobRecord } from './glossary-parsejobs-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { ParseJobsSection } from './parse-jobs-section'

export interface GlossaryParseJobsWorkbenchProps {
  readonly canWrite?: boolean
  readonly locale: GlossaryWorkbenchLocale
  readonly initialParseJobs?: readonly ParseJobRecord[]
  readonly parserConfigured?: boolean
  readonly defaultSourceLocale?: string
  readonly defaultTargetLocale?: string
}

export function GlossaryParseJobsWorkbench({
  locale,
  canWrite = true,
  initialParseJobs = [],
  parserConfigured = false,
  defaultSourceLocale = 'zh-CN',
  defaultTargetLocale = 'en',
}: GlossaryParseJobsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  return (
    <div data-glossary-parsejobs-workbench="" className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
        </div>

        <nav aria-label={copy.pageTitle} className="flex flex-wrap items-center gap-2">
          <Link
            href="/content"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.nav.backToContent}
          </Link>
          <Link
            href="/facts"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.nav.openFacts}
          </Link>
          <Link
            href="/editor"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.nav.openEditor}
          </Link>
        </nav>
      </header>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <DntGlossarySection canWrite={canWrite} copy={copy} defaultSourceLocale={defaultSourceLocale} defaultTargetLocale={defaultTargetLocale} />

        <ParseJobsSection canWrite={canWrite} copy={copy} initialJobs={initialParseJobs} parserConfigured={parserConfigured} />
      </div>
    </div>
  )
}
