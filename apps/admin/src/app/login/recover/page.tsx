import type { EnabledAdminLocale } from '@platform/i18n'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { currentSession } from '@/server/session'
import { parseRecoveryEntryMode, sanitizeChallengeToken, sanitizeRecoveryNextPath } from './factor-recovery-model'
import { FactorRecoveryWorkbench } from './factor-recovery-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const rawLocale = await getLocale()
  const copy = rawLocale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export interface LoginRecoverPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

function firstQueryParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

export default async function LoginRecoverPage({ searchParams }: LoginRecoverPageProps = {}) {
  const [session, rawLocale, resolvedSearch] = await Promise.all([
    currentSession(),
    getLocale(),
    searchParams ? searchParams : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const safeNextPath = sanitizeRecoveryNextPath(firstQueryParam(resolvedSearch.next), '/')
  const initialMode = parseRecoveryEntryMode(firstQueryParam(resolvedSearch.mode))
  const challengeId = sanitizeChallengeToken(firstQueryParam(resolvedSearch.challenge))

  if (session) {
    redirect(safeNextPath)
  }

  return (
    <main id="main" className="flex min-h-dvh min-w-0 flex-col items-center justify-center bg-canvas px-4 py-8 sm:py-10">
      <FactorRecoveryWorkbench
        locale={locale}
        nextPath={safeNextPath}
        challengeId={challengeId}
        initialMode={initialMode}
        emailVerifiedPendingFactor={Boolean(challengeId) || initialMode !== 'appeal'}
      />
    </main>
  )
}
