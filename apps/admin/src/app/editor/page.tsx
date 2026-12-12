import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { type LoadHomeResult, loadHomeDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { loadSiteTheme } from '@/server/site-theme'
import { CreateHome } from './create-home'
import { EditorClient } from './editor-client'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'

export const dynamic = 'force-dynamic'

export default async function EditorPage() {
  const session = await requireSession()
  const t = await getTranslations('editor')
  const locale: EditorLocale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  // 数据库不可用（连不上、查询失败）或没有站点：退回本机演示模式
  let loaded: LoadHomeResult | null = null
  try {
    loaded = await loadHomeDraft(await getDb(), session, locale)
  } catch {
    loaded = null
  }

  let body: React.ReactNode
  let note: string
  if (loaded?.status === 'ok' && loaded.page) {
    note = t('dbMode')
    const initialTheme = await loadSiteTheme(await getDb(), session, loaded.siteId, locale).catch(() => null)
    body = (
      <EditorClient
        key={loaded.siteId}
        initialPage={loaded.page}
        locale={locale}
        requiredBlockIds={requiredBlockIdsOf(loaded.page)}
        persisted={{ pageId: loaded.pageId, siteId: loaded.siteId, draftVersion: loaded.draftVersion }}
        initialTheme={initialTheme?.ok ? initialTheme : undefined}
        factValues={loaded.factValues}
      />
    )
  } else if (loaded?.status === 'no_page') {
    note = t('dbMode')
    body = <CreateHome siteId={loaded.siteId} locale={locale} />
  } else if (loaded?.status === 'ok') {
    // 首页存在但还没有这门语言：不凭空造内容，提示去别的语言或联系支持
    note = t('dbMode')
    body = <p className="mt-6 text-sm">{t('noLocalePage')}</p>
  } else {
    note = t('notConnected')
    const page = demoHomePage(locale)
    body = <EditorClient initialPage={page} locale={locale} requiredBlockIds={requiredBlockIdsOf(page)} />
  }
  return (
    <AppShell current="/editor" title={t('title')}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{t('title')}</h1>
      <p className="mt-1 text-sm text-ink-muted" role="status">
        {note}
      </p>
      {body}
    </AppShell>
  )
}
