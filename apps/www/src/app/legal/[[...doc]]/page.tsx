import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { resolveLegalDoc, WwwLegalPage } from '@/components/www-legal-page'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'
import { resolveApprovedLegalEdition } from '@/server/legal-edition'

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
 * 任何伪造或格式非法的 `?version=` 一律返回 404，严禁回显未核验参数。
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

  const edition = resolveApprovedLegalEdition(resolution.slug, resolvedSearch.version)
  if (edition.status === 'not_found') {
    notFound()
  }

  return (
    <WwwLegalPage
      locale={locale}
      docSegments={resolvedParams.doc}
      requestedVersion={edition.version}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    />
  )
}
