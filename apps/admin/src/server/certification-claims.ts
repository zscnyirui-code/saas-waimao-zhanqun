// B2-09, C6-02: a certification written into page, product or article text is the merchant's own claim and needs a
// certificate a staff member has checked. The schemes are the fact ledger's (lib/fact-evidence-rule). An ambiguous
// short mark counts only beside a claim word, in a list of marks, or as the whole of a badge; a plain denial and the
// workspace's own names are no claim.

import { type SiteLocale, scanFactRefs } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { isClaimConfirmedByFacts } from '@/app/seo/meta-persist/seo-claim-guard'
import { CERTIFICATE_WORDS } from '../lib/certificate-words.ts'
import { certificateName } from '../lib/fact-attributes.ts'
import { CERTIFICATION_SCHEMES, classifyHighRiskCategory } from '../lib/fact-evidence-rule.ts'
import { factLabel, factText, loadUsableFacts, uncheckedCertifications, unsupportedClaims } from './marketing-evidence.ts'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim.ts'
import type { AdminSession } from './session'

/** What the workspace may say: texts of its own checked certifications, and of those a partner factory holds. */
export interface CertificationBacking {
  readonly own: readonly string[]
  readonly partner: readonly string[]
  /** what the workspace calls itself, its brands, products and models */
  readonly names?: readonly string[]
}

export interface MerchantText {
  /** what the merchant calls the place: a page address, a product, the header and footer */
  readonly where: { readonly kind: 'page' | 'product' | 'company' | 'settings'; readonly name: string; readonly field?: string }
  readonly locale: string | null
  /** any stored document: every string a visitor can read in it is checked */
  readonly content: unknown
}

const PARTNER_WORDS = Object.values(CERTIFICATE_WORDS).map((w) => w.madeBy.toLowerCase())

interface Mark {
  readonly name: string
  readonly spelled: string
  readonly start: number
  readonly end: number
  readonly ambiguous: boolean
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// not part of a longer word or a model number ("UL-200", "HB-CE-2")
const SCHEME_RES = CERTIFICATION_SCHEMES.map((scheme) => ({
  scheme,
  re: new RegExp(`(?<![A-Za-z0-9])(?<![A-Za-z0-9]-)(?:${scheme.spelled})(?![A-Za-z0-9])(?!-\\d)`, 'giu'),
}))
// "通过 XX 认证" names a scheme even when the list does not know it
const UNLISTED_ZH_RE = /(?<=(?:通过|通過|获得|獲得|具备|具備|持有)\s*)[A-Za-z][A-Za-z0-9-]{1,19}(?=\s*(?:体系|體系)?(?:认证|認證|证书|證書))/gu

function marksIn(sentence: string): Mark[] {
  const found: Mark[] = []
  const add = (name: string, match: RegExpExecArray, ambiguous: boolean) => {
    const start = match.index
    const end = start + match[0].length
    if (!found.some((m) => start < m.end && end > m.start)) found.push({ name, spelled: match[0], start, end, ambiguous })
  }
  for (const { scheme, re } of SCHEME_RES) {
    for (const match of sentence.matchAll(re)) {
      const name = scheme.name === 'ISO' ? `ISO ${match[0].match(/\d{4,5}/)?.[0]}` : scheme.name
      add(name, match as RegExpExecArray, Boolean(scheme.ambiguous))
    }
  }
  for (const match of sentence.matchAll(UNLISTED_ZH_RE)) add(match[0], match as RegExpExecArray, false)
  return found.sort((a, b) => a.start - b.start)
}

const AFTER_MARK_RE =
  /^[\s\-–—:]*(?:(?:certified|certificated|certification|certificates?|marks?|marking|marked|listed|listing|approved|approval|registered|registration|recognized|cleared|compliant|compliance|conformity|declaration|report|scheme|zertifiziert|zertifikat|certifié|certificado|certificata)(?![A-Za-z])|认证|認證|标志|標誌|标识|標識|认可|認可|合规|合規|合格|证书|證書|注册|註冊|批准|备案|備案|检测报告|檢測報告)/iu
// a small word that is also an ordinary one ("reach approved dealers") needs the closer words
const AFTER_SMALL_RE = /^[\s\-–—:]*(?:(?:certified|certification|marks?|marking|marked|compliant|compliance)(?![A-Za-z])|认证|認證|标志|標誌)/iu
const BEFORE_MARK_RE =
  /(?:(?<![A-Za-z])(?:certified|certification|certificates?|approved|listed|registered|marked|marking|mark|compliant|compliance|complies|comply|conforms?|conformity|meets?|passed|passes|carries|carry|bears?|holds?|zertifiziert nach)(?:\s+(?:to|with|by|for|of|as|under|the|a|an))*|(?:通过|通過|符合|获得|獲得|取得|持有|具备|具備|拥有|擁有)了?)[\s\-–—:]*$/iu
const IN_LIST_RE = /^\s*(?:[,/&+、，|·]|and|or|和|及|与)\s*$/iu
const DENIED_RE =
  /(?:(?<![A-Za-z])(?:no|not|without|never)\s+(?:(?:an?|any|the)\s+)?|(?<![A-Za-z])(?:do|does|did)\s*(?:not|n['’]t)\s+(?:hold|have|carry)\s+(?:(?:an?|any|the)\s+)?|(?:没有|沒有|并无|並無|尚无|尚無|无|無|未通过|未通過|未获得|未獲得|未取得|不具备|不具備|未持有))\s*$/iu

/** The marks of this sentence that are claimed. */
function claimedIn(sentence: string, badge: boolean, saidAsPartner: boolean): Mark[] {
  const marks = marksIn(sentence)
  const listed = (a: Mark | undefined, b: Mark | undefined) => Boolean(a && b && IN_LIST_RE.test(sentence.slice(a.end, b.start)))
  let denied = false
  return marks.filter((mark, i) => {
    const before = sentence.slice(0, mark.start)
    const after = sentence.slice(mark.end)
    // "no CE or RoHS certificate" denies both
    denied = DENIED_RE.test(before) || (denied && listed(marks[i - 1], mark))
    if (denied) return false
    if (!mark.ambiguous || saidAsPartner) return true
    if (listed(marks[i - 1], mark) || listed(mark, marks[i + 1])) return true
    const capitals = mark.spelled === mark.spelled.toUpperCase()
    if (capitals && badge && sentence.replace(/[\s✓✔.!。！()（）[\]【】]+/g, '') === mark.spelled.replace(/\s+/g, '')) return true
    return capitals ? AFTER_MARK_RE.test(after) || BEFORE_MARK_RE.test(before) : AFTER_SMALL_RE.test(after)
  })
}

// a name that itself says "certified" is a claim, and so is a name that is nothing but a mark
const SAYS_CERTIFIED_RE = /certifi|approved|compliant|listed|认证|認證/iu

function withoutNames(sentence: string, names: readonly string[]): string {
  return names
    .map((name) => name.trim())
    .filter((name) => name.length > 1 && !SAYS_CERTIFIED_RE.test(name) && !marksIn(name).some((mark) => mark.spelled === name))
    .sort((a, b) => b.length - a.length)
    .reduce((text, name) => text.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegex(name)}(?![A-Za-z0-9])`, 'giu'), '—'), sentence)
}

export function certificationClaimsIn(text: string, backing: CertificationBacking, options: { badge?: boolean } = {}): { sentence: string; name: string }[] {
  return text.split(/(?<=[。！？])|(?<=[.!?])(?=\s)|\n+/).flatMap((part) => {
    const sentence = part.trim()
    if (!sentence) return []
    const saidAsPartner = PARTNER_WORDS.some((words) => sentence.toLowerCase().includes(words))
    const allowed = saidAsPartner ? [...backing.own, ...backing.partner] : backing.own
    const unbacked = claimedIn(withoutNames(sentence, backing.names ?? []), options.badge ?? true, saidAsPartner).filter(
      (mark) => !isClaimConfirmedByFacts(mark.name, allowed) && !isClaimConfirmedByFacts(mark.spelled, allowed),
    )
    return [...new Set(unbacked.map((mark) => mark.name))].map((name) => ({ sentence, name }))
  })
}

const NOT_TEXT = new Set(['id', 'type', 'kind', 'href', 'url', 'src', 'route', 'slug', 'assetId', 'productId', '$fact', 'link'])

const isInline = (node: unknown) => Boolean(node && typeof node === 'object' && (typeof (node as { text?: unknown }).text === 'string' || '$fact' in node))

function stringsOf(value: unknown, skip: ReadonlySet<string> = NOT_TEXT): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return []
  if (Array.isArray(value)) {
    // the pieces of one formatted paragraph are one text
    if (value.length > 0 && value.every(isInline)) return [value.map((node) => (node as { text?: string }).text ?? ' ').join('')]
    return value.flatMap((child) => stringsOf(child, skip))
  }
  const node = value as Record<string, unknown>
  if (node.hidden === true) return []
  return Object.entries(node).flatMap(([key, child]) => (skip.has(key) ? [] : stringsOf(child, skip)))
}

export async function certificationBacking(tx: Tx, tenantId: string): Promise<CertificationBacking> {
  const res = await tx.query<{
    attribute_key: string
    value: unknown
    unit: string | null
    risk_level: string
    names: Record<string, string> | null
    own: boolean
    schemes: string[] | null
    partner_schemes: string[] | null
  }>(
    `SELECT f.attribute_key, f.value, f.unit, f.risk_level, d.names, ${OWN_CLAIM_SHOWN_SQL} AS own,
            (SELECT array_agg(c.scheme_code) FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED' AND c.claim_scope = 'AS_HOLDER'
                AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS schemes,
            (SELECT array_agg(c.scheme_code) FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED' AND c.claim_scope = 'MADE_BY_HOLDER'
                AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS partner_schemes
       FROM fact f
       LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'
        AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [tenantId],
  )
  const own: string[] = []
  const partner: string[] = []
  const names = await tx.query<{ name: string }>(
    `SELECT name FROM (
       SELECT unnest(ARRAY[legal_name, display_name_zh]) AS name FROM tenant WHERE id = $1::uuid
       UNION ALL SELECT v.value FROM company_profile p, jsonb_each_text(p.legal_names || p.short_names) v WHERE p.tenant_id = $1::uuid
       UNION ALL SELECT brand_name FROM tenant_brand_profile WHERE tenant_id = $1::uuid
       UNION ALL SELECT unnest(ARRAY[name_zh, model_no, sku]) FROM product WHERE tenant_id = $1::uuid
       UNION ALL SELECT title FROM product_copy WHERE tenant_id = $1::uuid
     ) all_names WHERE name IS NOT NULL`,
    [tenantId],
  )
  for (const f of res.rows) {
    if (classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) !== 'certification') continue
    const texts = [
      factText({ value: f.value, unit: f.unit }),
      factLabel(f.attribute_key),
      certificateName(f.attribute_key) ?? '',
      ...Object.values(f.names ?? {}),
    ]
    if (f.own) own.push(...texts, ...(f.schemes ?? []))
    else if (f.partner_schemes) partner.push(...texts, ...f.partner_schemes)
  }
  return { own, partner, names: names.rows.map((r) => r.name) }
}

export interface CertificationFinding {
  readonly id: string
  readonly severity: 'BLOCKER'
  readonly code: 'unchecked_certification_claim'
  readonly message: string
  readonly fixUrl: '/facts'
}

const PLACE_WORDS = {
  en: { page: 'page', product: 'product', company: 'company information', settings: 'header and footer' },
  'zh-CN': { page: '页面', product: '商品', company: '公司信息', settings: '页眉页脚' },
} as const

export function certificationFindings(
  texts: readonly (MerchantText & { readonly badge?: boolean })[],
  backing: CertificationBacking,
  ui: 'en' | 'zh-CN',
): CertificationFinding[] {
  const languages = new Intl.DisplayNames([ui], { type: 'language' })
  const found = new Map<string, { where: string; sentence: string; names: Set<string> }>()
  for (const { where, locale, content, badge } of texts) {
    for (const text of stringsOf(content)) {
      for (const { sentence, name } of certificationClaimsIn(text, backing, { badge })) {
        const place = `${PLACE_WORDS[ui][where.kind]} ${where.name}`.trim()
        const field = where.field ? `${ui === 'en' ? ', field ' : '，字段 '}${where.field}` : ''
        const language = locale ? (ui === 'en' ? ` (${languages.of(locale)})` : `（${languages.of(locale)}）`) : ''
        const label = `${place}${field}${language}`
        const key = `${label}\n${sentence}`
        const entry = found.get(key) ?? { where: label, sentence, names: new Set<string>() }
        entry.names.add(name)
        found.set(key, entry)
      }
    }
  }
  return [...found.values()].map((entry, index) => {
    const names = [...entry.names].join(ui === 'en' ? ', ' : '、')
    const sentence = entry.sentence.length > 200 ? `${entry.sentence.slice(0, 200)}…` : entry.sentence
    return {
      id: `unchecked_certification_claim_${index}`,
      severity: 'BLOCKER',
      code: 'unchecked_certification_claim',
      message:
        ui === 'en'
          ? `On ${entry.where}: "${sentence}" names ${names}, with no checked certificate. Change the text, or add the certificate on the Facts page and wait for the check.`
          : `${entry.where}：“${sentence}”提到 ${names}，但没有核对通过的证书。请修改文字，或在事实页登记证书并等待核对。`,
      fixUrl: '/facts',
    }
  })
}

type PageText = MerchantText & { readonly where: { readonly kind: 'page'; readonly name: string } }

/** What is saved now: the header and footer, the pages (articles apart) and the product texts. */
async function draftTexts(tx: Tx, tenantId: string): Promise<{ settings: MerchantText[]; pages: PageText[]; products: MerchantText[] }> {
  const site = await tx.query<{ settings: Record<string, unknown> | null }>('SELECT settings FROM site WHERE tenant_id = $1::uuid', [tenantId])
  const pages = await tx.query<{ route: string; locales: Record<string, unknown> | null }>(
    `SELECT p.route, p.draft_data->'locales' AS locales FROM page p
      WHERE p.tenant_id = $1::uuid
        AND NOT EXISTS (SELECT 1 FROM content_hub_article a WHERE a.tenant_id = p.tenant_id AND a.site_page_id = p.id)
      ORDER BY p.created_at, p.id`,
    [tenantId],
  )
  const products = await tx.query<{ name: string; locale: string; title: string; description: string | null }>(
    `SELECT coalesce(nullif(pr.model_no, ''), pr.name_zh, pr.slug) AS name, c.locale, c.title, c.description
       FROM product_copy c JOIN product pr ON pr.tenant_id = c.tenant_id AND pr.id = c.product_id
      WHERE c.tenant_id = $1::uuid AND pr.status = 'ACTIVE'
      ORDER BY pr.created_at, pr.id, c.locale`,
    [tenantId],
  )
  return {
    settings: settingsText(site.rows[0]?.settings),
    pages: pages.rows.flatMap((page) =>
      Object.entries(page.locales ?? {}).map(([locale, content]) => ({ where: { kind: 'page' as const, name: page.route }, locale, content })),
    ),
    products: products.rows.map((p) => ({ where: { kind: 'product' as const, name: p.name }, locale: p.locale, content: [p.title, p.description] })),
  }
}

const settingsText = (saved: unknown): MerchantText[] => {
  const settings = (saved ?? {}) as Record<string, unknown>
  return [{ where: { kind: 'settings', name: '' }, locale: null, content: [settings.header, settings.footer, settings.seo] }]
}

interface ReleaseContent {
  readonly authoredSpecPages: readonly { id?: string | null; route: string; locale: SiteLocale; document: unknown }[]
  readonly generatedCatalogPages: readonly { route: string; document: unknown }[]
  readonly siteSpec: { readonly settings: unknown }
  readonly articles?: readonly { pageId: string }[]
  readonly buyerPages?: object
  readonly hiddenFactIds?: ReadonlySet<string>
}

// built from checked certificate records, private to one buyer, or the workspace's own names and addresses
const NOT_BUYER_TEXT = new Set([
  ...NOT_TEXT,
  'certifications',
  'certificateWall',
  'quotes',
  'quoteCheckoutEntry',
  'basket',
  'themePreset',
  'brandName',
  'legalEntityName',
  'downloadHref',
  'whatsappHref',
  'reportSiteHref',
])
const BUYER_PAGES: Readonly<Record<string, string>> = { factory: '/factory', oemOdm: '/oem-odm', downloadsFaq: '/downloads', catalog: '/products' }

/** Fact values and the generated buyer pages: what a buyer reads that no page document holds. */
async function resolvedTexts(tx: Tx, tenantId: string, assembled: ReleaseContent, ui: 'en' | 'zh-CN') {
  const buyer = Object.entries(assembled.buyerPages ?? {})
    .filter(([key]) => !NOT_BUYER_TEXT.has(key))
    .flatMap(([key, content]) => stringsOf(content, NOT_BUYER_TEXT).map((text) => ({ page: BUYER_PAGES[key] ?? '/', text })))
  const referenced = new Set(scanFactRefs([assembled.siteSpec, assembled.generatedCatalogPages]).refs.map((ref) => ref.factId))
  const facts = await tx.query<{
    id: string
    attribute_key: string
    value: unknown
    unit: string | null
    risk_level: string
    names: Record<string, string> | null
    product: string | null
  }>(
    `SELECT f.id::text AS id, f.attribute_key, f.value, f.unit, f.risk_level, d.names, p.name_zh AS product
       FROM fact f
       LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
       LEFT JOIN product p ON p.tenant_id = f.tenant_id AND f.subject_type = 'PRODUCT' AND p.id = f.subject_id
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'`,
    [tenantId],
  )
  const values = facts.rows.flatMap((f) => {
    // certification facts are shown by their own rule: only with a checked certificate
    if (classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) === 'certification') return []
    const value = factText({ value: f.value, unit: f.unit })
    const shown = !assembled.hiddenFactIds?.has(f.id) && (referenced.has(f.id) || (value.length > 3 && buyer.some((b) => b.text.includes(value))))
    if (!shown) return []
    const where = {
      kind: f.product ? ('product' as const) : ('company' as const),
      name: f.product ?? '',
      field: f.names?.[ui] ?? factLabel(f.attribute_key),
    }
    return [{ where, locale: null, content: value, badge: false }]
  })
  const rest = buyer
    .filter((b) => !values.some((v) => b.text.includes(v.content)))
    .map((b) => ({ where: { kind: 'page' as const, name: b.page }, locale: null, content: b.text, badge: false }))
  return [...values, ...rest]
}

/**
 * What blocks this release. `active` is the one page an editor publish changes: the other pages and the header and footer
 * then stay as they are live, so their saved drafts are read. Reading the live text would lock a merchant out who has
 * such a sentence on two pages, because either publish would still carry the other one.
 */
export async function releaseCertificationFindings(
  db: Db,
  session: AdminSession,
  assembled: ReleaseContent,
  ui: 'en' | 'zh-CN',
  active?: { readonly route: string },
): Promise<CertificationFinding[]> {
  const articles = new Set((assembled.articles ?? []).map((a) => a.pageId))
  const pages = assembled.authoredSpecPages
    .filter((p) => !(p.id && articles.has(p.id)) && (!active || p.route === active.route))
    .map((p) => ({ where: { kind: 'page' as const, name: p.route }, locale: p.locale, content: p.document }))
  const products = assembled.generatedCatalogPages.flatMap((page) =>
    Object.entries((page.document as { locales?: Record<string, unknown> }).locales ?? {}).map(([locale, content]) => ({
      where: { kind: 'page' as const, name: page.route },
      locale,
      content,
    })),
  )
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    let settings = settingsText(assembled.siteSpec.settings)
    let others: PageText[] = []
    if (active) {
      const draft = await draftTexts(tx, session.tenantId)
      const released = new Set(assembled.authoredSpecPages.map((p) => p.route))
      settings = draft.settings
      others = draft.pages.filter((p) => p.where.name !== active.route && released.has(p.where.name))
    }
    const resolved = await resolvedTexts(tx, session.tenantId, assembled, ui)
    return certificationFindings([...settings, ...pages, ...others, ...products, ...resolved], await certificationBacking(tx, session.tenantId), ui)
  })
}

export interface ArticleNeedingCertificate {
  readonly id: string
  readonly pageId: string | null
  readonly title: string
  /** the certifications it names or cites that have no checked certificate */
  readonly names: readonly string[]
}

/** Articles that may not be shown: they name or cite a certification with no checked certificate (B2-09). */
export async function articlesNeedingCertificate(tx: Tx, tenantId: string): Promise<ArticleNeedingCertificate[]> {
  const res = await tx.query<{ id: string; pageId: string | null; title: string; texts: unknown; cited: string[] | null; standards: string[] | null }>(
    `SELECT a.id::text AS id, a.site_page_id::text AS "pageId", a.title,
            jsonb_build_array(a.title, a.summary, a.body_markdown, p.draft_data->'locales') AS texts,
            (SELECT array_agg(c.fact_id::text) FROM content_article_fact c WHERE c.tenant_id = a.tenant_id AND c.article_id = a.id) AS cited,
            (SELECT array_agg(k.standard_code) FROM content_article_kb_citation k WHERE k.tenant_id = a.tenant_id AND k.article_id = a.id) AS standards
       FROM content_hub_article a
       LEFT JOIN page p ON p.tenant_id = a.tenant_id AND p.id = a.site_page_id
      WHERE a.tenant_id = $1::uuid
      ORDER BY a.published_at, a.id`,
    [tenantId],
  )
  if (res.rows.length === 0) return []
  const backing = await certificationBacking(tx, tenantId)
  const facts = await loadUsableFacts(tx, tenantId, null)
  const unchecked = new Map((await uncheckedCertifications(tx, tenantId)).map((f) => [f.id, f.name]))
  return res.rows.flatMap((a) => {
    // the article review's own rule: a cited standard may be explained, never claimed as held
    const claimed = unsupportedClaims(
      { contentKind: '', locale: '', title: '', summary: '', bodyMarkdown: stringsOf(a.texts).join('\n'), gatedDownload: false },
      facts,
      (a.standards ?? []).map((standardCode) => ({ kbEntryId: '', standardCode, sourceOrg: '', sourceTitle: '', claimSnapshot: standardCode })),
    )
    const explained = (name: string) => (a.standards ?? []).some((code) => code.includes(name)) && !claimed.some((claim) => claim.includes(name))
    const names = new Set([
      ...stringsOf(a.texts).flatMap((text) => certificationClaimsIn(text, backing).flatMap((claim) => (explained(claim.name) ? [] : [claim.name]))),
      ...(a.cited ?? []).flatMap((id) => unchecked.get(id) ?? []),
    ])
    return names.size ? [{ id: a.id, pageId: a.pageId, title: a.title, names: [...names] }] : []
  })
}

/** The publish result's line about an article that was left out. */
export function leftOutArticleNotice(article: ArticleNeedingCertificate, ui: 'en' | 'zh-CN'): string {
  return ui === 'en'
    ? `The article "${article.title}" was left out: it names ${article.names.join(', ')}, with no checked certificate. It returns at the next publish after the check.`
    : `文章《${article.title}》本次未发布到网站：它提到 ${article.names.join('、')}，但没有核对通过的证书。核对通过后，下次发布时会自动恢复。`
}
