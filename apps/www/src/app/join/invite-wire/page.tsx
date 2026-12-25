import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { getLocale } from 'next-intl/server'
import { resolveWwwAdminUrl } from '@/server/admin-url'
import {
  getInviteWireMessages,
  type InviteWireLocale,
  normalizeInviteWireLocale,
  parseSafeAdminOrigin,
  pickInviteAttributionParams,
  resolveInviteTurnstileConfig,
  resolveSafeAdminLoginHref,
} from './invite-wire-model'
import { InviteWireWorkbench } from './invite-wire-workbench'

export const dynamic = 'force-dynamic'

const DEFAULT_ADMIN_URL = resolveWwwAdminUrl()

type SearchQueryRecord = Record<string, string | string[] | undefined>

function readQueryString(query: SearchQueryRecord, key: string): string | undefined {
  const val = query[key]
  const first = Array.isArray(val) ? val[0] : val
  return typeof first === 'string' && first.trim().length > 0 ? first.trim() : undefined
}

async function resolveRouteLocale(query: SearchQueryRecord): Promise<InviteWireLocale> {
  const queryLang = readQueryString(query, 'lang') ?? readQueryString(query, 'locale')
  if (queryLang) {
    return normalizeInviteWireLocale(queryLang)
  }

  const [cookieStore, headerStore, fallbackLocale] = await Promise.all([cookies(), headers(), getLocale()])
  const cookieLocale = cookieStore.get('www_locale')?.value
  if (cookieLocale) {
    return normalizeInviteWireLocale(cookieLocale)
  }

  const acceptLang = headerStore.get('accept-language')
  if (acceptLang) {
    return normalizeInviteWireLocale(undefined, acceptLang)
  }

  return normalizeInviteWireLocale(fallbackLocale)
}

export async function generateMetadata({ searchParams }: { searchParams?: Promise<SearchQueryRecord> } = {}): Promise<Metadata> {
  const query = await (searchParams ?? Promise.resolve<SearchQueryRecord>({}))
  const locale = await resolveRouteLocale(query)
  const copy = getInviteWireMessages(locale)
  return {
    title: copy.metaTitle,
    description: copy.metaDescription,
    robots: { index: false, follow: false },
  }
}

export default async function JoinInviteWirePage({ searchParams }: { searchParams?: Promise<SearchQueryRecord> } = {}) {
  const query = await (searchParams ?? Promise.resolve<SearchQueryRecord>({}))
  const locale = await resolveRouteLocale(query)
  const copy = getInviteWireMessages(locale)

  const configuredAdminUrl = process.env.ADMIN_URL?.trim() || DEFAULT_ADMIN_URL
  const safeAdminOrigin = parseSafeAdminOrigin(configuredAdminUrl) ?? DEFAULT_ADMIN_URL
  const signInHref = resolveSafeAdminLoginHref(safeAdminOrigin, [safeAdminOrigin]) ?? '/'
  const attributionParams = pickInviteAttributionParams(query)
  const turnstileConfig = resolveInviteTurnstileConfig(process.env)

  return (
    <div lang={locale} className="flex min-h-dvh w-full max-w-full flex-col overflow-x-clip bg-canvas text-ink">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[var(--radius-control)] focus:border focus:border-line-strong focus:bg-surface focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-ink focus:shadow-[var(--shadow-floating)]"
      >
        {copy.shell.skipToContent}
      </a>

      <header className="bg-sidebar text-sidebar-ink">
        <div className="mx-auto flex min-h-[66px] w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-8">
          <a href="/" className="ui-interactive inline-flex min-h-11 min-w-0 items-center gap-2.5 text-sm font-medium text-on-brand sm:text-base">
            <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <span className="min-w-0">{copy.shell.brandName}</span>
          </a>

          <nav aria-label={copy.shell.brandName} className="flex flex-wrap items-center gap-2">
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong px-3 py-1.5 text-xs font-medium text-sidebar-ink hover:text-on-brand"
            >
              {copy.shell.backToJoin}
            </a>
            <a
              href={signInHref}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 py-1.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.shell.signIn}
            </a>
          </nav>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 focus:outline-none md:px-8 md:py-14">
        <InviteWireWorkbench
          locale={locale}
          adminUrl={safeAdminOrigin}
          allowedAdminOrigins={[safeAdminOrigin]}
          attributionParams={attributionParams}
          initialInviteCode={readQueryString(query, 'invite')}
          turnstileConfigured={turnstileConfig.turnstileConfigured}
          turnstileSiteKey={turnstileConfig.siteKey}
          isProduction={turnstileConfig.isProduction}
          // A server build without Turnstile keys shows no bot check; the verify API keeps its rate and validity limits
          humanCheckRequired={turnstileConfig.turnstileConfigured || turnstileConfig.isProduction || process.env.NODE_ENV !== 'production'}
        />
      </main>

      <footer className="border-t border-line bg-surface px-4 py-6 text-ink-muted md:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <p className="type-caption text-ink-muted">{copy.shell.footerNotice}</p>
          <nav aria-label={copy.shell.footerHelp} className="flex flex-wrap items-center gap-2 text-xs">
            <a href="/pricing" className="ui-interactive inline-flex min-h-11 items-center px-2 text-ink-muted hover:text-ink">
              {copy.shell.footerPricing}
            </a>
            <a href="/help" className="ui-interactive inline-flex min-h-11 items-center px-2 text-ink-muted hover:text-ink">
              {copy.shell.footerHelp}
            </a>
            <a href="/legal/privacy" className="ui-interactive inline-flex min-h-11 items-center px-2 text-ink-muted hover:text-ink">
              {copy.shell.footerPrivacy}
            </a>
            <a href="/legal/terms" className="ui-interactive inline-flex min-h-11 items-center px-2 text-ink-muted hover:text-ink">
              {copy.shell.footerTerms}
            </a>
            <a href="/status" className="ui-interactive inline-flex min-h-11 items-center px-2 text-ink-muted hover:text-ink">
              {copy.shell.footerStatus}
            </a>
          </nav>
        </div>
      </footer>
    </div>
  )
}
