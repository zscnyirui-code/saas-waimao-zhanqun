import { getBuiltinDemo } from '@platform/renderer/builtin-demos'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { DemoDetailView } from '@/components/detail-pages/demo-detail-view'
import { getTemplateDetailBySlug, STATIC_TEMPLATE_SLUGS } from '@/components/detail-pages/detail-pages-model'
import { TemplateDetailView } from '@/components/detail-pages/template-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export function generateStaticParams(): Array<{ slug: string }> {
  return STATIC_TEMPLATE_SLUGS.map((slug) => ({ slug }))
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const [locale, { slug }] = await Promise.all([getLocale(), params])
  const demo = getBuiltinDemo(slug)
  if (demo) {
    const copy = getWwwCopy(locale).pages.templates
    // a sample site, kept out of search engines
    return {
      title: `${demo.name[locale === 'zh-CN' ? 'zh-CN' : 'en']} · ${copy.title}`,
      description: copy.demos.note,
      robots: { index: false, follow: false },
    }
  }
  const template = getTemplateDetailBySlug(slug, locale)
  if (!template) {
    notFound()
  }
  const templatesCopy = getWwwCopy(locale).pages.templates
  return {
    title: `${template.title} · ${templatesCopy.title}`,
    description: template.summary,
    alternates: {
      canonical: `/templates/${template.slug}`,
    },
  }
}

export default async function TemplateDetailRoute({ params }: { params: Promise<{ slug: string }> }) {
  const [locale, t, { slug }] = await Promise.all([getLocale(), getTranslations(), params])
  const demo = getBuiltinDemo(slug)
  if (demo) {
    return (
      <DemoDetailView locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} demo={demo} />
    )
  }
  const template = getTemplateDetailBySlug(slug, locale)
  if (!template) {
    notFound()
  }

  return (
    <TemplateDetailView
      locale={locale}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      template={template}
    />
  )
}
