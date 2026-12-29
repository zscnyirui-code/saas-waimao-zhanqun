// B2-09, C6-02: certifications named in the merchant's own words, at two levels. What is unmistakably a claim (a mark
// beside a claim word, a list of marks, a management system standard, a badge that is a mark) needs a certificate a
// staff member has checked, and blocks. Every other mention of a mark is a warning with the sentence and its place.
// Technical standards, everyday words and the workspace's own names say nothing. The schemes are the fact ledger's.

import { type SiteLocale, scanFactRefs } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { isClaimConfirmedByFacts } from '../app/seo/meta-persist/seo-claim-guard.ts'
import { CERTIFICATE_WORDS } from '../lib/certificate-words.ts'
import { certificateName } from '../lib/fact-attributes.ts'
import { CERTIFICATION_SCHEMES, classifyHighRiskCategory } from '../lib/fact-evidence-rule.ts'
import { withoutClaimCitations } from './claim-stripping.ts'
import { factLabel, factText, loadUsableFacts, uncheckedCertifications, unsupportedClaims } from './marketing-evidence.ts'
import type { OmittedPhoto } from './merchant-site-compile.ts'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim.ts'
import type { AdminSession } from './session'
import { PACK_ENUM_LABELS } from './spec-names.ts'

/** What the workspace may say: texts of its own checked certifications, and of those a partner factory holds. */
export interface CertificationBacking {
  readonly own: readonly string[]
  readonly partner: readonly string[]
  /** what the workspace calls itself and its brands: never a claim, wherever the whole name stands */
  readonly names?: readonly string[]
  /** product names and models: a text that is only a product's name is no badge */
  readonly products?: readonly string[]
  /** who holds the partner certificates */
  readonly holders?: readonly { readonly holder: string; readonly schemes: readonly string[] }[]
}

export interface MerchantText {
  /** what the merchant calls the place: a page address, a product, the header and footer */
  readonly where: {
    readonly kind: 'page' | 'product' | 'company' | 'settings'
    readonly name: string
    readonly field?: string
    /** the screen where this text is changed */
    readonly href?: string
  }
  readonly locale: string | null
  /** any stored document: every string a visitor can read in it is checked */
  readonly content: unknown
}

const PARTNER_WORDS = Object.values(CERTIFICATE_WORDS).map((w) => w.madeBy.toLowerCase())

type Level = 'block' | 'warn'

interface Mark {
  readonly name: string
  readonly spelled: string
  readonly start: number
  readonly end: number
  readonly ambiguous: boolean
  /** a management system standard: naming it by number is the claim */
  readonly system: boolean
  /** a directive named only as part of a list ("LVD/EMC/CE") */
  readonly listOnly?: boolean
  /** "ISO-certified" without saying which standard */
  readonly vague?: boolean
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// not part of a longer word or a model number ("UL-200", "HB-CE-2")
const wholeMark = (spelled: string) => new RegExp(`(?<![A-Za-z0-9])(?<![A-Za-z0-9]-)(?:${spelled})(?![A-Za-z0-9])(?!-\\d)`, 'giu')
const SCHEME_RES = CERTIFICATION_SCHEMES.map((scheme) => ({ scheme, re: wholeMark(scheme.spelled) }))
const DIRECTIVE_RE = wholeMark('LVD|EMC')
// every other ISO number is a technical standard, and so is UL 94
const SYSTEM_ISO: ReadonlySet<string> = new Set(['9001', '13485', '14001', '22000', '22716', '27001', '45001', '50001'])
const SYSTEM_SCHEMES: ReadonlySet<string> = new Set(['IATF 16949', 'AS9100', 'OHSAS 18001', 'SA8000'])
// "通过 XX 认证" names a scheme even when the list does not know it
const UNLISTED_ZH_RE = /(?<=(?:通过|通過|获得|獲得|具备|具備|持有)\s*)[A-Za-z][A-Za-z0-9-]{1,19}(?=\s*(?:体系|體系)?(?:认证|認證|证书|證書))/gu

const UNNUMBERED_ISO_RE = /(?<![A-Za-z0-9])ISO(?=[\s-]*(?:certifi|认证|認證))/giu

function marksIn(sentence: string): Mark[] {
  const found: Mark[] = []
  const add = (match: RegExpMatchArray, mark: Pick<Mark, 'name' | 'ambiguous' | 'system' | 'listOnly' | 'vague'>) => {
    const start = match.index ?? 0
    const end = start + match[0].length
    if (!found.some((m) => start < m.end && end > m.start)) found.push({ ...mark, spelled: match[0], start, end })
  }
  for (const { scheme, re } of SCHEME_RES) {
    for (const match of sentence.matchAll(re)) {
      if (scheme.name === 'ISO') {
        const number = match[0].match(/\d{4,5}/)?.[0] ?? ''
        if (SYSTEM_ISO.has(number)) add(match, { name: `ISO ${number}`, ambiguous: false, system: true })
        continue
      }
      if (scheme.name === 'UL' && /^UL\s?94$/i.test(match[0])) continue
      add(match, { name: scheme.name, ambiguous: Boolean(scheme.ambiguous), system: SYSTEM_SCHEMES.has(scheme.name) })
    }
  }
  for (const match of sentence.matchAll(UNLISTED_ZH_RE)) add(match, { name: match[0], ambiguous: false, system: false })
  for (const match of sentence.matchAll(DIRECTIVE_RE)) add(match, { name: match[0], ambiguous: false, system: false, listOnly: true })
  for (const match of sentence.matchAll(UNNUMBERED_ISO_RE)) add(match, { name: match[0], ambiguous: false, system: false, vague: true })
  return found.sort((a, b) => a.start - b.start)
}

const AFTER_MARK_RE =
  /^\s*(?:\([^)]{0,30}\))?(?:\s*standard(?:\s*\d{1,4})?(?!\p{L}))?(?:®|[\s\-–—:]*(?:(?:certif\p{L}*|zertifi\p{L}*|geprüft\p{L}*|konform\p{L}*|tested|rated|listed|listing|approved|approval|marked|marking|marks?|marquage|marcado|kennzeichnung|compliant|compliance|conformity|conforms?|registered|registration|recognized|cleared|scheme|declaration|report)(?!\p{L})|认证|認證|認証|标志|標誌|标识|標識|认可|認可|合规|合規|合格|证书|證書|注册|註冊|批准|备案|備案|检测报告|檢測報告))/iu
// a small word that is also an ordinary one ("reach approved dealers", "ce certificat") needs the closer words
const AFTER_SMALL_RE = /^[\s\-–—:]*(?:(?:certified|certification|marks?|marking|marked|compliant|compliance|tested)(?!\p{L})|认证|認證|认証|标志|標誌)/iu
const BEFORE_MARK_RE =
  /(?:(?<!\p{L})(?:certified|certification|certificates?|certificado|certificación|certificazione|certifié\p{L}*|zertifiziert(?:\s+nach)?|approved|listed|rated|tested\s+by|registered|marked|marking|mark|marquage|marcado|kennzeichnung|compliant|compliance|complies|comply|conforms?|conformity|meets?|passed|passes)(?:\s+(?:to|with|by|for|of|as|under|the|a|an))*|(?:通过|通過|符合|获得|獲得|取得|持有|具备|具備|拥有|擁有)了?)[\s\-–—:]*$/iu
// "with", "have" and the like also lead to parts and products ("with DLC coating"): the name must end the phrase. A
// certificate word after the name is read by AFTER_MARK_RE
const BEFORE_WEAK_RE = /(?:(?<!\p{L})(?:carries|carry|has|have|with|bears?|holds?)(?:\s+(?:the|a|an))?|(?<!所)有)[\s\-–—:]*$/iu
const PHRASE_END_RE = /^\s*(?:\([^)]{0,30}\))?\s*(?:$|[.!。！；;,，、/&+|·:：)）]|(?:and|or|y|und|et|和|及|与|與)(?!\p{L}))/iu
const IN_LIST_RE = /^\s*(?:(?:[,/&+、，|·]|and|or|y|und|和|及|与|與)\s*)?$/iu
const DENIED_RE =
  /(?:(?<!\p{L})(?:no|not|without|never)\s+(?:(?:an?|any|the)\s+)?|(?<!\p{L})(?:do|does|did)\s*(?:not|n['’]t)\s+(?:hold|have|carry|claim)\s+(?:(?:an?|any|the)\s+)?|(?:不含|不带|不帶|不包含|不附带|不附帶|没有|沒有|并无|並無|尚无|尚無|无|無|未通过|未通過|未获得|未獲得|未取得|不具备|不具備|未持有))\s*$/iu
// "CE certification is not included"
const DENIED_AFTER_RE = /^\s*(?:(?:certification|certificate|marking|mark|approval|listing)s?\s+)?(?:(?:is|are|was|were)\s+not|isn['’]t|aren['’]t)(?!\p{L})/iu
// "CE certificates can be supplied by the buyer": somebody else's to bring, not said to be held
const BROUGHT_BY_OTHERS_RE =
  /^(?:\s*(?:(?:certification|certificate|marking|mark|report|declaration)s?\s+)?(?:(?:can|may|must|should|will|shall|is|are)\s+)?(?:be\s+)?(?:supplied|provided|arranged|obtained|handled)\s+by\s+(?:the\s+|your\s+)?(?:buyer|customer|importer|client)s?(?!['’\p{L}])|(?:认证|認證|证书|證書)?(?:可)?由(?:买家|買家|客户|客戶|进口商|進口商))/iu
// asked, hoped for, on its way or on request: not said to be held
const DOUBT_RE =
  /[?？]\s*$|[吗嗎][。？]?$|(?<!\p{L})(?:not\s+(?:yet|available)|(?:up)?on\s+request|will\s+(?:be|get|have)|apply(?:ing)?\s+for|applying|pending|in\s+progress|planned)(?!\p{L})|正在|申请中|申請中|尚未|即将|即將|计划|計劃|暂无|暫無/iu
const EVERYDAY_RE = /^(?:REACH\s+(?:US|OUT|OUR|YOUR|THE|MORE|NEW)|CE\s+QUE)(?!\p{L})/iu

const bare = (text: string) => text.replace(/[\s✓✔®™.!。！()（）[\]【】]+/g, '').toLowerCase()

/** The marks this sentence names, each as a claim or as a mention. */
function markLevels(sentence: string, badge: boolean, saidAsPartner: boolean, ownMarks: ReadonlySet<string>): { mark: Mark; level: Level }[] {
  const marks = marksIn(sentence)
  const listed = (a: Mark | undefined, b: Mark | undefined) => Boolean(a && b && IN_LIST_RE.test(sentence.slice(a.end, b.start)))
  const doubted = DOUBT_RE.test(sentence)
  let denied = false
  return marks.flatMap((mark, i): { mark: Mark; level: Level }[] => {
    if (mark.listOnly) return []
    const before = sentence.slice(0, mark.start)
    const after = sentence.slice(mark.end)
    // "no CE or RoHS certificate" denies both
    denied = DENIED_RE.test(before) || (denied && listed(marks[i - 1], mark))
    const capitals = mark.spelled === mark.spelled.toUpperCase()
    const small = mark.ambiguous && !capitals
    // the workspace's own name is a claim only with a certificate word after it
    const own = ownMarks.has(mark.spelled.toLowerCase())
    const led = !own && (BEFORE_MARK_RE.test(before) || (BEFORE_WEAK_RE.test(before) && PHRASE_END_RE.test(after)))
    const beside = small ? AFTER_SMALL_RE.test(after) : AFTER_MARK_RE.test(after) || led
    const isBadge = badge && !small && bare(sentence) === bare(mark.spelled)
    const inList = !small && (listed(marks[i - 1], mark) || listed(mark, marks[i + 1]))
    const claimed = beside || (!own && (mark.system || isBadge || inList || saidAsPartner))
    const unsure = doubted || DENIED_AFTER_RE.test(after) || BROUGHT_BY_OTHERS_RE.test(after)
    // plainly said not to be held: nothing to tell the merchant
    if (denied && !unsure) return []
    if (mark.vague) return [{ mark, level: 'warn' }]
    if (claimed && !unsure) return [{ mark, level: 'block' }]
    // the workspace's own name, or an ordinary word that happens to be spelled like a mark
    if (own || (!claimed && (small || EVERYDAY_RE.test(sentence.slice(mark.start))))) return []
    return [{ mark, level: 'warn' }]
  })
}

const LEGAL_ENDING_RE = /(?:(?:[\s,，]+(?:co|ltd|limited|inc|llc|gmbh|corp|corporation|company|sdn|bhd|pte|pty|plc|s\.a|b\.v)\.?)+|(?:股份)?有限公司)$/i

/** Takes the workspace's own names out, and says which of them are nothing but a mark ("KC"). */
function withoutNames(sentence: string, names: readonly string[]): { text: string; ownMarks: ReadonlySet<string> } {
  // a company is also called by its name without the legal ending
  const trimmed = names.flatMap((name) => [name.trim(), name.trim().replace(LEGAL_ENDING_RE, '')]).filter((name) => name.length > 1)
  const isMark = (name: string) => marksIn(name).some((mark) => mark.spelled === name)
  const text = trimmed
    .filter((name) => !isMark(name))
    .sort((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegex(name)}(?![A-Za-z0-9])`, 'giu'), '—'), sentence)
  return { text, ownMarks: new Set(trimmed.filter(isMark).map((name) => name.toLowerCase())) }
}

export function certificationClaimsIn(
  text: string,
  backing: CertificationBacking,
  options: { badge?: boolean } = {},
): { sentence: string; name: string; level: Level; holder?: string }[] {
  return text.split(/(?<=[。！？])|(?<=[.!?])(?=\s)|\n+/).flatMap((part) => {
    const sentence = part.trim()
    if (!sentence) return []
    const saidAsPartner = PARTNER_WORDS.some((words) => sentence.toLowerCase().includes(words))
    const allowed = saidAsPartner ? [...backing.own, ...backing.partner] : backing.own
    const { text: read, ownMarks } = withoutNames(sentence.replace(/(?<![A-Za-z])ISO\s*\/\s*IEC(?=[\s-]*\d)/gi, 'ISO'), backing.names ?? [])
    const badge = (options.badge ?? true) && !backing.products?.some((name) => bare(name) === bare(sentence))
    const levels = new Map<string, Level>()
    for (const { mark, level } of markLevels(read, badge, saidAsPartner, ownMarks)) {
      if (isClaimConfirmedByFacts(mark.name, allowed) || isClaimConfirmedByFacts(mark.spelled, allowed)) continue
      if (levels.get(mark.name) !== 'block') levels.set(mark.name, level)
    }
    return [...levels].map(([name, level]) => {
      // a partner's certificate, said as the merchant's own
      const holder = level === 'block' ? backing.holders?.find((h) => isClaimConfirmedByFacts(name, [...h.schemes]))?.holder : undefined
      return { sentence, name, level, ...(holder ? { holder } : {}) }
    })
  })
}

/** Whether this text says the certificate, which nothing backs any more, is held. */
export function namesCertificate(text: string, backing: CertificationBacking, schemeCode: string): boolean {
  const scheme = [schemeCode.replace(/^(?:(?:OWN|CERT|X)_)+/, '').replaceAll('_', ' ')]
  return certificationClaimsIn(text, backing).some((claim) => claim.level === 'block' && isClaimConfirmedByFacts(claim.name, scheme))
}

/**
 * A page's text. On the company page the story section is apart: it is taken off under Content > Company. A copy of that
 * page is an ordinary page, edited as a whole in the editor.
 */
function pageTexts(
  pageType: string | undefined,
  where: PageText['where'] & { readonly href: string },
  locale: PageText['locale'],
  content: unknown,
): PageText[] {
  const blocks = (content as { content?: { type?: unknown; props?: { id?: unknown } }[] } | null)?.content
  const isStory = (b: { type?: unknown; props?: { id?: unknown } }) => b.type === 'RichText' && String(b.props?.id).startsWith('company-story')
  if (pageType !== 'ABOUT' || !Array.isArray(blocks) || !blocks.some(isStory)) return [{ where, locale, content }]
  return [
    { where, locale, content: { ...(content as object), content: blocks.filter((b) => !isStory(b)) } },
    { where: { ...where, href: '/content/company' }, locale, content: { content: blocks.filter(isStory) } },
  ]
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
    holder: string | null
  }>(
    `SELECT f.attribute_key, f.value, f.unit, f.risk_level, d.names, ${OWN_CLAIM_SHOWN_SQL} AS own,
            (SELECT array_agg(c.scheme_code) FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED' AND c.claim_scope = 'AS_HOLDER'
                AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS schemes,
            (SELECT array_agg(c.scheme_code) FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED' AND c.claim_scope = 'MADE_BY_HOLDER'
                AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS partner_schemes,
            (SELECT min(c.holder_name) FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED' AND c.claim_scope = 'MADE_BY_HOLDER'
                AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS holder
       FROM fact f
       LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'
        AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [tenantId],
  )
  const own: string[] = []
  const partner: string[] = []
  const names = await tx.query<{ name: string; product: boolean }>(
    `SELECT name, product FROM (
       SELECT unnest(ARRAY[legal_name, display_name_zh]) AS name, false AS product FROM tenant WHERE id = $1::uuid
       UNION ALL SELECT v.value, false FROM company_profile p, jsonb_each_text(p.legal_names || p.short_names) v WHERE p.tenant_id = $1::uuid
       UNION ALL SELECT brand_name, false FROM tenant_brand_profile WHERE tenant_id = $1::uuid
       UNION ALL SELECT unnest(ARRAY[name_zh, model_no, sku]), true FROM product WHERE tenant_id = $1::uuid
       UNION ALL SELECT title, true FROM product_copy WHERE tenant_id = $1::uuid
     ) all_names WHERE name IS NOT NULL`,
    [tenantId],
  )
  const holders: { holder: string; schemes: string[] }[] = []
  for (const f of res.rows) {
    if (classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) !== 'certification') continue
    const texts = [
      factText({ value: f.value, unit: f.unit }),
      factLabel(f.attribute_key),
      certificateName(f.attribute_key) ?? '',
      ...Object.values(f.names ?? {}),
    ]
    if (f.own) own.push(...texts, ...(f.schemes ?? []))
    else if (f.partner_schemes) {
      partner.push(...texts, ...f.partner_schemes)
      if (f.holder) holders.push({ holder: f.holder, schemes: [...texts, ...f.partner_schemes] })
    }
  }
  const named = (product: boolean) => names.rows.filter((r) => r.product === product).map((r) => r.name)
  return { own, partner, holders, names: named(false), products: named(true) }
}

export interface CertificationFinding {
  readonly id: string
  readonly severity: 'BLOCKER' | 'WARNING'
  readonly code: 'unchecked_certification_claim' | 'certification_mention'
  readonly message: string
  readonly fixUrl: string
}

const PLACE_WORDS = {
  en: { page: 'page', product: 'product', company: 'company information', settings: 'header and footer' },
  'zh-CN': { page: '页面', product: '商品', company: '公司信息', settings: '页眉页脚' },
} as const

const DEFAULT_HREF = { page: '/editor', settings: '/editor', product: '/products/catalog', company: '/facts' } as const

export function certificationFindings(
  texts: readonly (MerchantText & { readonly badge?: boolean })[],
  backing: CertificationBacking,
  ui: 'en' | 'zh-CN',
  options: { rollback?: boolean } = {},
): CertificationFinding[] {
  const languages = new Intl.DisplayNames([ui], { type: 'language' })
  type Entry = { where: string; href: string; locale: string | null; sentence: string; level: Level; names: Set<string>; holder?: string }
  const found = new Map<string, Entry>()
  for (const { where, locale, content, badge } of texts) {
    for (const text of stringsOf(content)) {
      for (const { sentence, name, level, holder } of certificationClaimsIn(text, backing, { badge })) {
        const home = where.kind === 'page' && where.name === '/'
        const place = home ? (ui === 'en' ? 'Home page' : '首页') : `${PLACE_WORDS[ui][where.kind]} ${where.name}`.trim()
        const field = where.field ? `${ui === 'en' ? ', field ' : '，字段 '}${where.field}` : ''
        const language = locale ? (ui === 'en' ? ` (${languages.of(locale)})` : `（${languages.of(locale)}）`) : ''
        const label = `${place}${field}${language}`
        const href = where.href ?? DEFAULT_HREF[where.kind]
        const key = `${label}\n${href}\n${level}\n${sentence}`
        const entry: Entry = found.get(key) ?? { where: label, href, locale, sentence, level, names: new Set<string>() }
        entry.names.add(name)
        if (holder) entry.holder = holder
        found.set(key, entry)
      }
    }
  }
  // blockers first
  const entries = [...found.values()].sort((a, b) => Number(a.level === 'warn') - Number(b.level === 'warn'))
  return entries.map((entry, index) => {
    const names = [...entry.names].join(ui === 'en' ? ', ' : '、')
    const sentence = entry.sentence.length > 200 ? `${entry.sentence.slice(0, 200)}…` : entry.sentence
    const quoted = ui === 'en' ? `On ${entry.where}: "${sentence}" names ${names}` : `${entry.where}：“${sentence}”提到 ${names}`
    if (entry.level === 'warn') {
      return {
        id: `certification_mention_${index}`,
        severity: 'WARNING',
        code: 'certification_mention',
        message:
          ui === 'en'
            ? `${quoted}. If this says you hold the certificate, add it on Facts and wait for the check.`
            : `${quoted}。如果这句话表示你持有该证书，请在事实页登记证书并等待核对。`,
        fixUrl: entry.href,
      }
    }
    // a release being brought back cannot be edited: the page is
    const change =
      ui === 'en' ? (options.rollback ? 'Edit the page and publish instead' : 'Change the text') : options.rollback ? '请改为编辑页面后重新发布' : '请修改文字'
    const words = CERTIFICATE_WORDS[(entry.locale ?? ui) as SiteLocale]?.madeBy ?? CERTIFICATE_WORDS.en.madeBy
    const allowed = words === CERTIFICATE_WORDS.en.madeBy ? `${words} under ${names}.` : `${words} (${names})`
    const reason = entry.holder
      ? ui === 'en'
        ? `${quoted}. The checked certificate belongs to ${entry.holder}, not to you. Write "${allowed}", or add your own certificate on the Facts page and wait for the check.`
        : `${quoted}。核对通过的证书属于 ${entry.holder}，不是本公司。可写“${allowed}”，或在事实页登记本公司的证书并等待核对。`
      : ui === 'en'
        ? `${quoted}, with no checked certificate. ${change}, or add the certificate on the Facts page and wait for the check.`
        : `${quoted}，但没有核对通过的证书。${change}，或在事实页登记证书并等待核对。`
    return {
      id: `unchecked_certification_claim_${index}`,
      severity: 'BLOCKER',
      code: 'unchecked_certification_claim',
      message: entry.holder && options.rollback ? `${reason} ${change}${ui === 'en' ? '.' : '。'}` : reason,
      fixUrl: entry.href,
    }
  })
}

// The editor cannot save these kinds (see isEditablePageType): a finding on one leads to where its values are changed
const LOCKED_PAGE_FIX: Readonly<Record<string, string>> = {
  ABOUT: '/facts',
  CATEGORY: '/products/catalog',
  PRODUCT: '/products/catalog',
  ARTICLE: '/marketing/content-hub',
}
const pageFixHref = (type: string | undefined, id: string, locale: string) => LOCKED_PAGE_FIX[type ?? ''] ?? `/editor?pageId=${id}&locale=${locale}`

type PageText = MerchantText & { readonly where: { readonly kind: 'page'; readonly name: string } }

/** What is saved now: the header and footer, the pages (articles apart) and the product texts. */
async function draftTexts(tx: Tx, tenantId: string): Promise<{ settings: MerchantText[]; pages: PageText[]; products: MerchantText[] }> {
  const site = await tx.query<{ settings: Record<string, unknown> | null }>('SELECT settings FROM site WHERE tenant_id = $1::uuid', [tenantId])
  const pages = await tx.query<{ id: string; route: string; page_type: string; locales: Record<string, unknown> | null }>(
    `SELECT p.id, p.route, p.page_type, p.draft_data->'locales' AS locales FROM page p
      WHERE p.tenant_id = $1::uuid
        AND NOT EXISTS (SELECT 1 FROM content_hub_article a WHERE a.tenant_id = p.tenant_id AND a.site_page_id = p.id)
      ORDER BY p.created_at, p.id`,
    [tenantId],
  )
  const products = await tx.query<{ id: string; name: string; locale: string; title: string; description: string | null }>(
    `SELECT pr.id, coalesce(nullif(pr.model_no, ''), pr.name_zh, pr.slug) AS name, c.locale, c.title, c.description
       FROM product_copy c JOIN product pr ON pr.tenant_id = c.tenant_id AND pr.id = c.product_id
      WHERE c.tenant_id = $1::uuid AND pr.status = 'ACTIVE'
      ORDER BY pr.created_at, pr.id, c.locale`,
    [tenantId],
  )
  return {
    settings: settingsText(site.rows[0]?.settings),
    pages: pages.rows.flatMap((page) =>
      Object.entries(page.locales ?? {}).flatMap(([locale, content]) =>
        pageTexts(page.page_type, { kind: 'page', name: page.route, href: pageFixHref(page.page_type, page.id, locale) }, locale, content),
      ),
    ),
    products: products.rows.map((p) => ({
      // the title and description are edited with the other texts of the product, not with its facts
      where: { kind: 'product' as const, name: p.name, href: `/products/new-sku?tab=copy&product=${p.id}` },
      locale: p.locale,
      content: [p.title, p.description],
    })),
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
  readonly releaseSite?: { readonly pageTypes?: Readonly<Record<string, string>> } | null
  readonly articles?: readonly { pageId: string }[]
  readonly buyerPages?: object
  readonly hiddenFactIds?: ReadonlySet<string>
  /** certification facts that are not the merchant's own claim: their citations are cut before publishing */
  readonly claimOnlyFactIds?: ReadonlySet<string>
}

// built from checked certificate records, private to one buyer, or the workspace's own names and addresses
const NOT_BUYER_TEXT = new Set([
  ...NOT_TEXT,
  'certifications',
  'certificationFilters',
  'certificationHolders',
  'certificationMarks',
  'mark',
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

/** An option fact holds codes; a buyer reads their labels, in each language the pack has. */
function optionLabels(key: string, value: unknown): string[] {
  const { code, items } = (value ?? {}) as { code?: unknown; items?: unknown }
  const codes = [code, ...(Array.isArray(items) ? items : [])].filter((c): c is string => typeof c === 'string')
  const locales = Object.values(PACK_ENUM_LABELS[key] ?? {}) as Readonly<Record<string, string>>[]
  return [...new Set(codes.flatMap((c) => locales.flatMap((labels) => labels[c] ?? [])))]
}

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
    product_id: string | null
  }>(
    `SELECT f.id::text AS id, f.attribute_key, f.value, f.unit, f.risk_level, d.names,
            coalesce(nullif(p.model_no, ''), p.name_zh, p.slug) AS product, p.id::text AS product_id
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
    const labels = optionLabels(f.attribute_key, f.value)
    const shown =
      !assembled.hiddenFactIds?.has(f.id) &&
      (referenced.has(f.id) || [value, ...labels].some((said) => said.length > 3 && buyer.some((b) => b.text.includes(said))))
    if (!shown) return []
    const where = {
      kind: f.product ? ('product' as const) : ('company' as const),
      name: f.product ?? '',
      field: f.names?.[ui] ?? factLabel(f.attribute_key),
      href: f.product_id ? `/facts?product=${f.product_id}` : '/facts',
    }
    return [{ where, locale: null, content: labels.length ? labels : value, badge: false }]
  })
  const rest = buyer
    .filter((b) => !values.some((v) => [v.content].flat().some((said) => b.text.includes(said))))
    // generated from the company's facts: they are changed there
    .map((b) => ({ where: { kind: 'page' as const, name: b.page, href: '/facts' }, locale: null, content: b.text, badge: false }))
  return [...values, ...rest]
}

/**
 * What this release says about certifications; only a BLOCKER stops it. `active` is the one page an editor publish changes: the other pages and the header and footer
 * then stay as they are live, so their saved drafts are read. Reading the live text would lock a merchant out who has
 * such a sentence on two pages, because either publish would still carry the other one.
 */
export async function releaseCertificationFindings(
  db: Db,
  session: AdminSession,
  assembled: ReleaseContent,
  ui: 'en' | 'zh-CN',
  active?: { readonly route: string },
  options: { rollback?: boolean } = {},
): Promise<CertificationFinding[]> {
  const articles = new Set((assembled.articles ?? []).map((a) => a.pageId))
  const typeOf = assembled.releaseSite?.pageTypes ?? {}
  // read what will go online: the same citations are cut as at publishing
  const wall = (assembled.buyerPages as { certificateWall?: readonly { factIds: readonly string[] }[] } | undefined)?.certificateWall ?? []
  const onWall = new Set(wall.flatMap((record) => record.factIds))
  const published = <T>(document: T): T => withoutClaimCitations(document, assembled.claimOnlyFactIds ?? new Set(), onWall)
  const pages = assembled.authoredSpecPages
    .filter((p) => !(p.id && articles.has(p.id)) && (!active || p.route === active.route))
    .flatMap((p) =>
      pageTexts(
        typeOf[p.id ?? ''],
        { kind: 'page', name: p.route, href: p.id ? pageFixHref(typeOf[p.id], p.id, p.locale) : '/editor' },
        p.locale,
        published(p.document),
      ),
    )
  const products = assembled.generatedCatalogPages.flatMap((page) =>
    Object.entries((page.document as { locales?: Record<string, unknown> }).locales ?? {}).map(([locale, content]) => ({
      where: { kind: 'page' as const, name: page.route, href: '/products/catalog' },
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
    const texts = [...settings, ...pages, ...others, ...products, ...resolved]
    return certificationFindings(texts, await certificationBacking(tx, session.tenantId), ui, options)
  })
}

export interface ArticleNeedingCertificate {
  readonly id: string
  readonly pageId: string | null
  readonly title: string
  /** the certifications it claims or cites that have no checked certificate */
  readonly names: readonly string[]
}

export interface ArticleCertificationCheck extends ArticleNeedingCertificate {
  /** marks it only mentions: shown to the merchant, never a reason to leave it out */
  readonly mentions: readonly string[]
}

/** Articles that may not be shown: they claim or cite a certification with no checked certificate (B2-09). */
export async function articlesNeedingCertificate(tx: Tx, tenantId: string): Promise<ArticleNeedingCertificate[]> {
  return (await articleCertificationChecks(tx, tenantId)).filter((article) => article.names.length > 0)
}

export async function articleCertificationChecks(tx: Tx, tenantId: string): Promise<ArticleCertificationCheck[]> {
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
    const claims = stringsOf(a.texts).flatMap((text) => certificationClaimsIn(text, backing).filter((claim) => !explained(claim.name)))
    const names = new Set([
      ...claims.flatMap((claim) => (claim.level === 'block' ? [claim.name] : [])),
      ...(a.cited ?? []).flatMap((id) => unchecked.get(id) ?? []),
    ])
    const mentions = [...new Set(claims.map((claim) => claim.name))].filter((name) => !names.has(name))
    return names.size || mentions.length ? [{ id: a.id, pageId: a.pageId, title: a.title, names: [...names], mentions }] : []
  })
}

/** The publish result's line about an article that was left out. */
/** A line of a publish result, with the screen that deals with it. */
export interface PublishNotice {
  readonly text: string
  readonly href?: string
}

export function publishNotices(
  claims: readonly CertificationFinding[],
  omitted: readonly ArticleNeedingCertificate[],
  ui: 'en' | 'zh-CN',
  also: readonly PublishNotice[] = [],
  photos: readonly OmittedPhoto[] = [],
): PublishNotice[] {
  return [
    ...also,
    ...claims.map((claim) => ({ text: claim.message, href: claim.fixUrl })),
    ...leftOutPictureNotices(photos, ui),
    ...omitted.map((article) => ({ text: leftOutArticleNotice(article, ui), href: '/marketing/content-hub' })),
  ]
}

const PICTURES_NAMED = 5

const LEFT_OUT_PICTURE: Readonly<Record<OmittedPhoto['why'], readonly [en: string, zh: string]>> = {
  approve: [
    'it is not approved for the website, or has not passed the virus scan. Approve it on its picture page, then publish again.',
    '它还没有批准用于网站，或还没通过病毒扫描。请到图片页批准，再发布一次。',
  ],
  ai: ['AI pictures cannot be used there. Choose a real photo instead, then publish again.', '这里不能用 AI 生成的图片。请换一张实拍照片，再发布一次。'],
  unusable: [
    'this file cannot be approved for the website. Choose a real photo instead, then publish again.',
    '这个文件不能批准用于网站。请换一张实拍照片，再发布一次。',
  ],
  file_missing: ['its file is missing, upload it again, then publish again.', '它的文件缺失了，请重新上传，再发布一次。'],
}

/** The first few pictures by name, the rest as a number: a large catalogue must not bury everything else. */
export function leftOutPictureNotices(photos: readonly OmittedPhoto[], ui: 'en' | 'zh-CN'): PublishNotice[] {
  const en = ui === 'en'
  const named = photos.slice(0, PICTURES_NAMED).map((photo) => ({
    text: en
      ? `The picture "${photo.name}" will not appear on the website: ${LEFT_OUT_PICTURE[photo.why][0]}`
      : `图片「${photo.name}」不会出现在网站上：${LEFT_OUT_PICTURE[photo.why][1]}`,
    href: `/assets/photo/${photo.id.replaceAll('-', '')}`,
  }))
  const rest = photos.length - named.length
  if (rest <= 0) return named
  const more = en
    ? `${rest} more pictures will not appear on the website either. Check them in the picture library.`
    : `另有 ${rest} 张图片也不会出现在网站上，请到图片库查看。`
  return [...named, { text: more, href: '/assets' }]
}

export function leftOutArticleNotice(article: ArticleNeedingCertificate, ui: 'en' | 'zh-CN'): string {
  return ui === 'en'
    ? `The article "${article.title}" was left out: it names ${article.names.join(', ')}, with no checked certificate. It returns at the next publish after the check.`
    : `文章《${article.title}》本次未发布到网站：它提到 ${article.names.join('、')}，但没有核对通过的证书。核对通过后，下次发布时会自动恢复。`
}
