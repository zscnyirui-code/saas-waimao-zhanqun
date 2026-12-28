import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { currentSession } from '@/server/session'

const COPY = {
  en: { title: 'Page not found', body: 'The address is wrong, or what it pointed to is no longer here.', home: 'Back to Home' },
  'zh-CN': { title: '找不到这个页面', body: '网址有误，或它指向的内容已经不在了。', home: '回到首页' },
}

/** Replaces the framework's bare 404, which had no way back into the admin. */
export default async function NotFound() {
  const copy = COPY[(await getLocale()) === 'en' ? 'en' : 'zh-CN']
  const content = (
    <div className="max-w-xl space-y-3">
      <h1 className="type-h1 text-ink">{copy.title}</h1>
      <p className="type-body text-ink-muted">{copy.body}</p>
      <Button asChild>
        <Link href="/">{copy.home}</Link>
      </Button>
    </div>
  )
  // the shell brings the menu; it needs a signed-in member
  if (!(await currentSession().catch(() => null))) return <main className="p-6">{content}</main>
  return (
    <AppShell current="" title={copy.title}>
      {content}
    </AppShell>
  )
}
