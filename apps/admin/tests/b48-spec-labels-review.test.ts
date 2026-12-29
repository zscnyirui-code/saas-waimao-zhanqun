// Which labels publishing may rename, and which labels still count as the reviewed article.
import { describe, expect, it } from 'vitest'
import { buildArticlePage, findArticleLiveReleaseId } from '@/server/marketing-evidence'
import { isStoredKeyLabel } from '@/server/spec-names'

const FACT = '0b48a000-0000-4000-8000-000000000001'
const article = { contentKind: 'GUIDE', locale: 'zh-CN', title: '说明', summary: '', bodyMarkdown: '正文', gatedDownload: null } as never

describe('labels publishing may rename', () => {
  it('leaves a word the merchant typed for a platform field', () => {
    for (const [label, key] of [
      ['Weight', 'weight'],
      ['Material', 'material'],
      ['Dimensions', 'dimensions'],
      ['Wattage', 'wattage'],
    ] as const)
      expect(isStoredKeyLabel(label, key), key).toBe(false)
  })

  it('knows the forms older versions stored', () => {
    expect(isStoredKeyLabel('country of origin', 'country_of_origin')).toBe(true)
    expect(isStoredKeyLabel('x ip rating', 'x_ip_rating')).toBe(true)
    expect(isStoredKeyLabel('X ip rating', 'x_ip_rating')).toBe(true)
  })
})

describe('an article that was live stays reported as live', () => {
  const liveWith = async (label: string, key: string, names: Record<string, string> | null, title?: string) => {
    const document = buildArticlePage(article, [{ id: FACT, attributeKey: key, names }]) as unknown as {
      root: { props: { title: string } }
      content: { props: { id: string; source?: { rows: { label: string }[] } } }[]
    }
    if (title) document.root.props.title = title
    const row = document.content.find((b) => b.props.id === 'article-facts')?.props.source?.rows[0]
    if (row) row.label = label
    const settings = { textTranslations: { 'zh-CN': { 'Drop test': '跌落测试' } } }
    const tx = {
      query: async (sql: string) => ({
        rows: /content_article_fact/.test(sql)
          ? [{ fact_id: FACT, attribute_key: key, names }]
          : /content_article_kb_citation/.test(sql)
            ? []
            : /textTranslations|settings/.test(sql)
              ? [{ current: settings, released: settings }]
              : [{ release_id: 'live', document }],
      }),
    }
    return findArticleLiveReleaseId(tx as never, 'tenant', 'article', 'page', article)
  }

  it('when publishing wrote the translation of a field named in one language', async () => {
    expect(await liveWith('跌落测试', 'x_drop_test', { en: 'Drop test' })).toBe('live')
    expect(await liveWith('Drop test', 'x_drop_test', { en: 'Drop test' })).toBe('live')
  })

  it('when the release holds what an older version stored', async () => {
    expect(await liveWith('X drop test', 'x_drop_test', { en: 'Drop test' })).toBe('live')
    expect(await liveWith('Power', 'power', null)).toBe('live')
  })

  it('but not when the live page is titled otherwise', async () => {
    expect(await liveWith('Power', 'power', null, '另一个标题')).toBeNull()
  })

  it('but not when the label says something else', async () => {
    expect(await liveWith('Another claim', 'x_drop_test', { en: 'Drop test' })).toBeNull()
  })
})
