import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { isOpsQaRequestAllowed } from '@/server/qa-session-policy'
import { getLocalDevExpectedTotp, sanitizeOpsRedirectPath } from '@/server/staff-session'
import { OpsLoginForm } from './login-form'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  return { title: locale === 'en' ? 'Staff Sign-In' : '员工登录' }
}

export default async function OpsLoginPage({ searchParams }: { searchParams?: Promise<{ next?: string | string[] }> }) {
  const [locale, query] = await Promise.all([getLocale(), searchParams ?? Promise.resolve<{ next?: string | string[] }>({})])
  const rawNext = Array.isArray(query.next) ? query.next[0] : query.next
  const nextPath = sanitizeOpsRedirectPath(rawNext)
  const activeSession = await currentOpsCookieSession()
  if (activeSession) {
    const nextPathname = nextPath.split('?')[0] || '/'
    const targetPath = activeSession.qaTenantIds && !isOpsQaRequestAllowed(nextPathname, 'GET') ? '/' : nextPath
    redirect(targetPath)
  }
  const localDevTotpHint = getLocalDevExpectedTotp()

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <header className="mb-4 flex w-full max-w-md justify-end">
        <LanguageSwitcher />
      </header>
      <main id="main" tabIndex={-1} className="w-full max-w-md">
        <OpsLoginForm locale={locale} nextPath={nextPath} localDevTotpHint={localDevTotpHint} />
      </main>
    </div>
  )
}
