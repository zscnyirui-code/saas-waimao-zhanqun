import { parseIndustry, SIGNUP_INDUSTRIES } from '@platform/core/industries'
import type { EnabledAdminLocale } from '@platform/i18n'
import { cookies } from 'next/headers'
import { getLocale } from 'next-intl/server'
import { mayShowCodeOnPage } from '@/server/on-page-code'
import { currentSession } from '@/server/session'
import { loadEffectiveLegalDocsViaRpc } from '@/server/signup-pg'
import { isVerificationMailConfigured } from '@/server/verification-mail'
import { parseSignupHandoffParams } from './signup-model'
import { SignupWorkbench } from './signup-workbench'

export const dynamic = 'force-dynamic'

/** The trade of an earlier link, which proxy.ts keeps in a cookie */
async function earlierIndustry(): Promise<string | undefined> {
  try {
    return (await cookies()).get?.('join_industry')?.value
  } catch {
    return undefined
  }
}

export default async function SignupPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, rawLocale, resolvedSearchParams, legalDocs] = await Promise.all([
    currentSession(),
    getLocale(),
    searchParams ?? Promise.resolve(undefined),
    loadEffectiveLegalDocsViaRpc(),
  ])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const handoff = parseSignupHandoffParams(resolvedSearchParams)
  const chosenIndustry = parseIndustry(handoff.industry) ?? parseIndustry(await earlierIndustry())
  const mailTransportMode = (await mayShowCodeOnPage()) ? 'local_dev' : isVerificationMailConfigured() ? 'connected' : 'production_unconfigured'
  const rawSiteDomain = process.env.SITE_DOMAIN?.trim()
  const siteDomain = rawSiteDomain && /^[a-z0-9.-]+$/i.test(rawSiteDomain) ? rawSiteDomain.toLowerCase() : 'sites.localhost'

  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <SignupWorkbench
        locale={locale}
        handoff={handoff}
        industries={SIGNUP_INDUSTRIES}
        defaultIndustry={chosenIndustry}
        mailTransportMode={mailTransportMode}
        siteDomain={siteDomain}
        hasSession={Boolean(session)}
        initialLegalLedger={legalDocs ?? undefined}
      />
    </main>
  )
}
