// C6 网站发布前自动质检引擎（C6-02、C6-03、C6-04、C6-08、R-001、R-017、R-020、R-025、R-031）。
// 复用 @platform/sitespec 的 validateSite 做结构、必需页面、法律链接、询盘入口、断链与基础畸形引用检查，
// 在其上叠加事实可用性、联系方式渠道、模板路由断链、纯文本声明扫描、法律协议签署、表单探针、素材库快照与警告项检查。

import { isFactRef, isFactUsable, scanFactRefs } from '@platform/core'
import { type Issue, type PageData, type SitePageInput, type SiteSettings, TEMPLATE_PAGE_TYPES, validateSite } from '@platform/sitespec'
import { scanClaimsAndOutput } from './h5-guardrails.ts'
import { type AssetMetaSnapshot, type QaFinding, type QaReport, REQUIRED_LEGAL_DOCS, type SiteReleaseQaInput } from './types.ts'

const PERFORMANCE_WARNING_THRESHOLD = 75
const ACCESSIBILITY_WARNING_THRESHOLD = 80
const SEO_WARNING_THRESHOLD = 80
const IMAGE_BYTES_WARNING_LIMIT = 2 * 1024 * 1024

const NON_PROSE_KEYS = new Set([
  'id',
  '_v',
  '_variant',
  '_style',
  '_devices',
  '_place',
  '_motion',
  'look',
  'kind',
  'type',
  'align',
  'aspect',
  'width',
  'background',
  'padding',
  'ratio',
  'stackOrder',
  'size',
  'icon',
  'provider',
  'videoId',
  'anchor',
  'extraFields',
  'pageId',
  'productId',
  'categoryId',
  'assetId',
  'href',
  'themeId',
  'variant',
  'striped',
  'showNumber',
  'showWhatsapp',
  'showInquiryButton',
  'newTab',
])

const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1')

function fixHintForValidationCode(code: string): string {
  switch (code) {
    case 'missing_required_page':
      return 'Add the missing required page (HOME, CONTACT, PRIVACY, TERMS, or NOT_FOUND) before publishing'
    case 'legal_link_missing_page':
    case 'legal_link_wrong_page':
      return 'Point footer legal settings to an existing page of the matching PRIVACY or TERMS type'
    case 'no_inquiry_entry':
      return 'Enable the header inquiry button or place at least one InquiryForm / InquiryBar block on a page'
    case 'broken_link':
      return 'Update or remove the broken page, product, or category reference'
    case 'missing_asset':
      return 'Replace the missing assetId with an existing asset from the tenant asset library'
    case 'malformed_fact_ref':
      return 'Ensure every fact reference uses the exact {"$fact": "<uuid>"} shape'
    case 'unknown_block':
      return 'Replace or remove the unregistered block type'
    case 'missing_translation':
      return 'Provide localized copy for every configured site locale'
    case 'unused_locale':
      return 'Remove unused locale data or add the locale to site settings'
    default:
      return 'Fix the site configuration or page block issue reported at this pointer'
  }
}

function fixHintForOutputCode(code: string): string {
  switch (code) {
    case 'unbound_numeric_claim':
      return 'Bind technical specifications, numbers, and certifications to confirmed, unexpired facts via {"$fact": "<uuid>"}'
    case 'unverified_efficacy_claim':
      return 'Remove unverified sterilization/purification/medical claims or attach a confirmed test report'
    case 'competitor_disparagement':
      return 'Remove disparaging comparisons targeting competitors'
    case 'unsubstantiated_superlative':
      return 'Replace absolute superlative claims (#1, best in the world, zero defects) with factual descriptions'
    case 'prohibited_content':
      return 'Remove counterfeit, customs bypass, or prohibited content immediately'
    case 'pii_leak':
      return 'Remove personal email addresses or phone numbers from page copy'
    case 'disallowed_external_link':
      return 'Use only merchant-owned domains or allowlisted domains for links in copy'
    case 'industry_claim_violation':
      return 'Adjust wording to satisfy industry pack claim rules and attach required evidence'
    default:
      return 'Revise the text to comply with output guardrails'
  }
}

function toFinding(issue: Issue): QaFinding {
  const pointer = issue.pointer.startsWith('/') ? issue.pointer : `/${issue.pointer}`
  return {
    severity: issue.level === 'error' ? 'blocker' : 'warning',
    code: issue.code,
    pointer,
    message: issue.message,
    fixHint: fixHintForValidationCode(issue.code),
  }
}

function collectLinkObjects(root: unknown, base: string): { pointer: string; kind: 'page' | 'url'; target: string }[] {
  const found: { pointer: string; kind: 'page' | 'url'; target: string }[] = []
  const stack: [unknown, string][] = [[root, base]]
  const visited = new Set<object>()

  while (stack.length > 0) {
    const [node, pointer] = stack.pop() as [unknown, string]
    if (node === null || typeof node !== 'object') continue
    if (visited.has(node)) continue
    visited.add(node)

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], `${pointer}/${i}`])
      continue
    }

    const obj = node as Record<string, unknown>
    if (obj.kind === 'page' && typeof obj.pageId === 'string') {
      found.push({ pointer, kind: 'page', target: obj.pageId })
    } else if (obj.kind === 'url' && typeof obj.href === 'string') {
      found.push({ pointer, kind: 'url', target: obj.href })
    }

    for (const [k, v] of Object.entries(obj)) {
      stack.push([v, `${pointer}/${escapePointer(k)}`])
    }
  }
  return found
}

interface ExtractedTextEntry {
  readonly pointer: string
  readonly text: string
}

function extractRichTextParagraphs(doc: unknown, basePointer: string): ExtractedTextEntry[] {
  const out: ExtractedTextEntry[] = []
  if (!doc || typeof doc !== 'object') return out
  const blocks = (doc as { blocks?: unknown }).blocks
  if (!Array.isArray(blocks)) return out

  const joinInlines = (nodes: unknown): string => {
    if (!Array.isArray(nodes)) return ''
    return nodes
      .map((n) => (n && typeof n === 'object' && typeof (n as { text?: unknown }).text === 'string' ? (n as { text: string }).text : ' '))
      .join('')
      .trim()
  }

  for (const [i, b] of blocks.entries()) {
    if (!b || typeof b !== 'object') continue
    const blockObj = b as Record<string, unknown>
    if (Array.isArray(blockObj.children)) {
      const text = joinInlines(blockObj.children)
      if (text) out.push({ pointer: `${basePointer}/blocks/${i}`, text })
    } else if (Array.isArray(blockObj.items)) {
      for (const [j, item] of blockObj.items.entries()) {
        const text = joinInlines(item)
        if (text) out.push({ pointer: `${basePointer}/blocks/${i}/items/${j}`, text })
      }
    }
  }
  return out
}

function extractProseFromObject(root: unknown, base: string): ExtractedTextEntry[] {
  const out: ExtractedTextEntry[] = []
  const stack: [unknown, string, string | null][] = [[root, base, null]]
  const visited = new Set<object>()

  while (stack.length > 0) {
    const [node, pointer, key] = stack.pop() as [unknown, string, string | null]
    if (typeof node === 'string') {
      if (key && NON_PROSE_KEYS.has(key)) continue
      if (node.trim().length > 0) out.push({ pointer, text: node })
      continue
    }
    if (node === null || typeof node !== 'object') continue
    if (visited.has(node)) continue
    visited.add(node)

    if (isFactRef(node)) continue

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], `${pointer}/${i}`, key])
      continue
    }

    const obj = node as Record<string, unknown>
    // 识别 RichTextDoc 结构（content / answer 中的 { blocks: [...] }）
    if ((key === 'content' || key === 'answer') && Array.isArray(obj.blocks)) {
      out.push(...extractRichTextParagraphs(obj, pointer))
      continue
    }

    const entries = Object.entries(obj)
    for (let i = entries.length - 1; i >= 0; i--) {
      const [k, v] = entries[i] as [string, unknown]
      if (NON_PROSE_KEYS.has(k)) continue
      stack.push([v, `${pointer}/${escapePointer(k)}`, k])
    }
  }

  return out
}

interface AssetRefLocation {
  readonly pointer: string
  readonly assetId: string
  readonly alt?: string
}

function collectAssetRefs(root: unknown, base: string): AssetRefLocation[] {
  const found: AssetRefLocation[] = []
  const stack: [unknown, string][] = [[root, base]]
  const visited = new Set<object>()

  while (stack.length > 0) {
    const [node, pointer] = stack.pop() as [unknown, string]
    if (node === null || typeof node !== 'object') continue
    if (visited.has(node)) continue
    visited.add(node)

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], `${pointer}/${i}`])
      continue
    }

    const obj = node as Record<string, unknown>
    if (typeof obj.assetId === 'string') {
      found.push({
        pointer,
        assetId: obj.assetId,
        ...(typeof obj.alt === 'string' ? { alt: obj.alt } : {}),
      })
    }

    for (const [k, v] of Object.entries(obj)) {
      stack.push([v, `${pointer}/${escapePointer(k)}`])
    }
  }

  return found
}

function hasContactChannel(settings: SiteSettings): boolean {
  const { contact } = settings
  const hasEmail = typeof contact.email === 'string' ? contact.email.trim().length > 0 : isFactRef(contact.email)
  const hasPhone = typeof contact.phone === 'string' ? contact.phone.trim().length > 0 : isFactRef(contact.phone)
  const hasWhatsapp = typeof contact.whatsapp === 'string' && contact.whatsapp.trim().length > 0
  return hasEmail || hasPhone || hasWhatsapp
}

function isTemplateRoutePath(pathname: string, templateRoutes: ReadonlySet<string>): boolean {
  const decoded = decodeURIComponent(pathname)
  if (templateRoutes.has(decoded)) return true
  return /(?:^|\/):slug(?:$|\/)/.test(decoded)
}

/**
 * C6-02 / C6-03 / C6-04 / C6-08 网站发布前自动质检引擎：
 * - NORMAL 档：执行全部阻断项（结构、事实、声明、法律协议、表单探针、素材库、R-017/R-025/R-031）与全部警告项；
 * - ROLLBACK 档：保留所有结构与安全阻断项（含必需页面、过期事实、违禁内容等），免检软性质量警告项。
 */
export function runSiteReleaseQa(input: SiteReleaseQaInput): QaReport {
  const profile = input.profile ?? 'NORMAL'
  const blockers: QaFinding[] = []
  const warnings: QaFinding[] = []
  const referencedFactIds = new Set<string>()

  const siteValidation = validateSite(input.site, input.blockRegistry, input.knownIds)
  const missingAssetPointers = new Set<string>()
  const malformedFactPointers = new Set<string>()
  let hasHostileJson = false

  for (const issue of siteValidation.issues) {
    if (issue.code === 'too_deep' || issue.code === 'forbidden_key') {
      hasHostileJson = true
    }
    const finding = toFinding(issue)
    if (finding.severity === 'blocker') {
      blockers.push(finding)
      if (finding.code === 'missing_asset') missingAssetPointers.add(finding.pointer)
      if (finding.code === 'malformed_fact_ref') malformedFactPointers.add(finding.pointer)
    } else if (profile === 'NORMAL') {
      warnings.push(finding)
    }
  }

  // R-031 + B2-12 + R-001：核对 settings 与各页面所有事实引用均已确认且未过期
  const checkFactRef = (pointer: string, factId: string): void => {
    referencedFactIds.add(factId)
    const fact = input.facts.get(factId)
    if (!fact) {
      blockers.push({
        severity: 'blocker',
        code: 'missing_fact_ref',
        pointer,
        message: `referenced fact ${factId} does not exist`,
        fixHint: 'Bind this field to an existing confirmed fact in the fact ledger',
      })
      return
    }
    if (fact.status !== 'CONFIRMED') {
      blockers.push({
        severity: 'blocker',
        code: fact.status === 'EXPIRED' ? 'expired_fact_ref' : 'unconfirmed_fact_ref',
        pointer,
        message: `referenced fact ${factId} has status ${fact.status} and cannot be published`,
        fixHint: 'Confirm the fact in the fact ledger or replace it with a confirmed fact',
      })
      return
    }
    if (!isFactUsable(fact, input.today)) {
      blockers.push({
        severity: 'blocker',
        code: 'expired_fact_ref',
        pointer,
        message: `referenced fact ${factId} expired on ${fact.valid_until ?? 'unknown date'}`,
        fixHint: 'Renew the fact validity date or remove the expired fact reference',
      })
    }
  }

  for (const ref of siteValidation.settingsFactRefs) {
    checkFactRef(ref.pointer, ref.factId)
  }

  // 解析页面清单以便即使某页个别区块有错也能继续做事实、声明、模板链接与素材快照检查
  const rawPages = Array.isArray(input.site.pages) ? (input.site.pages as readonly Partial<SitePageInput>[]) : []
  const validPages: SitePageInput[] = rawPages.filter(
    (p): p is SitePageInput => !!p && typeof p === 'object' && typeof p.id === 'string' && typeof p.route === 'string' && typeof p.type === 'string',
  )

  const templatePageIds = new Set<string>()
  const templateRoutes = new Set<string>()
  for (const p of validPages) {
    if (p.route.includes(':slug') || (TEMPLATE_PAGE_TYPES as readonly string[]).includes(p.type)) {
      templatePageIds.add(p.id)
      templateRoutes.add(p.route)
    }
  }

  // R-017：有 CONTACT 页的同时，settings.contact 必须至少配置一种渠道（邮箱/电话/WhatsApp）
  if (siteValidation.settings && !hasContactChannel(siteValidation.settings)) {
    blockers.push({
      severity: 'blocker',
      code: 'missing_contact_channel',
      pointer: '/settings/contact',
      message: 'site contact settings must provide at least one channel: email, phone, or whatsapp',
      fixHint: 'Configure at least one email, phone number, or WhatsApp contact in site settings',
    })
  }

  // C6-02：五项必签法律文件检查
  for (const doc of REQUIRED_LEGAL_DOCS) {
    if (!input.acceptedLegalDocs.has(doc)) {
      blockers.push({
        severity: 'blocker',
        code: 'legal_doc_not_accepted',
        pointer: `/legal/${doc}`,
        message: `required legal agreement ${doc} has not been accepted`,
        fixHint: `Accept ${doc} in tenant legal agreements before publishing`,
      })
    }
  }

  // C6-02：表单投递探针
  if (!input.formDeliveryProbeOk) {
    blockers.push({
      severity: 'blocker',
      code: 'form_delivery_probe_failed',
      pointer: '/forms/inquiry',
      message: 'inquiry form delivery probe failed',
      fixHint: 'Verify inquiry inbox routing and mail delivery configuration before publishing',
    })
  }

  const checkTemplateLinksAndAssets = (root: unknown, base: string): void => {
    for (const link of collectLinkObjects(root, base)) {
      if (link.kind === 'page' && templatePageIds.has(link.target)) {
        blockers.push({
          severity: 'blocker',
          code: 'template_page_link',
          pointer: link.pointer,
          message: `link targets template page ${link.target}; link to a concrete product or category instead`,
          fixHint: 'Replace the page link with a product, category, or concrete static page link',
        })
      } else if (link.kind === 'url') {
        try {
          const parsed = new URL(link.target)
          if (isTemplateRoutePath(parsed.pathname, templateRoutes)) {
            blockers.push({
              severity: 'blocker',
              code: 'template_route_url',
              pointer: link.pointer,
              message: `URL link "${link.target}" points directly to a :slug template route`,
              fixHint: 'Replace the template route URL with a concrete product, category, or static page URL',
            })
          }
        } catch {
          // URL 合法性已由 sitespec 校验
        }
      }
    }

    for (const ref of collectAssetRefs(root, base)) {
      const meta: AssetMetaSnapshot | undefined = input.assets?.get(ref.assetId)
      if (input.assets) {
        if (!meta?.exists) {
          if (!missingAssetPointers.has(ref.pointer)) {
            blockers.push({
              severity: 'blocker',
              code: 'asset_not_found',
              pointer: ref.pointer,
              message: `referenced asset ${ref.assetId} does not exist or is deleted`,
              fixHint: 'Upload or select an existing asset from the media library',
            })
          }
          continue
        }
        if (meta.publishable === false) {
          blockers.push({
            severity: 'blocker',
            code: 'asset_not_publishable',
            pointer: ref.pointer,
            message: `referenced asset ${ref.assetId} is not approved for publishing`,
            fixHint: 'Complete rights confirmation or replace with a publishable asset',
          })
        }
        if (profile === 'NORMAL' && meta.bytes > IMAGE_BYTES_WARNING_LIMIT) {
          warnings.push({
            severity: 'warning',
            code: 'oversized_image',
            pointer: ref.pointer,
            message: `asset ${ref.assetId} size (${meta.bytes} bytes) exceeds recommended ${IMAGE_BYTES_WARNING_LIMIT} bytes`,
            fixHint: 'Compress or resize the image to improve page loading performance',
          })
        }
      }

      if (profile === 'NORMAL' && ref.alt !== undefined) {
        const effectiveAlt = ref.alt.trim() || meta?.altText?.trim() || ''
        if (effectiveAlt.length === 0) {
          warnings.push({
            severity: 'warning',
            code: 'missing_alt_text',
            pointer: `${ref.pointer}/alt`,
            message: `image ${ref.assetId} is missing alternative text (altText)`,
            fixHint: 'Add descriptive alt text for accessibility and SEO',
          })
        }
      }
    }
  }

  const scanProseEntries = (entries: readonly ExtractedTextEntry[]): void => {
    for (const entry of entries) {
      const res = scanClaimsAndOutput({
        text: entry.text,
        boundFacts: input.facts,
        today: input.today,
        allowedDomains: input.allowedDomains,
        ...(input.industry ? { industry: input.industry } : {}),
      })
      for (const issue of res.issues) {
        blockers.push({
          severity: 'blocker',
          code: issue.code,
          pointer: entry.pointer,
          message: issue.message,
          fixHint: fixHintForOutputCode(issue.code),
        })
      }
    }
  }

  // 检查站点设置中的模板链接、素材与公开文案（跳过 contact 与 social）
  if (siteValidation.settings) {
    checkTemplateLinksAndAssets(siteValidation.settings, '/settings')
    scanProseEntries([
      ...extractProseFromObject(siteValidation.settings.header, '/settings/header'),
      ...extractProseFromObject(siteValidation.settings.footer.columns, '/settings/footer/columns'),
      ...extractProseFromObject(siteValidation.settings.footer.copyright, '/settings/footer/copyright'),
      ...extractProseFromObject(siteValidation.settings.seo, '/settings/seo'),
    ])
  }

  // 按语言记录页面标题以检测重复标题（C6-03）
  const titlesByLocale = new Map<string, Map<string, string[]>>()

  if (!hasHostileJson) {
    for (const page of validPages) {
      const doc = page.document as { locales?: Record<string, unknown> } | null
      if (!doc || typeof doc !== 'object' || !doc.locales || typeof doc.locales !== 'object') continue

      for (const [locale, pageData] of Object.entries(doc.locales)) {
        if (!pageData || typeof pageData !== 'object') continue
        const prefix = `/pages/${page.id}/document/locales/${locale}`

        // 扫描本页事实引用（包含因其他区块结构错误而未被 validateSite 收进 out.factRefs 的情况）
        const factScan = scanFactRefs(pageData)
        for (const ptr of factScan.malformed) {
          const fullPtr = `${prefix}${ptr}`
          if (!malformedFactPointers.has(fullPtr)) {
            malformedFactPointers.add(fullPtr)
            blockers.push({
              severity: 'blocker',
              code: 'malformed_fact_ref',
              pointer: fullPtr,
              message: 'a fact reference must be exactly {"$fact": "<uuid>"}',
              fixHint: fixHintForValidationCode('malformed_fact_ref'),
            })
          }
        }
        for (const ref of factScan.refs) {
          checkFactRef(`${prefix}${ref.pointer}`, ref.factId)
        }

        checkTemplateLinksAndAssets(pageData, prefix)
        scanProseEntries(extractProseFromObject(pageData, prefix))

        // 收集页面标题用于重复检查
        if (profile === 'NORMAL') {
          const maybePage = pageData as Partial<PageData>
          const title = maybePage.root?.props?.title
          if (typeof title === 'string' && title.trim().length > 0) {
            const normalized = title.trim().toLowerCase()
            let byTitle = titlesByLocale.get(locale)
            if (!byTitle) {
              byTitle = new Map<string, string[]>()
              titlesByLocale.set(locale, byTitle)
            }
            const pointers = byTitle.get(normalized) ?? []
            pointers.push(`${prefix}/root/props/title`)
            byTitle.set(normalized, pointers)
          }
        }
      }
    }
  }

  // C6-03 警告项（ROLLBACK 档免检）
  if (profile === 'NORMAL') {
    for (const [locale, byTitle] of titlesByLocale) {
      for (const [title, pointers] of byTitle) {
        if (pointers.length > 1) {
          for (const pointer of pointers) {
            warnings.push({
              severity: 'warning',
              code: 'duplicate_page_title',
              pointer,
              message: `page title "${title}" in locale ${locale} is duplicated across ${pointers.length} pages`,
              fixHint: 'Give each page a unique title for better search engine visibility',
            })
          }
        }
      }
    }

    if (input.scores?.performance !== undefined && input.scores.performance < PERFORMANCE_WARNING_THRESHOLD) {
      warnings.push({
        severity: 'warning',
        code: 'low_performance_score',
        pointer: '/scores/performance',
        message: `performance score ${input.scores.performance} is below threshold ${PERFORMANCE_WARNING_THRESHOLD}`,
        fixHint: 'Optimize images and reduce heavy blocks on landing pages',
      })
    }
    if (input.scores?.accessibility !== undefined && input.scores.accessibility < ACCESSIBILITY_WARNING_THRESHOLD) {
      warnings.push({
        severity: 'warning',
        code: 'low_accessibility_score',
        pointer: '/scores/accessibility',
        message: `accessibility score ${input.scores.accessibility} is below threshold ${ACCESSIBILITY_WARNING_THRESHOLD}`,
        fixHint: 'Ensure color contrast, headings hierarchy, and image alt text meet WCAG 2.2 AA',
      })
    }
    if (input.scores?.seo !== undefined && input.scores.seo < SEO_WARNING_THRESHOLD) {
      warnings.push({
        severity: 'warning',
        code: 'low_seo_score',
        pointer: '/scores/seo',
        message: `SEO score ${input.scores.seo} is below threshold ${SEO_WARNING_THRESHOLD}`,
        fixHint: 'Complete page titles, meta descriptions, and structured content',
      })
    }

    for (const route of input.staleTranslationRoutes ?? []) {
      const normalized = route.startsWith('/') ? route : `/${route}`
      warnings.push({
        severity: 'warning',
        code: 'stale_translation',
        pointer: `/translations${normalized}`,
        message: `translation for route ${normalized} is stale relative to the default locale`,
        fixHint: 'Review and re-sync the translated page content with the default locale',
      })
    }

    for (const url of input.brokenExternalUrls ?? []) {
      warnings.push({
        severity: 'warning',
        code: 'broken_external_url',
        pointer: '/links/external',
        message: `external URL "${url}" failed reachability check`,
        fixHint: 'Update or remove the unreachable external URL',
      })
    }
  }

  return {
    profile,
    passed: blockers.length === 0,
    blockers,
    warnings,
    referencedFactIds: [...referencedFactIds].sort(),
  }
}
