import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { PostDrafts } from './post-drafts'

export const dynamic = 'force-dynamic'

export default async function MarketingPostsPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('marketingPosts')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/marketing/posts" title={title}>
      <PostDrafts locale={locale} />
    </AppShell>
  )
}
