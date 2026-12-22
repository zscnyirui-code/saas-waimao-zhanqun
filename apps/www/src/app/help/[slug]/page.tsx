import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { getHelpArticleBySlug, STATIC_HELP_ARTICLE_SLUGS } from '@/components/detail-pages/detail-pages-model'
import { HelpArticleDetailView } from '@/components/detail-pages/help-article-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export function generateStaticParams(): Array<{ slug: string }> {
  return STATIC_HELP_ARTICLE_SLUGS.map((slug) => ({ slug }))
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const [locale, { slug }] = await Promise.all([getLocale(), params])
  const article = getHelpArticleBySlug(slug, locale)
  if (!article) {
    notFound()
  }
  const helpCopy = getWwwCopy(locale).pages.help
  return {
    title: `${article.title} · ${helpCopy.title}`,
    description: article.summary,
    alternates: {
      canonical: `/help/${article.slug}`,
    },
  }
}

export default async function HelpArticleDetailRoute({ params }: { params: Promise<{ slug: string }> }) {
  const [locale, t, { slug }] = await Promise.all([getLocale(), getTranslations(), params])
  const article = getHelpArticleBySlug(slug, locale)
  if (!article) {
    notFound()
  }

  return (
    <HelpArticleDetailView
      locale={locale}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      article={article}
    />
  )
}
