import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { resolveLegalDoc, WwwLegalPage } from '@/components/www-legal-page'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export async function generateMetadata({ params }: { params: Promise<{ doc?: string[] }> }): Promise<Metadata> {
  const [locale, resolvedParams] = await Promise.all([getLocale(), params])
  const copy = getWwwCopy(locale).pages.legal
  const resolution = resolveLegalDoc(resolvedParams.doc)

  if (resolution.status === 'ok') {
    const doc = copy.docs[resolution.slug]
    return { title: doc.title, description: doc.summary }
  }

  return { title: copy.unavailableTitle, description: copy.unavailableBody }
}

/**
 * F01 平台官网法律文档路由（/legal/[[...doc]]）：
 * 覆盖 terms / privacy / dpa / ai / aup 与缺失/不可用兜底态。
 */
export default async function LegalDocRoute({
  params,
  searchParams,
}: {
  params: Promise<{ doc?: string[] }>
  searchParams?: Promise<{ version?: string | string[] }>
}) {
  const [locale, t, resolvedParams, resolvedSearch] = await Promise.all([
    getLocale(),
    getTranslations(),
    params,
    searchParams ?? Promise.resolve({} as { version?: string | string[] }),
  ])
  const resolution = resolveLegalDoc(resolvedParams.doc)
  if (resolution.status === 'unavailable') {
    notFound()
  }
  const rawVersion = Array.isArray(resolvedSearch.version) ? resolvedSearch.version[0] : resolvedSearch.version
  const trimmedVersion = typeof rawVersion === 'string' ? rawVersion.trim() : ''
  if (trimmedVersion && !/^[A-Za-z0-9._-]{1,64}$/.test(trimmedVersion)) {
    notFound()
  }

  return (
    <WwwLegalPage
      locale={locale}
      docSegments={resolvedParams.doc}
      requestedVersion={trimmedVersion || null}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    />
  )
}
