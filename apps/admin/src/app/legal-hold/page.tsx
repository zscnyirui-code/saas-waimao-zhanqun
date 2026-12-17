import { getLocale } from 'next-intl/server'
import { getDb } from '@/server/db'
import { resolveLegalHoldPageDocs } from '@/server/legal-resign-gate'
import { requireSession } from '@/server/session'
import { LegalHoldClient } from './legal-hold-client'
import { sanitizeReturnPath } from './legal-hold-model'

export const dynamic = 'force-dynamic'

export default async function LegalHoldPage({ searchParams }: { searchParams?: Promise<{ docs?: string | string[]; next?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, query] = await Promise.all([getLocale(), searchParams ?? Promise.resolve<{ docs?: string | string[]; next?: string | string[] }>({})])

  let db: Awaited<ReturnType<typeof getDb>> | null = null
  try {
    db = await getDb()
  } catch {
    db = null
  }

  const { requiredDocs, docCatalog } = await resolveLegalHoldPageDocs({
    db,
    session,
    rawDocsQuery: query.docs,
  })
  const nextPath = sanitizeReturnPath(query.next)

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-10">
      <LegalHoldClient locale={locale} requiredDocs={requiredDocs} nextPath={nextPath} docCatalog={docCatalog} />
    </main>
  )
}
