// Help articles published from Ops. Read on every request, so publishing and withdrawing take effect at once.
import { getWwwDb, hasConfiguredWwwDatabase } from './db'

export interface PublicHelpArticle {
  readonly slug: string
  readonly title: string
  readonly body: string
}

/** An unreachable database gives an empty list: the articles built into the site keep working. */
export async function readPublicHelpArticles(locale: string, slug: string | null = null): Promise<readonly PublicHelpArticle[]> {
  if (!hasConfiguredWwwDatabase()) return []
  try {
    const db = await getWwwDb()
    return await db.asAuth({}, async (tx) => {
      const res = await tx.query<PublicHelpArticle>('SELECT slug, title, body_md AS body FROM a7_public_help_articles($1, $2)', [
        locale === 'en' ? 'en' : 'zh-CN',
        slug,
      ])
      return res.rows
    })
  } catch (error) {
    console.error('help articles could not be read', error)
    return []
  }
}

export function helpExcerpt(body: string): string {
  return body
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}
