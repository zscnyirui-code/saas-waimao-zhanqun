import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { loadLiveChatThreadsSnapshot } from '@/server/live-chat-pg'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { MobileChatView } from './mobile-chat-view'

export const dynamic = 'force-dynamic'

/** 手机后台 M07「实时客服接管与快捷回复」（Figma 2:3 · 49:192） */
export default async function MobileChatPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, params, snapshot] = await Promise.all([getLocale(), searchParams, loadLiveChatThreadsSnapshot(session)])
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/live-chat" title={copy.title}>
      <MobileChatView
        locale={locale}
        initialState={parseMobileViewState(params.state)}
        liveThreads={snapshot.connected && snapshot.threads.length > 0 ? snapshot.threads : undefined}
        canReply={snapshot.canReply}
      />
    </AppShell>
  )
}
