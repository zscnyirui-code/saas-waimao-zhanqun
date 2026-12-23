// F6 文章与 F8 落地页的发布依据：引用哪些已确认事实、生成什么站点页面、当前线上版本里有没有这份内容。
// 线上版本以 site.current_release_id 指向的 LIVE 版本所冻结的 site_spec_version.spec.pages 为准，不看草稿。
import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { isClaimConfirmedByFacts } from '@/app/seo/meta-persist/seo-claim-guard'
import { inspectTextForHardcodedClaims } from '@/components/editor/fact-guard'
import { deepEqual } from '@/editor/tree'
import { displayFactValue } from './pages.ts'

export interface ArticleContent {
  readonly contentKind: string
  readonly locale: string
  readonly title: string
  readonly summary: string
  readonly bodyMarkdown: string
  readonly gatedDownload: boolean
}

export interface UsableFact {
  readonly id: string
  readonly attributeKey: string
  readonly value: unknown
  readonly unit: string | null
  readonly confirmedAt: string
}

export function articleContentSha256(a: ArticleContent): string {
  return createHash('sha256')
    .update(JSON.stringify([a.contentKind, a.locale, a.title, a.summary, a.bodyMarkdown, a.gatedDownload]))
    .digest('hex')
}

/** 本租户已确认且按 UTC 日界未到期的事实；ids 为空时取最近确认的 100 条供挑选 */
export async function loadUsableFacts(tx: Tx, tenantId: string, ids: readonly string[] | null): Promise<UsableFact[]> {
  const res = await tx.query<{ id: string; attribute_key: string; value: unknown; unit: string | null; confirmed_at: string }>(
    `SELECT id::text AS id, attribute_key, value, unit, confirmed_at::text AS confirmed_at
       FROM fact
      WHERE tenant_id = $1::uuid AND status = 'CONFIRMED'
        AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
        AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
      ORDER BY confirmed_at DESC, id
      LIMIT 100`,
    [tenantId, ids],
  )
  return res.rows.map((r) => ({ id: r.id, attributeKey: r.attribute_key, value: r.value, unit: r.unit, confirmedAt: r.confirmed_at }))
}

export function factLabel(attributeKey: string): string {
  const words = attributeKey.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function factText(fact: Pick<UsableFact, 'value' | 'unit'>): string {
  const text = displayFactValue(fact.value)
  return fact.unit && !text.endsWith(fact.unit) ? `${text} ${fact.unit}` : text
}

/** 文章里写了、但所选事实支持不了的认证与数值 */
export function unsupportedClaims(article: ArticleContent, facts: readonly UsableFact[]): string[] {
  const confirmed = facts.flatMap((f) => {
    const text = factText(f)
    const words = f.attributeKey.split('_')
    // warranty_months = 36 months：正文通常写 “36 months warranty” 或 “warranty 36 months”，键名里的单位不会重复一遍
    const topic = words.filter((w) => !text.toLowerCase().split(/\s+/).includes(w)).join(' ')
    return [text, `${words.join(' ')} ${text}`, `${topic} ${text}`, `${text} ${topic}`, `${text} of ${topic}`]
  })
  return inspectTextForHardcodedClaims([article.title, article.summary, article.bodyMarkdown].join('\n'))
    .map((c) => c.matched)
    .filter((claim) => !isClaimConfirmedByFacts(claim, confirmed))
}

type RichBlock = { type: 'p'; children: { text: string }[] } | { type: 'h'; level: 2 | 3; children: { text: string }[] }

function articleBlocks(a: ArticleContent): RichBlock[] {
  // 门禁资料的公开页面只放摘要，正文留给留资之后
  const source = a.gatedDownload || a.bodyMarkdown === a.summary ? a.summary : `${a.summary}\n${a.bodyMarkdown}`
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const heading = /^(#{1,6})\s+(.+)$/.exec(line)
      return heading
        ? { type: 'h', level: heading[1] && heading[1].length > 2 ? 3 : 2, children: [{ text: heading[2] ?? '' }] }
        : { type: 'p', children: [{ text: line }] }
    })
}

export function buildArticlePage(a: ArticleContent, facts: readonly Pick<UsableFact, 'id' | 'attributeKey'>[]): PageData {
  const rows = [...facts].sort((x, y) => (x.id < y.id ? -1 : 1)).map((f) => ({ label: factLabel(f.attributeKey).slice(0, 80), value: { $fact: f.id } }))
  const fitTitle = (max: number): string => (a.title.length > max ? `${a.title.slice(0, max - 1)}…` : a.title)
  return {
    root: { props: { title: fitTitle(120) } },
    content: [
      { type: 'Hero', props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'article-hero', headline: fitTitle(90) } },
      { type: 'RichText', props: { id: 'article-content', content: { blocks: articleBlocks(a) }, width: 'normal' } },
      { type: 'SpecTable', props: { id: 'article-facts', source: { kind: 'rows', rows }, striped: true } },
      { type: 'InquiryForm', props: { ...structuredClone(coreRegistry.get('InquiryForm')?.defaults ?? {}), id: 'form-main' } },
    ],
  } as unknown as PageData
}

export interface LiveReleasePage {
  readonly releaseId: string
  readonly document: PageData
}

export async function findLiveReleasePage(tx: Tx, tenantId: string, pageId: string, locale: string | null = null): Promise<LiveReleasePage | null> {
  const res = await tx.query<{ release_id: string; document: PageData }>(
    `SELECT r.id::text AS release_id, p.entry -> 'document' AS document
       FROM site s
       JOIN site_release r ON r.tenant_id = s.tenant_id AND r.site_id = s.id AND r.id = s.current_release_id AND r.status = 'LIVE'
       JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS p(entry)
      WHERE s.tenant_id = $1::uuid AND p.entry ->> 'id' = $2 AND ($3::text IS NULL OR p.entry ->> 'locale' = $3)
      LIMIT 1`,
    [tenantId, pageId, locale],
  )
  const row = res.rows[0]
  return row ? { releaseId: row.release_id, document: row.document } : null
}

/** 线上页面仍是审核过的那份：标题、正文、事实表三处一致且没有被隐藏；版式和其他区块允许商户调整 */
function showsReviewedArticle(document: PageData, reviewed: PageData): boolean {
  if (document.root?.props?.title !== reviewed.root?.props?.title) return false
  return reviewed.content.slice(1, 3).every((want) => {
    const got = document.content.find((b) => b.props.id === want.props.id)
    const key = want.type === 'RichText' ? 'content' : 'source'
    return (
      got !== undefined &&
      (got.props as { hidden?: unknown }).hidden !== true &&
      deepEqual((got.props as Record<string, unknown>)[key], (want.props as Record<string, unknown>)[key])
    )
  })
}

/** 含有这篇审核过的内容的当前线上版本；没有就是 null */
export async function findArticleLiveReleaseId(
  tx: Tx,
  tenantId: string,
  articleId: string,
  sitePageId: string | null,
  article: ArticleContent,
): Promise<string | null> {
  if (!sitePageId) return null
  const live = await findLiveReleasePage(tx, tenantId, sitePageId, article.locale)
  if (!live) return null
  const facts = await tx.query<{ fact_id: string; attribute_key: string }>(
    'SELECT fact_id::text AS fact_id, attribute_key FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid',
    [tenantId, articleId],
  )
  const reviewed = buildArticlePage(
    article,
    facts.rows.map((f) => ({ id: f.fact_id, attributeKey: f.attribute_key })),
  )
  return showsReviewedArticle(live.document, reviewed) ? live.releaseId : null
}

export async function readTenantSite(tx: Tx, tenantId: string): Promise<{ readonly defaultLocale: SiteLocale; readonly locales: readonly string[] } | null> {
  const res = await tx.query<{ default_locale: SiteLocale; locales: string[] }>('SELECT default_locale, locales FROM site WHERE tenant_id = $1::uuid', [
    tenantId,
  ])
  const row = res.rows[0]
  return row ? { defaultLocale: row.default_locale, locales: row.locales } : null
}
