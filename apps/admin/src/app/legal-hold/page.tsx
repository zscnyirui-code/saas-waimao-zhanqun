import { getLocale } from 'next-intl/server'
import { requireSession } from '@/server/session'
import { LegalHoldClient } from './legal-hold-client'
import { parseLegalHoldDocs, sanitizeReturnPath } from './legal-hold-model'

export const dynamic = 'force-dynamic'

export default async function LegalHoldPage({
  searchParams,
}: {
  searchParams?: Promise<{ docs?: string | string[]; next?: string | string[] }>
}) {
  await requireSession()
  const [locale, query] = await Promise.all([
    getLocale(),
    searchParams ?? Promise.resolve<{ docs?: string | string[]; next?: string | string[] }>({}),
  ])
  const requiredDocs = parseLegalHoldDocs(query.docs)
  const nextPath = sanitizeReturnPath(query.next)

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-10">
      <LegalHoldClient locale={locale} requiredDocs={requiredDocs} nextPath={nextPath} />
    </main>
  )
}
