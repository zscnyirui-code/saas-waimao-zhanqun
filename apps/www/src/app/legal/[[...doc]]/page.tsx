import type { Metadata } from 'next'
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
export default async function LegalDocRoute({ params }: { params: Promise<{ doc?: string[] }> }) {
  const [locale, t, resolvedParams] = await Promise.all([getLocale(), getTranslations(), params])

  return (
    <WwwLegalPage
      locale={locale}
      docSegments={resolvedParams.doc}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    />
  )
}
