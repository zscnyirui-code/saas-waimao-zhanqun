import { isAppError } from '@platform/core'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { type PostConversion, readPostConversion } from '@/server/social-post-conversion-pg'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { PostResults } from './post-results'

export const dynamic = 'force-dynamic'

export default async function SocialPostResultsPage() {
  const session = await requireSession()
  const copy = (await getLocale()) === 'en' ? en : zhCN
  const rootDomain = process.env.PLATFORM_SITE_ROOT_DOMAIN?.trim() || 'residential-agent.com'
  let posts: PostConversion[] | null = null
  let problem = copy.unavailable
  try {
    posts = await readPostConversion(await getDb(), session, rootDomain)
  } catch (error) {
    if (isAppError(error) && error.code === 'forbidden') problem = copy.forbidden
  }

  return (
    <AppShell current="/analytics" title={copy.title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{copy.title}</h1>
      {posts ? (
        <>
          <p className="mt-2 max-w-5xl text-sm">{copy.intro}</p>
          <p className="mt-1 mb-4 max-w-5xl text-sm text-ink-muted">{copy.scope}</p>
          <PostResults copy={copy} posts={posts} />
        </>
      ) : (
        <p role="alert" className="mt-4 text-sm">
          {problem}
        </p>
      )}
    </AppShell>
  )
}
