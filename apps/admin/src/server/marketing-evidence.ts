// F6 文章与 F8 落地页的发布依据：引用哪些已确认事实与平台行业知识库、生成什么站点页面、跨站独特性比对与线上版本核对。
// 线上版本以 site.current_release_id 指向的 LIVE 版本所冻结的 site_spec_version.spec.pages 为准，不看草稿。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { parseIndustry } from '@platform/core/industries'
import type { Db, Tx } from '@platform/db'
import { coreRegistry, type PageData, safeUrl } from '@platform/sitespec'
import { isClaimConfirmedByFacts } from '../app/seo/meta-persist/seo-claim-guard.ts'
import { inspectTextForHardcodedClaims } from '../components/editor/fact-guard.ts'
import { deepEqual } from '../editor/tree.ts'
import { certificateName } from '../lib/fact-attributes.ts'
import { classifyHighRiskCategory, isInternalFact } from '../lib/fact-evidence-rule.ts'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim.ts'
import { displayFactValue } from './pages.ts'
import { withOwnNameTranslation } from './site-own-texts.ts'
import { buyerSpecName, capitalisedKeyLabel } from './spec-names.ts'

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
  /** the merchant's names for a field of their own */
  readonly names?: Readonly<Partial<Record<string, string>>> | null
}

export interface IndustryKbEntry {
  readonly id: string
  readonly packCode: 'lighting' | 'small_appliance' | 'common'
  readonly title: string
  readonly claimText: string
  readonly sourceOrg: string
  readonly standardCode: string
  readonly sourceUrlOrRef: string
}

export interface CitedKbSnapshot {
  readonly kbEntryId: string
  readonly standardCode: string
  readonly sourceOrg: string
  readonly sourceTitle: string
  readonly claimSnapshot: string
}

export type CampaignTemplateKey = 'PRODUCT_LAUNCH' | 'TRADE_SHOW_BOOTH' | 'SEASONAL_PROMO'

export interface CampaignSocialPostItem {
  readonly platform: 'LINKEDIN' | 'FACEBOOK' | 'X'
  readonly copy: string
  readonly trackingUrl: string
}

export const CROSS_SITE_SIMILARITY_LIMIT = 70

/** F6-02 平台维护的行业知识库目录：仅描述客观国际工程标准与法规条款，零虚构商户证书 */
export const INDUSTRY_KNOWLEDGE_BASE: readonly IndustryKbEntry[] = [
  {
    id: 'kb-iec-60598-1',
    packCode: 'lighting',
    title: 'General Safety & Thermal Endurance Requirements for Luminaires',
    claimText:
      'IEC 60598-1 specifies general construction, creepage and clearance distances, earthing continuity, and thermal endurance test criteria for luminaires.',
    sourceOrg: 'IEC (International Electrotechnical Commission)',
    standardCode: 'IEC 60598-1',
    sourceUrlOrRef: 'IEC 60598-1:2024 Clause 4 & Clause 12',
  },
  {
    id: 'kb-en-12464-1',
    packCode: 'lighting',
    title: 'Light and Lighting — Lighting of Work Places (Indoor)',
    claimText: 'EN 12464-1 defines maintained illuminance and discomfort glare limits (such as UGR <= 19 for office and reading tasks) for indoor workplaces.',
    sourceOrg: 'CEN (European Committee for Standardization)',
    standardCode: 'EN 12464-1',
    sourceUrlOrRef: 'EN 12464-1:2021 Section 5 & Table 6',
  },
  {
    id: 'kb-iec-62386-dali2',
    packCode: 'lighting',
    title: 'Digital Addressable Lighting Interface (DALI-2) & Control Gear',
    claimText:
      'IEC 62386 and IEC 62384 establish digital bus timing, logarithmic dimming curves, and DC/AC electronic control gear performance for LED modules.',
    sourceOrg: 'IEC / DiiA (DALI Alliance)',
    standardCode: 'IEC 62386 / IEC 62384',
    sourceUrlOrRef: 'IEC 62386-101 / IEC 62386-102 / IEC 62384:2020',
  },
  {
    id: 'kb-iec-60529-ip',
    packCode: 'lighting',
    title: 'Degrees of Protection Provided by Enclosures (IP65 / IP66 Code)',
    claimText:
      'IEC 60529 defines dust-tight enclosure sealing (IP6X) and water-jet ingress testing methods (IP65 / IP66) for industrial and outdoor luminaires.',
    sourceOrg: 'IEC (International Electrotechnical Commission)',
    standardCode: 'IEC 60529',
    sourceUrlOrRef: 'IEC 60529:1989+AMD1:1999+AMD2:2013 Clauses 13–14',
  },
  {
    id: 'kb-iec-60335-1',
    packCode: 'small_appliance',
    title: 'Household and Similar Electrical Appliances — Safety General Requirements',
    claimText:
      'IEC 60335-1 defines protection against electric shock, abnormal operation, moisture resistance, and leakage current limits for household appliances.',
    sourceOrg: 'IEC (International Electrotechnical Commission)',
    standardCode: 'IEC 60335-1',
    sourceUrlOrRef: 'IEC 60335-1:2020 Edition 6.0',
  },
  {
    id: 'kb-iec-60730-1',
    packCode: 'small_appliance',
    title: 'Automatic Electrical Controls for Household and Similar Use',
    claimText: 'IEC 60730-1 specifies thermal cut-out, thermostat endurance, and electronic control functional safety classes for small electrical appliances.',
    sourceOrg: 'IEC (International Electrotechnical Commission)',
    standardCode: 'IEC 60730-1',
    sourceUrlOrRef: 'IEC 60730-1:2022 Edition 6.0',
  },
  {
    id: 'kb-rohs-2011-65-eu',
    packCode: 'common',
    title: 'EU Restriction of Hazardous Substances in Electrical and Electronic Equipment',
    claimText:
      'Directive 2011/65/EU (RoHS) and (EU) 2015/863 restrict homogeneous concentration limits of Pb, Hg, Cd, Cr(VI), PBB, PBDE, and four phthalates in EEE.',
    sourceOrg: 'European Parliament and Council of the European Union',
    standardCode: 'RoHS 2011/65/EU',
    sourceUrlOrRef: 'OJ L 174 Directive 2011/65/EU Annex II',
  },
  {
    id: 'kb-ce-lvd-2014-35-eu',
    packCode: 'common',
    title: 'EU Low Voltage Directive Technical Documentation & Conformity Framework',
    claimText:
      'Directive 2014/35/EU (CE LVD) sets technical file, risk assessment, and harmonized standard conformity rules for equipment within 50–1000 V AC or 75–1500 V DC.',
    sourceOrg: 'European Parliament and Council of the European Union',
    standardCode: 'CE LVD 2014/35/EU',
    sourceUrlOrRef: 'OJ L 96 Directive 2014/35/EU Annex III',
  },
]

export function listIndustryKnowledgeBase(packCode?: string | null): readonly IndustryKbEntry[] {
  const normalized = (packCode ?? '').trim().toLowerCase()
  // a trade without entries of its own gets the common ones, never another trade's
  if (parseIndustry(normalized)) {
    return INDUSTRY_KNOWLEDGE_BASE.filter((entry) => entry.packCode === normalized || entry.packCode === 'common')
  }
  return INDUSTRY_KNOWLEDGE_BASE
}

export function resolveIndustryKbEntries(ids: readonly string[], packCode?: string | null): IndustryKbEntry[] | null {
  if (ids.length === 0) return []
  const allowed = new Map(listIndustryKnowledgeBase(packCode).map((entry) => [entry.id, entry]))
  const out: IndustryKbEntry[] = []
  for (const rawId of ids) {
    const found = allowed.get(rawId.trim())
    if (!found) return null
    out.push(found)
  }
  return out
}

export function toCitedKbSnapshot(entry: IndustryKbEntry): CitedKbSnapshot {
  return {
    kbEntryId: entry.id,
    standardCode: entry.standardCode,
    sourceOrg: entry.sourceOrg,
    sourceTitle: entry.title,
    claimSnapshot: entry.claimText,
  }
}

export function kbCitationLine(citation: CitedKbSnapshot, locale: string): string {
  return `${locale === 'zh-CN' ? '出处' : 'Source'}: ${citation.sourceOrg} · ${citation.standardCode} — ${citation.sourceTitle}`
}

export function articleContentSha256(a: ArticleContent): string {
  return createHash('sha256')
    .update(JSON.stringify([a.contentKind, a.locale, a.title, a.summary, a.bodyMarkdown, a.gatedDownload]))
    .digest('hex')
}

interface CitableRow {
  id: string
  attribute_key: string
  value: unknown
  unit: string | null
  confirmed_at: string
  risk_level: string
  own_claim: boolean
}

/** A certification nobody has checked in the merchant's name (B2-09): it may not be cited or written about. */
const uncheckedClaim = (row: { attribute_key: string; risk_level: string; own_claim: boolean }) =>
  !row.own_claim && classifyHighRiskCategory({ attributeKey: row.attribute_key, riskLevel: row.risk_level }) === 'certification'

/** The confirmed certifications of this workspace that are not checked, by the name the merchant reads. */
export async function uncheckedCertifications(tx: Tx, tenantId: string): Promise<readonly { id: string; name: string; value: string }[]> {
  const res = await tx.query<CitableRow & { names: Partial<Record<string, string>> | null; buyer_visible: boolean | null }>(
    `SELECT f.id::text AS id, f.attribute_key, f.value, f.unit, f.confirmed_at::text AS confirmed_at, f.risk_level, d.names, d.buyer_visible,
            ${OWN_CLAIM_SHOWN_SQL} AS own_claim
       FROM fact f
       LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'
        AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [tenantId],
  )
  return res.rows.filter(uncheckedClaim).map((r) => ({
    id: r.id,
    name: r.names?.['zh-CN'] ?? r.names?.en ?? certificateName(r.attribute_key) ?? factLabel(r.attribute_key),
    value: factText({ value: r.value, unit: r.unit }),
  }))
}

/** 本租户已确认且按 UTC 日界未到期的事实（未核对的认证声明除外）；ids 为空时取最近确认的 100 条供挑选 */
export async function loadUsableFacts(tx: Tx, tenantId: string, ids: readonly string[] | null): Promise<UsableFact[]> {
  if (ids !== null && ids.length === 0) return []
  const res = await tx.query<CitableRow & { names: Partial<Record<string, string>> | null; buyer_visible: boolean | null }>(
    `SELECT f.id::text AS id, f.attribute_key, f.value, f.unit, f.confirmed_at::text AS confirmed_at, f.risk_level, d.names, d.buyer_visible,
            ${OWN_CLAIM_SHOWN_SQL} AS own_claim
       FROM fact f
       LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'
        AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
        AND ($2::uuid[] IS NULL OR f.id = ANY($2::uuid[]))
      ORDER BY f.confirmed_at DESC, f.id
      LIMIT 100`,
    [tenantId, ids],
  )
  return res.rows
    .filter((r) => !uncheckedClaim(r) && !isInternalFact(r.attribute_key, r.names, r.buyer_visible))
    .map((r) => ({ id: r.id, attributeKey: r.attribute_key, value: r.value, unit: r.unit, confirmedAt: r.confirmed_at, names: r.names }))
}

export function factLabel(attributeKey: string): string {
  const words = attributeKey.replace(/^x_/, '').replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function factText(fact: Pick<UsableFact, 'value' | 'unit'>): string {
  const text = displayFactValue(fact.value)
  return fact.unit && !text.endsWith(fact.unit) ? `${text} ${fact.unit}` : text
}

const FIRST_PERSON_CERT_OWNERSHIP_PATTERNS: readonly RegExp[] = [
  /\b(?:our|we)\s+(?:(?:plant|factory|company|workshop|facility|products?)\s+)?(?:holds?|have|has|passed|obtained|earned|is|are)\s+(?:[a-z-]+\s+){0,2}(?:ISO\s*\d{4,5}|IATF\s*16949|CE|RoHS|UL|cUL|ETL|FCC|FDA|UKCA|TÜV|TUV|SGS|BSCI)\b/gi,
  /(?:我司|本厂|本公司|我们)(?:已)?(?:通过|获得|具备|持有)\s*[A-Za-z0-9-\s]{2,20}\s*(?:认证|体系认证|证书)/g,
]

const MERCHANT_CERT_BADGE_CLAIM_RE = /\b(?:certified|approved|marked|listed)\b|(?:通过|获得|具备|持有).*(?:认证|体系认证|证书)/i

/** 文章里写了、但所选商户事实与平台知识库条目支持不了的认证与数值（知识库只支撑客观标准解读，绝不替商户背书证书持有声明） */
export function unsupportedClaims(article: ArticleContent, facts: readonly UsableFact[], kbEntries: readonly CitedKbSnapshot[] = []): string[] {
  const confirmedFacts = facts.flatMap((f) => {
    const text = factText(f)
    const words = f.attributeKey.split('_')
    // warranty_months = 36 months：正文通常写 “36 months warranty” 或 “warranty 36 months”，键名里的单位不会重复一遍
    const topic = words.filter((w) => !text.toLowerCase().split(/\s+/).includes(w)).join(' ')
    return [text, `${words.join(' ')} ${text}`, `${topic} ${text}`, `${text} ${topic}`, `${text} of ${topic}`]
  })
  const confirmedKb = kbEntries.flatMap((kb) => [kb.standardCode, `${kb.standardCode} ${kb.sourceTitle}`, kb.claimSnapshot])
  const rawText = [article.title, article.summary, article.bodyMarkdown].join('\n')
  // 读者看到的是去掉标记后的文字：“MOQ **500** pcs” 与 “MOQ 500 pcs” 是同一句声称，两种写法都查
  const fullText = `${rawText}\n${rawText.split(/\r?\n/).map(plainInline).join('\n')}`

  const rejected: string[] = []
  const seen = new Set<string>()
  const push = (hit: string) => {
    const key = hit.trim().toLowerCase()
    if (!key || seen.has(key)) return
    seen.add(key)
    rejected.push(hit.trim())
  }

  for (const pattern of FIRST_PERSON_CERT_OWNERSHIP_PATTERNS) {
    for (const match of fullText.matchAll(pattern)) {
      const phrase = (match[0] ?? '').trim()
      if (!phrase) continue
      const innerClaims = inspectTextForHardcodedClaims(phrase)
      if (innerClaims.length === 0) {
        push(phrase)
      } else {
        for (const c of innerClaims) {
          if (!isClaimConfirmedByFacts(c.matched, confirmedFacts)) {
            push(c.matched)
          }
        }
      }
    }
  }

  for (const detected of inspectTextForHardcodedClaims(fullText)) {
    const claim = detected.matched
    if (isClaimConfirmedByFacts(claim, confirmedFacts)) continue
    // 知识库条目仅覆盖标准号与法规条款本身；凡声称“certified/通过某认证”或商户经营数值的，必须有本租户已确认事实
    if (!MERCHANT_CERT_BADGE_CLAIM_RE.test(claim) && detected.kind === 'certificate_claim' && isClaimConfirmedByFacts(claim, confirmedKb)) {
      continue
    }
    push(claim)
  }

  return rejected
}

const ENGLISH_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'your',
  'our',
  'are',
  'was',
  'were',
  'have',
  'has',
  'had',
  'will',
  'can',
  'how',
  'why',
  'what',
  'when',
  'where',
  'about',
  'over',
  'under',
  'onto',
  'per',
  'via',
  'all',
  'any',
  'not',
  'but',
  'use',
  'using',
])

function stemToken(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3)
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2)
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1)
  return word
}

/**
 * F6-04 归一化特征（shingles）提取：剥离型号/纯数字/停用词，生成词干与 3-gram 特征，
 * 使“只替换城市/产品词的批量模板页”跨站相似度 >= 70%。极短占位短句（< 10 个实词且 < 20 个汉字）不提取特征。
 */
export function computeArticleShingles(article: Pick<ArticleContent, 'title' | 'summary' | 'bodyMarkdown'>): string[] {
  const combined = [article.title, article.summary, article.bodyMarkdown === article.summary ? '' : article.bodyMarkdown]
    .filter((s) => s.trim().length > 0)
    .join(' ')
    .toLowerCase()
    .replace(/\b[a-z]{1,5}[-_]?\d{2,6}[a-z0-9-]*\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')

  const words = (combined.match(/[a-z]{3,}/g) ?? []).filter((w) => !ENGLISH_STOPWORDS.has(w)).map(stemToken)
  const cjkRuns = combined.match(/[\u4e00-\u9fff]+/g) ?? []
  const cjkJoined = cjkRuns.join('')

  if (words.length < 10 && cjkJoined.length < 20) {
    return []
  }

  const out = new Set<string>()
  for (const w of words) {
    out.add(`w:${w}`)
  }
  for (let i = 0; i + 2 < words.length; i++) {
    out.add(`w3:${words[i]}_${words[i + 1]}_${words[i + 2]}`)
  }
  for (let i = 0; i + 2 < cjkJoined.length; i++) {
    out.add(`c3:${cjkJoined.slice(i, i + 3)}`)
  }
  return [...out].slice(0, 400)
}

/** 与其他站点的文章、以及本站已发布的其他文章比对：同一站点里只换关键词的批量页面同样不放行 */
export async function checkArticleUniqueness(tx: Tx, tenantId: string, shingles: readonly string[], articleId: string | null = null): Promise<number> {
  if (shingles.length === 0) return 0
  const others = await tx.query<{ sim: number }>('SELECT f6_cross_site_max_similarity($1::uuid, $2::text[]) AS sim', [tenantId, [...shingles]])
  const own = await tx.query<{ shingles: string[] }>(
    `SELECT shingles FROM content_hub_article
      WHERE tenant_id = $1::uuid AND status = 'PUBLISHED' AND ($2::uuid IS NULL OR id <> $2::uuid) AND cardinality(shingles) > 0`,
    [tenantId, articleId],
  )
  const mine = new Set(shingles)
  const jaccard = (theirs: readonly string[]): number => {
    const shared = theirs.filter((s) => mine.has(s)).length
    return Math.round((shared * 100) / (mine.size + new Set(theirs).size - shared))
  }
  return Math.max(Number(others.rows[0]?.sim ?? 0), ...own.rows.map((r) => jaccard(r.shingles)))
}

type Inline = { text: string; bold?: boolean; italic?: boolean; link?: { kind: 'url'; href: string } }
type RichBlock = { type: 'p'; children: Inline[] } | { type: 'h'; level: 2 | 3; children: Inline[] } | { type: 'ul' | 'ol'; items: Inline[][] }

// 表单写的是 Markdown：这里只认 [文字](地址)、**加粗**、*斜体*，输出结构化文字节点，不产生 HTML
const INLINE_MARK = /\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*(?!\s)(.+?)(?<!\s)\*\*(?!\*)|(?<![\w*])\*(?![\s*])([^*]+?)(?<![\s*])\*(?![\w*])/

function parseInline(text: string, marks: Omit<Inline, 'text'> = {}): Inline[] {
  const match = INLINE_MARK.exec(text)
  if (!match) return text ? [{ ...marks, text }] : []
  const [whole, label, href, bold, italic] = match
  let inner: Inline[]
  if (label !== undefined) {
    // 链接只放行 https 且通过发布规则的地址，其余保留文字
    const safe = /^https:/i.test(href ?? '') && safeUrl.safeParse(href).success
    inner = parseInline(label, safe ? { ...marks, link: { kind: 'url', href: href as string } } : marks)
  } else {
    inner = bold !== undefined ? parseInline(bold, { ...marks, bold: true }) : parseInline(italic ?? '', { ...marks, italic: true })
  }
  return [...parseInline(text.slice(0, match.index), marks), ...inner, ...parseInline(text.slice(match.index + whole.length), marks)]
}

const plainInline = (text: string): string =>
  parseInline(text)
    .map((node) => node.text)
    .join('')

/** format=false 是改版前的写法（除标题外整行照原样），只用于核对早先生成的页面 */
function articleBlocks(a: ArticleContent, format: boolean): RichBlock[] {
  // 门禁资料的公开页面只放摘要，正文留给留资之后
  const source = a.gatedDownload || a.bodyMarkdown === a.summary ? a.summary : `${a.summary}\n${a.bodyMarkdown}`
  const inlines = (text: string): Inline[] => {
    const nodes = format ? parseInline(text) : []
    // 页面规格每段最多 200 个文字节点
    return nodes.length > 0 && nodes.length <= 200 ? nodes : [{ text }]
  }
  const blocks: RichBlock[] = []
  for (const line of source.split(/\r?\n/).map((l) => l.trim())) {
    if (!line) continue
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push({ type: 'h', level: heading[1] && heading[1].length > 2 ? 3 : 2, children: inlines(heading[2] ?? '') })
      continue
    }
    const item = format ? /^(?:[-*]|(\d{1,2})\.)\s+(.+)$/.exec(line) : null
    if (item) {
      const type = item[1] === undefined ? 'ul' : 'ol'
      const last = blocks.at(-1)
      if (last && 'items' in last && last.type === type && last.items.length < 100) {
        last.items.push(inlines(item[2] ?? ''))
        continue
      }
      // 页面上的编号总从 1 开始：从别的数字起头的行照原样显示
      if (type === 'ul' || item[1] === '1') {
        blocks.push({ type, items: [inlines(item[2] ?? '')] })
        continue
      }
    }
    blocks.push({ type: 'p', children: inlines(line) })
  }
  return blocks
}

export function buildArticlePage(
  a: ArticleContent,
  facts: readonly Pick<UsableFact, 'id' | 'attributeKey' | 'names'>[],
  kbCitations: readonly CitedKbSnapshot[] = [],
  format = true,
): PageData {
  const rows = [...facts]
    .sort((x, y) => (x.id < y.id ? -1 : 1))
    .map((f) => ({ label: buyerSpecName(f.attributeKey, f.names, a.locale as SiteLocale).slice(0, 60), value: { $fact: f.id } }))
  const sortedKb = [...kbCitations].sort((x, y) => (x.kbEntryId < y.kbEntryId ? -1 : 1))
  const fitTitle = (max: number): string => (a.title.length > max ? `${a.title.slice(0, max - 1)}…` : a.title)

  const content: Record<string, unknown>[] = [
    { type: 'Hero', props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'article-hero', headline: fitTitle(90) } },
    { type: 'RichText', props: { id: 'article-content', content: { blocks: articleBlocks(a, format) }, width: 'normal' } },
  ]
  if (rows.length > 0) {
    content.push({ type: 'SpecTable', props: { id: 'article-facts', source: { kind: 'rows', rows }, striped: true } })
  }
  if (sortedKb.length > 0) {
    const kbBlocks: RichBlock[] = [
      {
        type: 'h',
        level: 2,
        children: [{ text: a.locale === 'zh-CN' ? '行业知识库依据与标准出处' : 'Industry Knowledge Base References & Sources' }],
      },
      ...sortedKb.map(
        (kb): RichBlock => ({
          type: 'p',
          children: [{ text: `${kb.claimSnapshot} (${kbCitationLine(kb, a.locale)})` }],
        }),
      ),
    ]
    content.push({ type: 'RichText', props: { id: 'article-kb-references', content: { blocks: kbBlocks }, width: 'normal' } })
  }
  content.push({ type: 'InquiryForm', props: { ...structuredClone(coreRegistry.get('InquiryForm')?.defaults ?? {}), id: 'form-main' } })

  return {
    root: { props: { title: fitTitle(120) } },
    content,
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

/** 线上页面仍是审核过的那份：标题、正文、事实表与知识库出处一致且没有被隐藏；版式和其他区块允许商户调整 */
type SpecRow = { label: string; value: { $fact: string } }

function showsReviewedArticle(document: PageData, accepted: ReadonlyMap<string, ReadonlySet<string>>, reviewed: PageData): boolean {
  // a release may name a row as older versions did, or with the translation publishing wrote: the same content
  const wanted = (reviewed.content.find((b) => b.props.id === 'article-facts')?.props as { source?: { rows?: SpecRow[] } } | undefined)?.source?.rows
  const asNamed = (props: unknown) => {
    const source = (props as { source?: { rows?: SpecRow[] } }).source
    if (!source?.rows) return props
    const rows = source.rows.map((row) => {
      const named = wanted?.find((w) => w.value.$fact === row.value.$fact)
      return named && accepted.get(row.value.$fact)?.has(row.label) ? { ...row, label: named.label } : row
    })
    return { ...(props as object), source: { ...source, rows } }
  }
  if (document.root?.props?.title !== reviewed.root?.props?.title) return false
  const requiredIds = new Set(['article-content', 'article-facts', 'article-kb-references'])
  return reviewed.content
    .filter((b) => typeof b.props.id === 'string' && requiredIds.has(b.props.id))
    .every((want) => {
      const got = document.content.find((b) => b.props.id === want.props.id)
      const key = want.type === 'RichText' ? 'content' : 'source'
      return (
        got !== undefined &&
        (got.props as { hidden?: unknown }).hidden !== true &&
        // 早先发布的英文页面出处标签是中文「出处:」，仍视为同一份已审核内容
        deepEqual(
          JSON.parse(JSON.stringify((asNamed(got.props) as Record<string, unknown>)[key] ?? null).replaceAll('(出处: ', '(Source: ')),
          JSON.parse(JSON.stringify((want.props as Record<string, unknown>)[key] ?? null).replaceAll('(出处: ', '(Source: ')),
        )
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
  const [facts, kbRows] = await Promise.all([
    tx.query<{ fact_id: string; attribute_key: string; names: Partial<Record<string, string>> | null }>(
      `SELECT a.fact_id::text AS fact_id, a.attribute_key, d.names
         FROM content_article_fact a LEFT JOIN custom_attribute_def d ON d.tenant_id = a.tenant_id AND d.key = a.attribute_key
        WHERE a.tenant_id = $1::uuid AND a.article_id = $2::uuid`,
      [tenantId, articleId],
    ),
    tx.query<{ kb_entry_id: string; standard_code: string; source_org: string; source_title: string; claim_snapshot: string }>(
      `SELECT kb_entry_id, standard_code, source_org, source_title, claim_snapshot
         FROM content_article_kb_citation
        WHERE tenant_id = $1::uuid AND article_id = $2::uuid`,
      [tenantId, articleId],
    ),
  ])
  const settings = await tx.query<{ current: unknown; released: unknown }>(
    `SELECT s.settings AS current, v.spec #> '{site,settings}' AS released
       FROM site s
       JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = $2::uuid AND r.site_id = s.id
       JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
      WHERE s.tenant_id = $1::uuid`,
    [tenantId, live.releaseId],
  )
  const accepted = new Map(
    facts.rows.map((f) => {
      const label = (names: Readonly<Partial<Record<string, string>>> | null | undefined) =>
        buyerSpecName(f.attribute_key, names, article.locale as SiteLocale).slice(0, 60)
      const translated = [settings.rows[0]?.current, settings.rows[0]?.released].map((held) =>
        label(withOwnNameTranslation(f.names as Record<string, string> | null, article.locale as SiteLocale, held)),
      )
      return [
        f.fact_id,
        new Set([f.attribute_key.replaceAll('_', ' ').slice(0, 60), capitalisedKeyLabel(f.attribute_key), label(f.names), ...translated]),
      ] as const
    }),
  )
  // 改版前生成的页面正文没有排版，内容相同就仍视为同一份已审核内容
  const shows = [true, false].some((format) =>
    showsReviewedArticle(
      live.document,
      accepted,
      buildArticlePage(
        article,
        facts.rows.map((f) => ({ id: f.fact_id, attributeKey: f.attribute_key, names: f.names })),
        kbRows.rows.map((k) => ({
          kbEntryId: k.kb_entry_id,
          standardCode: k.standard_code,
          sourceOrg: k.source_org,
          sourceTitle: k.source_title,
          claimSnapshot: k.claim_snapshot,
        })),
        format,
      ),
    ),
  )
  return shows ? live.releaseId : null
}

export interface TenantStorefrontInfo {
  readonly siteId: string | null
  readonly defaultLocale: SiteLocale
  readonly locales: readonly SiteLocale[]
  readonly enabledContentLocales: readonly ('en' | 'zh-CN')[]
  readonly hostname: string
  readonly siteBaseUrl: string
}

export async function readTenantStorefrontInfo(tx: Tx, tenantId: string): Promise<TenantStorefrontInfo> {
  const [tenantRes, site] = await Promise.all([
    tx.query<{ slug: string; active_hostname: string | null }>(
      `SELECT t.slug,
              (SELECT d.hostname FROM site_domain d
                WHERE d.tenant_id = t.id AND d.status = 'ACTIVE'
                ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS active_hostname
         FROM tenant t
        WHERE t.id = $1::uuid`,
      [tenantId],
    ),
    readTenantSite(tx, tenantId),
  ])
  const tRow = tenantRes.rows[0]
  const activeHost = (tRow?.active_hostname ?? '').trim().toLowerCase()
  const cleanSlug = (tRow?.slug ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
  const rootDomain =
    (process.env.PLATFORM_SITE_ROOT_DOMAIN || 'residential-agent.com')
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '') || 'residential-agent.com'
  const hostname = activeHost && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(activeHost) ? activeHost : `${cleanSlug || 'merchant-site'}.${rootDomain}`

  const defaultLocale: SiteLocale = site?.defaultLocale ?? 'en'
  const locales: readonly SiteLocale[] = (site?.locales as readonly SiteLocale[] | undefined) ?? [defaultLocale]
  const filteredContentLocales = locales.filter((loc): loc is 'en' | 'zh-CN' => loc === 'en' || loc === 'zh-CN')
  const enabledContentLocales: readonly ('en' | 'zh-CN')[] =
    filteredContentLocales.length > 0 ? filteredContentLocales : [defaultLocale === 'zh-CN' ? 'zh-CN' : 'en']

  return {
    siteId: site?.siteId ?? null,
    defaultLocale,
    locales,
    enabledContentLocales,
    hostname,
    siteBaseUrl: `https://${hostname}`,
  }
}

/** 对齐 apps/renderer/src/compiler.ts 的 localizedRoute：默认语种不加 /en 前缀（否则买家端 404） */
export function buildArticleStorefrontPath(slug: string, locale: string, defaultLocale = 'en'): string {
  const cleanRoute = `/resources/${slug}`
  return locale === defaultLocale ? cleanRoute : `/${locale}${cleanRoute}`
}

export function buildArticleStorefrontUrl(siteBaseUrl: string, slug: string, locale: string, defaultLocale = 'en'): string {
  return `${siteBaseUrl.replace(/\/+$/, '')}${buildArticleStorefrontPath(slug, locale, defaultLocale)}`
}

export async function readTenantSite(
  tx: Tx,
  tenantId: string,
): Promise<{ readonly siteId: string; readonly defaultLocale: SiteLocale; readonly locales: readonly string[] } | null> {
  const res = await tx.query<{ id: string; default_locale: SiteLocale; locales: string[] }>(
    'SELECT id::text AS id, default_locale, locales FROM site WHERE tenant_id = $1::uuid ORDER BY created_at LIMIT 1',
    [tenantId],
  )
  const row = res.rows[0]
  return row ? { siteId: row.id, defaultLocale: row.default_locale, locales: row.locales } : null
}

export async function readTenantIndustryPack(tx: Tx, tenantId: string): Promise<string | null> {
  const res = await tx.query<{ industry_pack: string | null }>('SELECT industry_pack FROM tenant WHERE id = $1::uuid', [tenantId])
  return res.rows[0]?.industry_pack ?? null
}

function stripInlineSocialText(raw: string): string {
  return plainInline(
    raw
      .replace(/!\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))+\)/g, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/<\/?[a-zA-Z][^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function extractCleanArticleTakeaways(bodyMarkdown: string, cleanTitle: string, cleanSummary: string): string[] {
  const out: string[] = []
  const seen = new Set<string>([cleanTitle.toLowerCase(), cleanSummary.toLowerCase()])
  let inCodeFence = false

  for (const rawLine of bodyMarkdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence || !trimmed) continue
    // Skip headings, horizontal rules, markdown table rows, and standalone markdown images
    if (/^#{1,6}\s+/.test(trimmed)) continue
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) continue
    if (/^\|.*\|$/.test(trimmed)) continue
    if (/^!\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))+\)$/.test(trimmed)) continue

    const strippedPrefix = trimmed
      .replace(/^>\s*/, '')
      .replace(/^[-*•]\s+\[[ xX]\]\s+/, '')
      .replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, '')

    const text = stripInlineSocialText(strippedPrefix)
    const norm = text.toLowerCase()
    if (text.length < 12 || seen.has(norm)) continue
    seen.add(norm)
    out.push(text)
  }
  return out
}

/** F6-06 将一篇长文拆解成 LinkedIn / Facebook / X 三条平台定制化社媒草稿（仅在文章已上线时附带买家站点 URL，草稿态绝不附死链） */
export function splitArticleIntoSocialPosts(
  article: {
    readonly title: string
    readonly summary: string
    readonly bodyMarkdown: string
    readonly slug: string
    readonly locale: string
    readonly contentKind: string
  },
  options?: {
    readonly siteBaseUrl?: string | null
    readonly defaultLocale?: string | null
    readonly isPublished?: boolean
  },
): readonly { readonly platform: 'LINKEDIN' | 'FACEBOOK' | 'X'; readonly postCopy: string }[] {
  const cleanTitle = stripInlineSocialText(article.title) || article.title.trim()
  const summary = stripInlineSocialText(article.summary)
  const lines = extractCleanArticleTakeaways(article.bodyMarkdown, cleanTitle, summary)
  const firstTakeaway = lines[0] ?? ''
  const secondTakeaway = lines[1] ?? ''
  const defaultLocale = options?.defaultLocale ?? 'en'
  const includeUrl = options?.isPublished ?? Boolean(options?.siteBaseUrl)
  const canonicalPath = buildArticleStorefrontPath(article.slug, article.locale, defaultLocale)
  const baseHref = options?.siteBaseUrl ? `${options.siteBaseUrl.replace(/\/+$/, '')}${canonicalPath}` : canonicalPath
  const linkedinHref = `${baseHref}?utm_source=linkedin&utm_medium=social&utm_campaign=content-hub`
  const facebookHref = `${baseHref}?utm_source=facebook&utm_medium=social&utm_campaign=content-hub`
  const xHref = `${baseHref}?utm_source=x&utm_medium=social&utm_campaign=content-hub`
  const isZh = article.locale === 'zh-CN'

  const linkedinBullets = firstTakeaway
    ? isZh
      ? `\n• 核心要点：${firstTakeaway}${secondTakeaway ? `\n• 实务建议：${secondTakeaway}` : ''}`
      : `\n• Key Takeaway: ${firstTakeaway}${secondTakeaway ? `\n• Procurement Note: ${secondTakeaway}` : ''}`
    : ''
  const linkedinFooter = includeUrl ? (isZh ? `\n\n完整技术指南与参数表：${linkedinHref}` : `\n\nRead the full specification guide: ${linkedinHref}`) : ''
  const linkedinCopy = isZh
    ? `【工程选型洞察】${cleanTitle}\n\n${summary}${linkedinBullets}${linkedinFooter}`
    : `[B2B Engineering Guide] ${cleanTitle}\n\n${summary}${linkedinBullets}${linkedinFooter}`

  const facebookFooter = includeUrl
    ? isZh
      ? `\n了解项目选型要点与标准依据：${facebookHref}`
      : `\nExplore practical specification criteria and project guidance: ${facebookHref}`
    : firstTakeaway
      ? `\n${firstTakeaway}`
      : ''
  const facebookCopy = `${cleanTitle}\n\n${summary}${facebookFooter}`

  const xPoint = firstTakeaway || summary
  const xLeadRaw = xPoint && xPoint.toLowerCase() !== cleanTitle.toLowerCase() ? `${cleanTitle} — ${xPoint}` : cleanTitle
  const xTags = isZh ? '#外贸制造 #工程选型' : '#B2BManufacturing #EngineeringSpecs'
  const xSuffix = includeUrl ? ` ${xTags}\n${xHref}` : ` ${xTags}`
  const maxXLead = Math.max(24, 280 - xSuffix.length)
  const xLead = xLeadRaw.length > maxXLead ? `${xLeadRaw.slice(0, maxXLead - 3).trimEnd()}...` : xLeadRaw
  const xCopy = `${xLead}${xSuffix}`

  return [
    { platform: 'LINKEDIN', postCopy: linkedinCopy.slice(0, 3000) },
    { platform: 'FACEBOOK', postCopy: facebookCopy.slice(0, 2000) },
    { platform: 'X', postCopy: xCopy.slice(0, 280) },
  ]
}

export function defaultTemplateForCampaignType(campaignType: string): CampaignTemplateKey {
  if (campaignType === 'TRADE_SHOW' || campaignType === 'EVENT_PROMO') return 'TRADE_SHOW_BOOTH'
  if (campaignType === 'PROMOTION') return 'SEASONAL_PROMO'
  return 'PRODUCT_LAUNCH'
}

export function buildCampaignTrackingUrl(params: {
  readonly landingSlug: string
  readonly utmSource: string
  readonly utmMedium: string
  readonly utmCampaign: string
  readonly siteBaseUrl?: string | null
}): string {
  const qs = new URLSearchParams({
    utm_source: params.utmSource,
    utm_medium: params.utmMedium,
    utm_campaign: params.utmCampaign,
  })
  const rel = `/lp/${params.landingSlug}?${qs.toString()}`
  return params.siteBaseUrl ? `${params.siteBaseUrl.replace(/\/+$/, '')}${rel}` : rel
}

const CAMPAIGN_TURNAROUND_OR_PROMO_CLAIM_PATTERNS: readonly RegExp[] = [
  /\b\d+\s*[-–]?\s*(?:hour|hr|day|week|business\s+day)s?\s+(?:dispatch|delivery|shipping|turnaround|lead\s*time|production)\b/gi,
  /\b(?:ships?|dispatched?|delivered?)\s+(?:within|in)\s+\d+\s*[-–]?\s*(?:hour|hr|day|week)s?\b/gi,
  /\bguaranteed\s+\d+\s*[-–]?\s*(?:hour|hr|day|week)s?\b/gi,
  /\bfree\s+samples?\b/gi,
]

const IGNORED_PAGE_PROP_KEYS = new Set([
  'id',
  '_v',
  '_style',
  '_motion',
  'type',
  'icon',
  'kind',
  'align',
  'width',
  'extraFields',
  'striped',
  '$fact',
  'href',
  'look',
])

function collectVisibleStringsFromNode(node: unknown, out: string[]): void {
  if (typeof node === 'string') {
    const trimmed = node.trim()
    if (trimmed) out.push(trimmed)
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) collectVisibleStringsFromNode(item, out)
    return
  }
  if (node && typeof node === 'object') {
    const rec = node as Record<string, unknown>
    if ('$fact' in rec) return
    for (const [k, v] of Object.entries(rec)) {
      if (IGNORED_PAGE_PROP_KEYS.has(k)) continue
      collectVisibleStringsFromNode(v, out)
    }
  }
}

export function extractPageDataVisibleText(page: PageData): string {
  const parts: string[] = []
  collectVisibleStringsFromNode(page.root?.props, parts)
  collectVisibleStringsFromNode(page.content, parts)
  return parts.join('\n')
}

export function unsupportedCampaignClaims(texts: readonly string[], facts: readonly UsableFact[]): string[] {
  const combined = texts
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .join('\n')
  if (!combined) return []

  const syntheticArticle: ArticleContent = {
    contentKind: 'PROMOTION',
    locale: 'en',
    title: combined,
    summary: '',
    bodyMarkdown: '',
    gatedDownload: false,
  }
  const baseRejected = unsupportedClaims(syntheticArticle, facts, [])
  const confirmedFactStrings = facts.flatMap((f) => {
    const text = factText(f)
    const words = f.attributeKey.split('_')
    return [text, `${words.join(' ')} ${text}`, `${text} ${words.join(' ')}`]
  })

  const seen = new Set(baseRejected.map((c) => c.toLowerCase()))
  const out = [...baseRejected]
  for (const pattern of CAMPAIGN_TURNAROUND_OR_PROMO_CLAIM_PATTERNS) {
    for (const match of combined.matchAll(pattern)) {
      const phrase = (match[0] ?? '').trim()
      if (!phrase) continue
      const key = phrase.toLowerCase()
      if (seen.has(key)) continue
      if (isClaimConfirmedByFacts(phrase, confirmedFactStrings)) continue
      seen.add(key)
      out.push(phrase)
    }
  }
  return out
}

/** F8-02 按活动模板构建专属落地页（严格基于商户活动名称、起止日期与认证企业名称，零未证实能力/数值/证书声明） */
export function buildCampaignLandingPage(params: {
  readonly templateKey: CampaignTemplateKey
  readonly headline: string
  readonly campaignName: string
  readonly offerCta: string
  readonly startDate?: string | null
  readonly endDate?: string | null
  readonly tenantName?: string | null
}): PageData {
  const clampText = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
  const headline = clampText(params.headline.trim() || params.campaignName.trim(), 90)
  const title = clampText(`${headline} | ${params.campaignName}`, 120)
  const cleanTenant = (params.tenantName ?? '').trim()
  const scheduleWindow = params.startDate && params.endDate ? `${params.startDate} to ${params.endDate}` : params.startDate || params.endDate || ''
  const attributionLine = [cleanTenant ? `Published by ${cleanTenant}.` : '', scheduleWindow ? `Campaign schedule: ${scheduleWindow}.` : '']
    .filter(Boolean)
    .join(' ')

  if (params.templateKey === 'TRADE_SHOW_BOOTH') {
    return {
      root: { props: { title } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'lp-hero',
            _v: 1,
            eyebrow: 'Trade Show',
            headline,
            subheadline: 'Tell us when you plan to visit and which products you want to discuss.',
            media: { kind: 'none' },
            primaryAction: { label: 'Book Booth Meeting', link: { kind: 'inquiry' } },
            align: 'start',
          },
        },
        {
          type: 'FeatureStrip',
          props: {
            id: 'lp-features',
            _v: 1,
            items: [
              { icon: 'calendar', title: 'Your Visit Date', text: 'Tell us when you plan to attend.' },
              { icon: 'package', title: 'Products of Interest', text: 'List the items you want to discuss.' },
              { icon: 'handshake', title: 'Your Requirements', text: 'Add quantities and destination so a reply can address them.' },
            ],
          },
        },
        {
          type: 'CtaBanner',
          props: {
            id: 'lp-cta',
            _v: 1,
            headline: clampText(params.offerCta || 'Reserve Your Trade Show Meeting Slot', 90),
            text: attributionLine
              ? `${attributionLine} Leave your visiting schedule and product interests below.`
              : 'Leave your visiting schedule and product interests below.',
            action: { label: 'Reserve Slot', link: { kind: 'inquiry' } },
          },
        },
        {
          type: 'InquiryForm',
          props: {
            id: 'lp-inquiry-form',
            _v: 1,
            title: 'Book Trade Show Booth Appointment',
            extraFields: ['company', 'country', 'phone'],
            submitLabel: 'Confirm Booth Request',
            successMessage: 'Thank you. Your request has been received.',
            consentText: 'By submitting this form you agree that we process your contact details to coordinate your booth appointment.',
          },
        },
      ],
    } as unknown as PageData
  }

  if (params.templateKey === 'SEASONAL_PROMO') {
    return {
      root: { props: { title } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'lp-hero',
            _v: 1,
            eyebrow: 'Promotion',
            headline,
            subheadline: 'Send your product list and estimated volume to request a quotation.',
            media: { kind: 'none' },
            primaryAction: { label: 'Request Promo Quote', link: { kind: 'inquiry' } },
            align: 'start',
          },
        },
        {
          type: 'FeatureStrip',
          props: {
            id: 'lp-features',
            _v: 1,
            items: [
              { icon: 'clock', title: 'Your Timing', text: 'Tell us when you need the goods.' },
              { icon: 'ship', title: 'Destination', text: 'Name the destination port or country.' },
              { icon: 'shield-check', title: 'Documents and Checks', text: 'List the documents or inspections you need.' },
            ],
          },
        },
        {
          type: 'Faq',
          props: {
            id: 'lp-faq',
            _v: 1,
            title: 'Promotion FAQ',
            items: [
              {
                question: 'How do I request a quotation for this promotion?',
                answer: {
                  blocks: [
                    {
                      type: 'p',
                      children: [
                        {
                          text: attributionLine
                            ? `${attributionLine} Send your product list and estimated volume with the form before the campaign end date.`
                            : 'Send your product list and estimated volume with the form before the campaign end date.',
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          type: 'InquiryForm',
          props: {
            id: 'lp-inquiry-form',
            _v: 1,
            title: 'Request Promotional Quotation',
            extraFields: ['company', 'country', 'quantity'],
            submitLabel: 'Request Promo Pricing',
            successMessage: 'Thank you. Your request has been received.',
            consentText: 'By submitting this form you agree that we process your contact details to prepare your quotation.',
          },
        },
      ],
    } as unknown as PageData
  }

  return {
    root: { props: { title } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'lp-hero',
          _v: 1,
          eyebrow: 'New Product',
          headline,
          subheadline: 'Ask about specifications, documentation and product inquiries.',
          media: { kind: 'none' },
          primaryAction: { label: 'Request Product Details', link: { kind: 'inquiry' } },
          align: 'start',
        },
      },
      {
        type: 'FeatureStrip',
        props: {
          id: 'lp-features',
          _v: 1,
          items: [
            { icon: 'sparkles', title: 'Product of Interest', text: 'Tell us which product you are asking about.' },
            { icon: 'ruler', title: 'Specifications You Need', text: 'List the drawings, data or reports you want to review.' },
            { icon: 'cog', title: 'Project Requirements', text: 'Share your quantity, destination or application questions.' },
          ],
        },
      },
      {
        type: 'RichText',
        props: {
          id: 'lp-overview',
          _v: 1,
          width: 'normal',
          content: {
            blocks: [
              { type: 'h', level: 2, children: [{ text: 'Tell Us About Your Project' }] },
              {
                type: 'p',
                children: [
                  {
                    text: attributionLine
                      ? `${params.campaignName}: ${params.offerCta || 'Request a Quotation'}. ${attributionLine}`
                      : `${params.campaignName}: ${params.offerCta || 'Request a Quotation'}`,
                  },
                ],
              },
            ],
          },
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'lp-inquiry-form',
          _v: 1,
          title: 'Request New Product Sample & Datasheet',
          extraFields: ['company', 'country', 'quantity'],
          submitLabel: 'Send Inquiry',
          successMessage: 'Thank you. Your inquiry has been received.',
          consentText: 'By submitting this form you agree that we process your contact details to respond to your inquiry.',
        },
      },
    ],
  } as unknown as PageData
}

/** F8-02 生成与活动落地页配套的一组社媒帖子（含完整买家站点统一 UTM 追踪参数 URL） */
export function buildCampaignSocialBundle(params: {
  readonly campaignName: string
  readonly campaignType: string
  readonly templateKey: CampaignTemplateKey
  readonly headline: string
  readonly landingSlug: string
  readonly utmSource: string
  readonly utmMedium: string
  readonly utmCampaign: string
  readonly startDate: string
  readonly endDate: string
  readonly siteBaseUrl?: string | null
}): readonly CampaignSocialPostItem[] {
  const linkedinUrl = buildCampaignTrackingUrl({
    landingSlug: params.landingSlug,
    utmSource: 'linkedin',
    utmMedium: params.utmMedium,
    utmCampaign: params.utmCampaign,
    siteBaseUrl: params.siteBaseUrl,
  })
  const facebookUrl = buildCampaignTrackingUrl({
    landingSlug: params.landingSlug,
    utmSource: 'facebook',
    utmMedium: params.utmMedium,
    utmCampaign: params.utmCampaign,
    siteBaseUrl: params.siteBaseUrl,
  })
  const xUrl = buildCampaignTrackingUrl({
    landingSlug: params.landingSlug,
    utmSource: 'x',
    utmMedium: params.utmMedium,
    utmCampaign: params.utmCampaign,
    siteBaseUrl: params.siteBaseUrl,
  })

  const tagLabel =
    params.campaignType === 'TRADE_SHOW' || params.templateKey === 'TRADE_SHOW_BOOTH'
      ? 'Trade Show Invitation'
      : params.campaignType === 'PROMOTION' || params.templateKey === 'SEASONAL_PROMO'
        ? 'Seasonal Procurement Window'
        : 'New Product Launch'

  const xLead = `${params.headline} | ${params.campaignName} (${params.startDate} → ${params.endDate}) #B2BSourcing`
  const clampedXLead = xLead.length > 170 ? `${xLead.slice(0, 167)}...` : xLead

  return [
    {
      platform: 'LINKEDIN',
      trackingUrl: linkedinUrl,
      copy: `[${tagLabel}] ${params.headline}\nCampaign window: ${params.startDate} → ${params.endDate}\nExplore specifications & submit RFQ: ${linkedinUrl}`,
    },
    {
      platform: 'FACEBOOK',
      trackingUrl: facebookUrl,
      copy: `${params.campaignName} — ${params.headline} (${params.startDate} to ${params.endDate}). View details & request quotation: ${facebookUrl}`,
    },
    {
      platform: 'X',
      trackingUrl: xUrl,
      copy: `${clampedXLead}\n${xUrl}`,
    },
  ]
}

/**
 * After any publish: an article reviewed again after publishing whose new text is now live is published again.
 * An article never published by the hub is left out of other publishes, so it is never marked here.
 * The release is already out, so a failure here is only logged.
 */
export async function markLiveArticlesPublished(db: Db, session: { readonly tenantId: string; readonly userId: string }): Promise<void> {
  try {
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const drafts = await tx.query<{ id: string; page_id: string } & Record<keyof ArticleContent, never>>(
        `SELECT id::text AS id, site_page_id::text AS page_id, content_kind AS "contentKind", locale, title, summary,
                body_markdown AS "bodyMarkdown", gated_download AS "gatedDownload"
           FROM content_hub_article
          WHERE tenant_id = $1::uuid AND status = 'DRAFT' AND fact_verified AND site_page_id IS NOT NULL AND published_release_id IS NOT NULL`,
        [session.tenantId],
      )
      for (const { id, page_id, ...article } of drafts.rows) {
        const releaseId = await findArticleLiveReleaseId(tx, session.tenantId, id, page_id, article as unknown as ArticleContent)
        if (!releaseId) continue
        await tx.query(
          `UPDATE content_hub_article
              SET status = 'PUBLISHED', published_at = now(), published_release_id = $3::uuid,
                  auto_publish_blocked_reason = NULL, updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, id, releaseId],
        )
      }
    })
  } catch (error) {
    console.error('[content] could not mark published articles:', error instanceof Error ? error.message : error)
  }
}

/** A language of the page's draft that the live release does not show as drafted: publishing must make a new release. */
export async function liveLacksDraftLanguage(tx: Tx, tenantId: string, pageId: string): Promise<boolean> {
  const res = await tx.query(
    `SELECT 1
       FROM page p
       JOIN site s ON s.tenant_id = p.tenant_id AND s.id = p.site_id
      CROSS JOIN LATERAL jsonb_each(p.draft_data -> 'locales') AS d(locale, document)
      WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid AND d.locale = ANY(s.locales)
        AND NOT EXISTS (
          SELECT 1
            FROM site_release r
            JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
           CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS e(entry)
           WHERE r.tenant_id = p.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
             AND e.entry ->> 'id' = p.id::text AND e.entry ->> 'locale' = d.locale
             AND e.entry #>> '{document,root,props,title}' IS NOT DISTINCT FROM d.document #>> '{root,props,title}')
      LIMIT 1`,
    [tenantId, pageId],
  )
  return res.rows.length > 0
}
