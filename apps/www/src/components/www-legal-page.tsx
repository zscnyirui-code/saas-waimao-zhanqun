import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

export const WWW_LEGAL_DOC_SLUGS = ['terms', 'privacy', 'dpa', 'ai', 'aup'] as const
export type WwwLegalDocSlug = (typeof WWW_LEGAL_DOC_SLUGS)[number]

export type WwwLegalDocResolution = { status: 'ok'; slug: WwwLegalDocSlug } | { status: 'unavailable'; requestedSlug: string }

export function resolveLegalDoc(docSegments?: readonly string[]): WwwLegalDocResolution {
  if (!docSegments || docSegments.length === 0) {
    return { status: 'ok', slug: 'terms' }
  }

  if (docSegments.length === 1) {
    const candidate = docSegments[0]?.trim().toLowerCase()
    if (candidate && (WWW_LEGAL_DOC_SLUGS as readonly string[]).includes(candidate)) {
      return { status: 'ok', slug: candidate as WwwLegalDocSlug }
    }
  }

  return { status: 'unavailable', requestedSlug: docSegments.join('/') }
}

/**
 * F01 官网法律文档页（/legal/[[...doc]]）：
 * 覆盖 terms / privacy / dpa / ai / aup 与缺失/不可用兜底态（共 6 态），
 * 中英双语，遵循 mwg: accessibility / html 语义结构与 Tokens v2 视觉规范。
 */
export function WwwLegalPage({
  locale,
  docSegments,
  requestedVersion,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
}: {
  locale: string
  docSegments?: readonly string[]
  requestedVersion?: string | null
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
}) {
  const copy = getWwwCopy(locale).pages.legal
  const resolution = resolveLegalDoc(docSegments)
  const activeSlug = resolution.status === 'ok' ? resolution.slug : null
  const activeDoc = activeSlug ? copy.docs[activeSlug] : null

  return (
    <WwwShell locale={locale} activePath="/legal" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-10 md:px-8 md:py-14">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
            {resolution.status === 'unavailable' ? (
              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.unavailableBadge}</span>
            ) : null}
          </div>
          <h1 className="mt-2 max-w-4xl text-[26px] font-bold leading-[34px] text-ink md:text-[34px] md:leading-[42px]">
            {activeDoc ? activeDoc.title : copy.unavailableTitle}
          </h1>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{activeDoc ? activeDoc.summary : copy.unavailableBody}</p>
        </div>
      </section>

      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 md:px-8 lg:grid-cols-[16rem_minmax(0,1fr)] lg:items-start">
        <nav aria-label={copy.navLabel} className="rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]">
          <ul className="space-y-1">
            {WWW_LEGAL_DOC_SLUGS.map((slug) => {
              const item = copy.docs[slug]
              const isCurrent = activeSlug === slug
              return (
                <li key={slug}>
                  <a
                    href={`/legal/${slug}`}
                    aria-current={isCurrent ? 'page' : undefined}
                    className="ui-interactive flex min-h-10 items-center rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-sm text-ink-muted hover:bg-surface-hover hover:text-ink aria-[current=page]:border-brand/30 aria-[current=page]:bg-brand-soft aria-[current=page]:font-medium aria-[current=page]:text-brand-strong"
                  >
                    {item.navTitle}
                  </a>
                </li>
              )
            })}
          </ul>
        </nav>

        <div className="min-w-0 space-y-6">
          {activeDoc ? (
            <article className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
              <dl className="grid gap-3 border-b border-line pb-5 sm:grid-cols-2">
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <dt className="text-xs font-medium text-ink-muted">{copy.metaVersionLabel}</dt>
                  <dd data-legal-version={requestedVersion ?? undefined} className="mt-1 text-sm font-medium text-ink">
                    {requestedVersion ? (locale === 'en' ? `Version ${requestedVersion}` : `版本 ${requestedVersion}`) : copy.metaVersionValue}
                  </dd>
                </div>
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <dt className="text-xs font-medium text-ink-muted">{copy.metaContactLabel}</dt>
                  <dd className="mt-1 break-words text-sm font-medium text-ink [overflow-wrap:anywhere]">{copy.metaContactValue}</dd>
                </div>
              </dl>

              <div className="mt-6 space-y-6">
                <section>
                  <h2 className="text-base font-bold text-ink">{activeDoc.sec1Title}</h2>
                  <p className="mt-2 text-sm leading-6 text-ink-muted">{activeDoc.sec1Body}</p>
                </section>
                <section>
                  <h2 className="text-base font-bold text-ink">{activeDoc.sec2Title}</h2>
                  <p className="mt-2 text-sm leading-6 text-ink-muted">{activeDoc.sec2Body}</p>
                </section>
                <section>
                  <h2 className="text-base font-bold text-ink">{activeDoc.sec3Title}</h2>
                  <p className="mt-2 text-sm leading-6 text-ink-muted">{activeDoc.sec3Body}</p>
                </section>
              </div>
            </article>
          ) : (
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
              <div className="min-w-0 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 p-4">
                <p className="text-xs font-medium text-warn">{copy.unavailableRequestedLabel}</p>
                <p className="mt-1 break-words font-mono text-sm text-ink [overflow-wrap:anywhere]">
                  /legal/{resolution.status === 'unavailable' ? resolution.requestedSlug : ''}
                </p>
              </div>

              <h2 className="mt-6 text-base font-bold text-ink">{copy.unavailableListHeading}</h2>
              <ul className="mt-3 divide-y divide-line">
                {WWW_LEGAL_DOC_SLUGS.map((slug) => {
                  const item = copy.docs[slug]
                  return (
                    <li key={slug} className="py-3">
                      <a href={`/legal/${slug}`} className="ui-interactive block rounded-[var(--radius-control)] p-1 hover:bg-surface-hover">
                        <p className="text-sm font-medium text-brand hover:text-brand-strong">{item.navTitle}</p>
                        <p className="mt-0.5 text-xs leading-5 text-ink-muted">{item.summary}</p>
                      </a>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap gap-3">
            <a
              href="/status"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaStatus}
            </a>
            <a
              href="/help"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHelp}
            </a>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHome}
            </a>
          </div>
        </div>
      </div>
    </WwwShell>
  )
}
