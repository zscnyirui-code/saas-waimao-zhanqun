import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LiveChatConsole } from '@/components/live-chat-console'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 手机后台 M07「实时客服接管与快捷回复」（Figma 2:3 · 49:192） */
export default async function MobileChatPage() {
  await requireSession()
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/live-chat" title={copy.title}>
      <div data-mobile-page="chat" className="mx-auto w-full max-w-2xl space-y-4">
        <h1 className="sr-only md:not-sr-only md:text-lg md:font-bold md:text-ink">{copy.title}</h1>
        <LiveChatConsole locale={locale} />
      </div>
    </AppShell>
  )
}
