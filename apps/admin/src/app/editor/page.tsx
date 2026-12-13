import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { type LoadHomeResult, loadHomeDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { CreateHome } from './create-home'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'
import { EditorClient } from './editor-client'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { SavedVersions } from './saved-versions'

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
    body = (
      <EditorClient
        initialPage={loaded.page}
        locale={locale}
        requiredBlockIds={requiredBlockIdsOf(loaded.page)}
        persisted={{ pageId: loaded.pageId, draftVersion: loaded.draftVersion }}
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
      {loaded?.status === 'ok' && loaded.page ? (
        // 历史仅属于本次服务端加载。刷新或切换成员、页面、语言时丢弃旧结果，不把会话标识传给客户端。
        <SavedVersions key={randomUUID()} pageId={loaded.pageId} locale={locale} copy={locale === 'en' ? en : zhCN} />
      ) : null}
      {body}
    </AppShell>
  )
}
