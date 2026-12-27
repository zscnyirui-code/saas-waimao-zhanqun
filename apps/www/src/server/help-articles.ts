// Help articles published from Ops. Read on every request, so publishing and withdrawing take effect at once.
import { guidePlainText } from '@platform/core/guide-markdown'
import { getWwwDb, hasConfiguredWwwDatabase } from './db'

export interface PublicHelpArticle {
  readonly slug: string
  readonly title: string
  readonly body: string
}

const READ_LIMIT_MS = 2000

/** An unreachable or stuck database gives an empty list: the articles built into the site keep working. */
export async function readPublicHelpArticles(locale: string, slug: string | null = null): Promise<readonly PublicHelpArticle[]> {
  if (!hasConfiguredWwwDatabase()) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = readFromDb(locale, slug)
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), READ_LIMIT_MS)
    })
    return await Promise.race([read, limit])
  } catch (error) {
    console.error('help articles could not be read', error)
    return []
  } finally {
    clearTimeout(timer)
  }
}

async function readFromDb(locale: string, slug: string | null): Promise<readonly PublicHelpArticle[]> {
  const db = await getWwwDb()
  return db.asAuth({}, async (tx) => {
    const res = await tx.query<PublicHelpArticle>('SELECT slug, title, body_md AS body FROM a7_public_help_articles($1, $2)', [
      locale === 'en' ? 'en' : 'zh-CN',
      slug,
    ])
    return res.rows
  })
}

export function helpExcerpt(body: string): string {
  return guidePlainText(body).slice(0, 160)
}
