import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { Changelog } from './changelog'
import en from './en.json'
import { LogoPreflight } from './logo-preflight'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('settings')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/settings" title={title}>
      <div className="mx-auto max-w-3xl space-y-6">
        <h1 className="type-h1 sr-only md:not-sr-only">{title}</h1>
        {/* 服务端重建视图时丢弃旧内容和请求，不把成员信息传给客户端。 */}
        <Changelog key={randomUUID()} locale={locale} t={locale === 'en' ? en : zhCN} />
        <LogoPreflight key={randomUUID()} locale={locale} />
      </div>
    </AppShell>
  )
}
