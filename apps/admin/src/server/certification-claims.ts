// B2-09, C6-02: a certification written into page, product or article text is the merchant's own claim and needs a
// certificate a staff member has checked. It is found by the two claim scans that already exist; neither reads a
// negation, so "we do not hold a CE mark" names CE like any other sentence.

import type { SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { isClaimConfirmedByFacts } from '@/app/seo/meta-persist/seo-claim-guard'
import { inspectTextForHardcodedClaims } from '@/components/editor/fact-guard'
import { scanClaimsAndOutput } from '../../../../packages/guards/src/h5-guardrails.ts'
import { CERTIFICATE_WORDS } from '../lib/certificate-words.ts'
import { certificateName } from '../lib/fact-attributes.ts'
import { classifyHighRiskCategory } from '../lib/fact-evidence-rule.ts'
import { factLabel, factText, loadUsableFacts, uncheckedCertifications, unsupportedClaims } from './marketing-evidence.ts'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim.ts'
import type { AdminSession } from './session'

/** What the workspace may say: texts of its own checked certifications, and of those a partner factory holds. */
export interface CertificationBacking {
  readonly own: readonly string[]
  readonly partner: readonly string[]
}

export interface MerchantText {
  /** what the merchant calls the place: a page address, a product, the header and footer */
  readonly where: { readonly kind: 'page' | 'product' | 'settings'; readonly name: string }
  readonly locale: string | null
  /** any stored document: every string a visitor can read in it is checked */
  readonly content: unknown
}

const PARTNER_WORDS = Object.values(CERTIFICATE_WORDS).map((w) => w.madeBy.toLowerCase())

/** the scheme inside a matched claim: "CE certified" and "通过CE认证" name CE, "ISO 14001:2015" names ISO 14001 */
function schemeOf(hit: string): string {
  const latin = /[\u4e00-\u9fff]/.test(hit) ? (hit.match(/[A-Za-z][A-Za-z0-9 -]*[A-Za-z0-9]/)?.[0] ?? hit) : hit
  return latin
    .replace(/(?:\s+(?:certified|certification|certificate|marked|mark|compliance|approved|listed|recognized|registered|cleared|scheme))+$/i, '')
    .replace(/[:-]\d+$/, '')
    .trim()
}

function namedIn(sentence: string): string[] {
  const scanned = scanClaimsAndOutput({ text: sentence, today: new Date().toISOString().slice(0, 10), allowedDomains: [] })
    .issues.filter((issue) => issue.message.startsWith('certification claim'))
    .map((issue) => issue.matched)
  const also = inspectTextForHardcodedClaims(sentence)
    .filter((claim) => claim.kind === 'certificate_claim')
    .map((claim) => claim.matched)
  const names = new Map<string, string>()
  for (const hit of [...scanned, ...also]) {
    const name = schemeOf(hit)
    // a test standard is no certification
    if (!name || /^(?:IEC|EN)\s*\d/.test(name)) continue
    // part of a model number ("UL-200", "HB-CE-2"), not a scheme
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (!new RegExp(`(?<![A-Za-z0-9]-)(?<![A-Za-z0-9])${escaped}(?!-\\d)`, 'i').test(sentence)) continue
    names.set(name.toUpperCase().replace(/\s+/g, ''), name)
  }
  return [...names.values()]
}

export function certificationClaimsIn(text: string, backing: CertificationBacking): { sentence: string; name: string }[] {
  return text.split(/(?<=[。！？])|(?<=[.!?])(?=\s)|\n+/).flatMap((part) => {
    const sentence = part.trim()
    if (!sentence) return []
    const saidAsPartner = PARTNER_WORDS.some((words) => sentence.toLowerCase().includes(words))
    const allowed = saidAsPartner ? [...backing.own, ...backing.partner] : backing.own
    return namedIn(sentence)
      .filter((name) => !isClaimConfirmedByFacts(name, allowed))
      .map((name) => ({ sentence, name }))
  })
}

const NOT_TEXT = new Set(['id', 'type', 'kind', 'href', 'url', 'src', 'route', 'slug', 'assetId', 'productId', '$fact', 'link'])

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  const node = value as Record<string, unknown>
  if (node.hidden === true) return []
  return Object.entries(node).flatMap(([key, child]) => (NOT_TEXT.has(key) ? [] : stringsOf(child)))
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
  return { own, partner }
}

export interface CertificationFinding {
  readonly id: string
  readonly severity: 'BLOCKER'
  readonly code: 'unchecked_certification_claim'
  readonly message: string
  readonly fixUrl: '/facts'
}

export function certificationFindings(texts: readonly MerchantText[], backing: CertificationBacking, ui: 'en' | 'zh-CN'): CertificationFinding[] {
  const languages = new Intl.DisplayNames([ui], { type: 'language' })
  const found = new Map<string, { where: string; sentence: string; names: Set<string> }>()
  for (const { where, locale, content } of texts) {
    for (const text of stringsOf(content)) {
      for (const { sentence, name } of certificationClaimsIn(text, backing)) {
        const place =
          where.kind === 'settings'
            ? ui === 'en'
              ? 'header and footer'
              : '页眉页脚'
            : ui === 'en'
              ? `${where.kind} ${where.name}`
              : `${where.kind === 'page' ? '页面' : '商品'} ${where.name}`
        const label = locale ? `${place}${ui === 'en' ? ` (${languages.of(locale)})` : `（${languages.of(locale)}）`}` : place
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

const asMember = (session: AdminSession) => ({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' as const, readOnly: true })

/** The same check on what is saved now, for the checklist before publishing. */
export async function listDraftCertificationFindings(db: Db, session: AdminSession, ui: 'en' | 'zh-CN'): Promise<CertificationFinding[]> {
  return db.asTenant(asMember(session), async (tx) => {
    const draft = await draftTexts(tx, session.tenantId)
    return certificationFindings([...draft.settings, ...draft.pages, ...draft.products], await certificationBacking(tx, session.tenantId), ui)
  })
}

/**
 * What blocks this release. `active` is the one page an editor publish changes: the other pages and the header and footer
 * then stay as they are live, so their saved drafts are read. Reading the live text would lock a merchant out who has
 * such a sentence on two pages, because either publish would still carry the other one.
 */
export async function releaseCertificationFindings(
  db: Db,
  session: AdminSession,
  assembled: {
    readonly authoredSpecPages: readonly { id?: string | null; route: string; locale: SiteLocale; document: unknown }[]
    readonly generatedCatalogPages: readonly { route: string; document: unknown }[]
    readonly siteSpec: { readonly settings: unknown }
    readonly articles?: readonly { pageId: string }[]
  },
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
  return db.asTenant(asMember(session), async (tx) => {
    let settings = settingsText(assembled.siteSpec.settings)
    let others: PageText[] = []
    if (active) {
      const draft = await draftTexts(tx, session.tenantId)
      const released = new Set(assembled.authoredSpecPages.map((p) => p.route))
      settings = draft.settings
      others = draft.pages.filter((p) => p.where.name !== active.route && released.has(p.where.name))
    }
    return certificationFindings([...settings, ...pages, ...others, ...products], await certificationBacking(tx, session.tenantId), ui)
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
