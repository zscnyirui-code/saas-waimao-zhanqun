import { getLocale } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getLocalDevExpectedTotp, sanitizeOpsRedirectPath } from '@/server/staff-session'
import { OpsLoginForm } from './login-form'

export const dynamic = 'force-dynamic'

export default async function OpsLoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ next?: string | string[] }>
}) {
  const [locale, query] = await Promise.all([getLocale(), searchParams ?? Promise.resolve<{ next?: string | string[] }>({})])
  const rawNext = Array.isArray(query.next) ? query.next[0] : query.next
  const nextPath = sanitizeOpsRedirectPath(rawNext)
  const localDevTotpHint = getLocalDevExpectedTotp()

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-10">
      <div className="mb-4 flex w-full max-w-md justify-end">
        <LanguageSwitcher />
      </div>
      <OpsLoginForm locale={locale} nextPath={nextPath} localDevTotpHint={localDevTotpHint} />
    </main>
  )
}
