import { isAppError } from '@platform/core'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { readOriginals } from '@/server/source-originals'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { OriginalsList } from './originals-list'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  return { title: ((await getLocale()) === 'en' ? en : zhCN).title }
}

export default async function OriginalsPage() {
  const session = await requireSession()
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  // 销售、财务角色没有资料权限：给一句话，不报错页
  const data = await readOriginals(await getDb(), session, locale).catch((error: unknown) => {
    if (isAppError(error) && error.code === 'forbidden') return null
    throw error
  })

  return (
    <AppShell current="/assets" title={copy.title}>
      <div className="mx-auto w-full min-w-0 max-w-4xl space-y-5">
        <header className="space-y-2">
          <Link href="/assets" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
            {copy.back}
          </Link>
          <h1 className="type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.intro}</p>
        </header>
        {data === null ? (
          <p className="text-sm text-ink-muted">{copy.noAccess}</p>
        ) : (
          <>
            <OriginalsList locale={locale} copy={copy} files={data.files} canDelete={data.canDelete} />
            <section data-missing-evidence="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="type-h2 text-ink">{copy.missingTitle}</h2>
                {data.missing.length > 0 ? (
                  <Link href="/facts" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
                    {copy.review}
                  </Link>
                ) : null}
              </div>
              {data.missing.length === 0 ? (
                <p className="text-sm text-ink-muted">{copy.missingEmpty}</p>
              ) : (
                <ul className="space-y-2">
                  {data.missing.map((fact) => (
                    <li
                      key={fact.id}
                      className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-sm [overflow-wrap:anywhere]"
                    >
                      <p className="font-medium text-ink">
                        {fact.product ? copy.product.replace('{name}', fact.product) : copy.company} · {fact.attributeKey}: {fact.value}
                      </p>
                      <p className="text-ink-muted">{fact.pages.length > 0 ? copy.affectedPages.replace('{pages}', fact.pages.join(', ')) : copy.noPages}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  )
}
