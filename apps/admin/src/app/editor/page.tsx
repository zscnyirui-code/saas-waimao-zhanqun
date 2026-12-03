import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { EditorClient } from './editor-client'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'

export const dynamic = 'force-dynamic'

export default async function EditorPage() {
  await requireSession()
  const t = await getTranslations('editor')
  const locale: EditorLocale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const page = demoHomePage(locale)
  return (
    <AppShell current="/editor" title={t('title')}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{t('title')}</h1>
      <p className="mt-1 text-sm text-ink-muted">{t('localDemo')}</p>
      <EditorClient initialPage={page} locale={locale} requiredBlockIds={requiredBlockIdsOf(page)} />
    </AppShell>
  )
}
