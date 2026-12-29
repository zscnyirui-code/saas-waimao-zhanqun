// /site/templates: switch the site's base template suite (materializing promised 8-page draft suite & rearranging draft blocks)
// or update its inquiry accent preset. Writes draft tables (site.settings + draft page/page_version) only; never auto-publishes live.
import { AppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { FULL_BUILTIN_SITE_TEMPLATES, type TemplateBlockRef } from '@platform/renderer/builtin-site-templates'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import {
  applyOverrides,
  checkContrast,
  coreRegistry,
  normalizeStoredDocument,
  type PageData,
  type PageType,
  SINGLETON_PAGE_TYPES,
  type ThemeOverrides,
  themeOverridesSchema,
} from '@platform/sitespec'
import { z } from 'zod'
import { fromPuckData } from '@/editor/puck-data'
import { walkAll } from '@/editor/tree'
import { countInquiryEntries, insertVersion } from './pages.ts'
import type { AdminSession } from './session.ts'

// Each pair meets 4.5:1.
const ACCENTS = {
  indigo: '#3730a3',
  ocean: '#075985',
  emerald: '#065f46',
  amber: '#92400e',
} as const
const ON_ACCENT = '#ffffff'

export const templateSwitchSchema = z.strictObject({
  themeId: z.string(),
  templateSlug: z.string().optional(),
  mode: z.enum(['switch_template', 'accent_only']),
  inquiryAccentPreset: z.enum(['indigo', 'ocean', 'emerald', 'amber']),
  applyScope: z.literal('draft_only'),
  rearrangeBlocks: z.boolean(),
  publish: z.literal(false),
  baseUpdatedAt: z.string(),
})

type TemplateSuitePageKind = 'home' | 'products' | 'product' | 'factory' | 'certifications' | 'oem' | 'resources' | 'contact'

interface TemplateSuitePageDescriptor {
  readonly kind: TemplateSuitePageKind
  readonly route: string
  readonly pageType: PageType
  readonly titleEn: string
  readonly titleZh: string
  readonly requiresInquiryForm: boolean
}

const TEMPLATE_SUITE_PAGES: readonly TemplateSuitePageDescriptor[] = [
  { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true },
  { kind: 'products', route: '/products', pageType: 'CUSTOM', titleEn: 'Product Catalog', titleZh: '产品目录', requiresInquiryForm: false },
  { kind: 'product', route: '/products/flagship', pageType: 'CUSTOM', titleEn: 'Product Detail', titleZh: '产品详情', requiresInquiryForm: true },
  { kind: 'factory', route: '/factory', pageType: 'FACTORY', titleEn: 'Company Profile', titleZh: '企业介绍', requiresInquiryForm: false },
  {
    kind: 'certifications',
    route: '/certifications',
    pageType: 'CUSTOM',
    titleEn: 'Quality & Certifications',
    titleZh: '质量认证',
    requiresInquiryForm: false,
  },
  { kind: 'oem', route: '/oem', pageType: 'OEM', titleEn: 'Case Showcase & OEM', titleZh: '案例展示与定制', requiresInquiryForm: false },
  { kind: 'resources', route: '/resources', pageType: 'FAQ', titleEn: 'FAQ & Resources', titleZh: '常见问答', requiresInquiryForm: false },
  { kind: 'contact', route: '/contact', pageType: 'CONTACT', titleEn: 'Contact & Inquiry', titleZh: '联系询盘', requiresInquiryForm: true },
]

const accentPreset = (overrides: ThemeOverrides) => Object.entries(ACCENTS).find(([, hex]) => hex === overrides.color?.accent)?.[0]
export const REVISION = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function nextUniqueBlockId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId)
    return baseId
  }
  let n = 2
  while (usedIds.has(`${baseId}-${n}`)) n += 1
  const candidate = `${baseId}-${n}`
  usedIds.add(candidate)
  return candidate
}

// Figma style names that are not the registry variant slug itself. Hero/ProductGrid follow
// FIGMA_LAYOUT_MAP in builtin-site-templates.ts; the rest are the same layout under the
// registry's name. A style with no entry and no slug match keeps no _variant, so the
// compiler falls back to theme.blockVariants / the first declared variant.
const FIGMA_STYLE_VARIANT_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Announcement: { Notice: 'bar', Promo: 'bar', 'Trade Show': 'bar' },
  Hero: { Centered: 'full-bleed', Stats: 'split', Form: 'split' },
  ProductGrid: { Grid: 'image-top', 'Spec Cards': 'image-top', Featured: 'side-by-side' },
  PageHeader: { Facts: 'banded' },
  CaseStudies: { Grid: 'cards', Split: 'alternating', Regions: 'cards' },
  Pricing: { 'Service Tiers': 'cards', 'Sample Offer': 'cards', 'Price Ladder': 'table' },
  SocialFollow: { 'Follow Bar': 'bar' },
  SocialFeed: { Feed: 'grid' },
}

/** Template figmaStyle -> registry _variant, only where the block declares that variant. */
export function resolveTemplateBlockVariant(blockType: string, figmaStyle: string | undefined): string | undefined {
  if (!figmaStyle) return undefined
  const declared = FULL_BLOCK_REGISTRY.get(blockType)?.variants ?? []
  if (declared.length === 0) return undefined
  const slug = figmaStyle
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (declared.includes(slug)) return slug
  const alias = FIGMA_STYLE_VARIANT_ALIASES[blockType]?.[figmaStyle]
  return alias && declared.includes(alias) ? alias : undefined
}

function buildStarterTemplateBlock(params: {
  readonly blockType: string
  readonly figmaStyle?: string
  readonly baseId: string
  readonly usedIds: Set<string>
  readonly pageMeta: TemplateSuitePageDescriptor
  readonly locale: SiteLocale
}): PageData['content'][number] | null {
  const { blockType, figmaStyle, baseId, usedIds, pageMeta, locale } = params
  if (blockType === 'Header' || blockType === 'Footer') return null
  const def = FULL_BLOCK_REGISTRY.get(blockType)
  if (!def) return null
  const defaults = structuredClone(def.defaults) as Record<string, unknown>
  const isZh = locale.startsWith('zh')

  // The one starter prop a template style carries besides its variant: Announcement
  // styles name the tone. Empty list defaults stay empty on purpose - those items are
  // fact/evidence/consent bound (stats, logos, testimonials, categories, downloads),
  // and invented demo items would publish as merchant claims (see unfilled-examples).
  if (blockType === 'Announcement' && (figmaStyle === 'Notice' || figmaStyle === 'Promo')) {
    defaults.tone = figmaStyle.toLowerCase()
  }

  if (blockType === 'PageHeader') {
    defaults.title = isZh ? pageMeta.titleZh : pageMeta.titleEn
  } else if (blockType === 'Hero') {
    defaults.headline = isZh ? pageMeta.titleZh : pageMeta.titleEn
  } else if (blockType === 'CertificateWall') {
    defaults.title = isZh ? '资质认证' : 'Certifications'
  } else if (blockType === 'InquiryForm') {
    defaults.title = isZh ? '获取报价与工程方案' : 'Request a Quote'
    defaults.submitLabel = isZh ? '发送询盘' : 'Send Inquiry'
    defaults.successMessage = isZh ? '感谢询盘，我们将尽快与您联系。' : 'Thank you. Our team will respond shortly.'
    defaults.consentText = isZh
      ? '提交即同意我们仅在回复本次商务询盘范围内处理您的联系方式。'
      : 'By submitting this form you agree that we process your contact details to reply.'
  }

  const id = nextUniqueBlockId(baseId, usedIds)
  const variant = resolveTemplateBlockVariant(blockType, figmaStyle)
  return {
    type: blockType,
    props: {
      ...defaults,
      id,
      _v: def.version ?? 1,
      ...(variant ? { _variant: variant } : {}),
    } as PageData['content'][number]['props'],
  }
}

export function buildTemplateLocalePageData(params: {
  readonly industry: string
  readonly pageMeta: TemplateSuitePageDescriptor
  readonly templateBlocks: readonly TemplateBlockRef[]
  readonly existingPage: PageData | undefined
  readonly locale: SiteLocale
  readonly rearrangeBlocks: boolean
}): PageData {
  const { industry, pageMeta, templateBlocks, existingPage, locale, rearrangeBlocks } = params
  const isZh = locale.startsWith('zh')
  const industrySlug = industry.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'suite'
  const effectiveBlocks = templateBlocks.filter(
    (b): b is TemplateBlockRef & { blockType: string } =>
      typeof b.blockType === 'string' && b.blockType !== 'Header' && b.blockType !== 'Footer' && FULL_BLOCK_REGISTRY.has(b.blockType),
  )

  if (existingPage && !rearrangeBlocks) {
    return existingPage
  }

  const usedIds = new Set<string>()
  const existingByType = new Map<string, PageData['content'][number][]>()
  const existingTopLevel = existingPage && Array.isArray(existingPage.content) ? existingPage.content : []

  if (existingPage) {
    walkAll(existingTopLevel as unknown[], (blk) => {
      if (typeof blk.props.id === 'string') usedIds.add(blk.props.id)
    })
    for (const blk of existingTopLevel) {
      const bucket = existingByType.get(blk.type) ?? []
      bucket.push(blk)
      existingByType.set(blk.type, bucket)
    }
  }

  const consumedRefs = new Set<PageData['content'][number]>()
  const content: PageData['content'][number][] = []

  effectiveBlocks.forEach((ref, idx) => {
    const bType = ref.blockType
    const bucket = existingByType.get(bType)
    const reused = bucket?.shift()
    if (reused) {
      consumedRefs.add(reused)
      // Merchant content stays; the template's style is what a switch changes.
      const variant = resolveTemplateBlockVariant(bType, ref.figmaStyle)
      content.push(
        variant && (reused.props as Record<string, unknown>)._variant !== variant
          ? { ...reused, props: { ...reused.props, _variant: variant } as PageData['content'][number]['props'] }
          : reused,
      )
      return
    }
    // the contact page asks through one form; more of them stay only where the merchant already has them
    if (pageMeta.kind === 'contact' && (bType === 'ContactForm' || bType === 'Consult')) return
    const created = buildStarterTemplateBlock({
      blockType: bType,
      figmaStyle: ref.figmaStyle,
      baseId: `tpl-${industrySlug}-${pageMeta.kind}-${idx + 1}`,
      usedIds,
      pageMeta,
      locale,
    })
    if (created) content.push(created)
  })

  for (const blk of existingTopLevel) {
    if (!consumedRefs.has(blk)) {
      content.push(blk)
    }
  }

  // a checked certificate is shown on the home page under every template; with none the block draws nothing
  if (pageMeta.kind === 'home' && !content.some((b) => b.type === 'CertificateWall')) {
    const wall = buildStarterTemplateBlock({
      blockType: 'CertificateWall',
      baseId: `tpl-${industrySlug}-${pageMeta.kind}-certificates`,
      usedIds,
      pageMeta,
      locale,
    })
    if (wall) content.push(wall)
  }

  const hasCoreInquiryEntry = content.some((b) => {
    const props = b.props as Record<string, unknown>
    return props.hidden !== true && Boolean(coreRegistry.get(b.type)?.inquiryEntry)
  })
  const neededInquiry = pageMeta.requiresInquiryForm || (existingPage ? countInquiryEntries(existingPage) > 0 : false)
  if (neededInquiry && (!hasCoreInquiryEntry || countInquiryEntries({ root: { props: { title: pageMeta.titleEn } }, content } as PageData) === 0)) {
    const inquiryBlk = buildStarterTemplateBlock({
      blockType: 'InquiryForm',
      baseId: `tpl-${industrySlug}-${pageMeta.kind}-inquiry`,
      usedIds,
      pageMeta,
      locale,
    })
    if (inquiryBlk) content.push(inquiryBlk)
  }

  const candidate: PageData = {
    root: existingPage?.root?.props?.title
      ? existingPage.root
      : {
          props: {
            title: isZh ? pageMeta.titleZh : pageMeta.titleEn,
          },
        },
    content,
  }

  const validated = fromPuckData(candidate, FULL_BLOCK_REGISTRY)
  if (!validated.ok) {
    throw new AppError('validation_failed', validated.issues.join('; '))
  }
  return validated.page
}

async function materializeTemplateSuitePagesInTx(params: {
  readonly tx: Tx
  readonly session: AdminSession
  readonly siteId: string
  readonly industry: string
  readonly siteLocales: readonly SiteLocale[]
  readonly rearrangeBlocks: boolean
}): Promise<void> {
  const { tx, session, siteId, industry, siteLocales, rearrangeBlocks } = params
  const matchedTemplate = FULL_BUILTIN_SITE_TEMPLATES.find((tpl) => tpl.industry === industry) ?? FULL_BUILTIN_SITE_TEMPLATES[0]
  if (!matchedTemplate) return

  const existingRes = await tx.query<{
    id: string
    route: string
    page_type: string
    draft_version: number
    draft_data: { schemaVersion: number; locales: Record<string, PageData> } | null
  }>(
    `SELECT id, route, page_type, draft_version, draft_data
       FROM page
      WHERE tenant_id = $1::uuid AND site_id = $2::uuid
      ORDER BY created_at ASC, id ASC
      FOR UPDATE`,
    [session.tenantId, siteId],
  )
  const existingPages = existingRes.rows

  for (const pageMeta of TEMPLATE_SUITE_PAGES) {
    const tplPage = matchedTemplate.pages.find((p) => p.kind === pageMeta.kind)
    const templateBlocks = tplPage?.blocks ?? []

    const existing =
      existingPages.find((r) => r.route === pageMeta.route) ??
      ((SINGLETON_PAGE_TYPES as readonly string[]).includes(pageMeta.pageType) ? existingPages.find((r) => r.page_type === pageMeta.pageType) : undefined)

    if (existing) {
      const normalizedOld = normalizeStoredDocument(existing.draft_data) ?? {
        schemaVersion: 1,
        locales: {} as Record<string, PageData>,
      }
      const nextLocales: Record<string, PageData> = { ...normalizedOld.locales }
      let mutated = false
      for (const loc of siteLocales) {
        const oldLocalePage = normalizedOld.locales[loc]
        if (oldLocalePage && !rearrangeBlocks) continue
        const nextLocalePage = buildTemplateLocalePageData({
          industry: matchedTemplate.industry,
          pageMeta,
          templateBlocks,
          existingPage: oldLocalePage,
          locale: loc,
          rearrangeBlocks,
        })
        if (JSON.stringify(nextLocalePage) !== JSON.stringify(oldLocalePage)) {
          nextLocales[loc] = nextLocalePage
          mutated = true
        }
      }
      if (mutated) {
        const nextDoc = { schemaVersion: normalizedOld.schemaVersion ?? 1, locales: nextLocales }
        const nextVersion = existing.draft_version + 1
        await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = $2 WHERE id = $3::uuid AND tenant_id = $4::uuid`, [
          JSON.stringify(nextDoc),
          nextVersion,
          existing.id,
          session.tenantId,
        ])
        await insertVersion(tx, session, existing.id, nextVersion, nextDoc)
      }
    } else {
      const localesMap: Record<string, PageData> = {}
      for (const loc of siteLocales) {
        localesMap[loc] = buildTemplateLocalePageData({
          industry: matchedTemplate.industry,
          pageMeta,
          templateBlocks,
          existingPage: undefined,
          locale: loc,
          rearrangeBlocks: true,
        })
      }
      const doc = { schemaVersion: 1, locales: localesMap }
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version)
         VALUES ($1::uuid, $2::uuid, $3, $4, 'DRAFT', $5::jsonb, 1)
         RETURNING id`,
        [session.tenantId, siteId, pageMeta.route, pageMeta.pageType, JSON.stringify(doc)],
      )
      const newPageId = inserted.rows[0]?.id
      if (newPageId) {
        await insertVersion(tx, session, newPageId, 1, doc)
        existingPages.push({
          id: newPageId,
          route: pageMeta.route,
          page_type: pageMeta.pageType,
          draft_version: 1,
          draft_data: doc,
        })
      }
    }
  }
}

// Publishing reads only settings.theme and falls back to the industry's first theme, so a site that has never saved
// settings is switchable too.
export function storedTheme(settings: unknown, industryPack: string) {
  const theme = (settings as { theme?: { id?: unknown; overrides?: unknown } } | null)?.theme
  const industry = industryPack === 'small_appliance' ? 'small_appliance' : 'lighting'
  const base = getBuiltinThemeById(String(theme?.id)) ?? ALL_BUILTIN_THEMES.find((t) => t.industry === industry) ?? ALL_BUILTIN_THEMES[0]
  return { themeId: base?.id ?? '', overrides: themeOverridesSchema.safeParse(theme?.overrides ?? {}).data ?? {} }
}

export async function loadTemplateSnapshot(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (
      await tx.query<{ id: string; settings: unknown; revision: string; pack: string; writable: boolean }>(
        `SELECT s.id, s.settings, ${REVISION.replace('updated_at', 's.updated_at')} AS revision, t.industry_pack AS pack,
           app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
         FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`,
        [session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'no site yet')
    const theme = storedTheme(row.settings, row.pack)
    return { siteId: row.id, ...theme, updatedAt: row.revision, canEdit: row.writable === true, inquiryAccentPreset: accentPreset(theme.overrides) }
  })
}

export async function saveSiteTemplate(db: Db, session: AdminSession, siteId: string, input: z.infer<typeof templateSwitchSchema>) {
  const theme = getBuiltinThemeById(input.themeId)
  if (!theme) throw new AppError('invalid_input', 'unknown theme')
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'page.edit', 'write')", [session.tenantId])
    if (!allowed.rows.length) throw new AppError('forbidden', 'page edit access required')
    const row = (
      await tx.query<{ settings: unknown; default_locale?: string; locales?: string[]; revision: string }>(
        `SELECT settings, default_locale, locales, ${REVISION} AS revision FROM site WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [siteId, session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    if (row.revision !== input.baseUpdatedAt) throw new AppError('conflict', 'site settings changed')
    const overrides = storedTheme(row.settings, '').overrides
    const next =
      input.mode === 'accent_only'
        ? { ...overrides, color: { ...overrides.color, accent: ACCENTS[input.inquiryAccentPreset], onAccent: ON_ACCENT } }
        : checkContrast(applyOverrides(theme.tokens, overrides)).length === 0
          ? overrides
          : {}
    if (checkContrast(applyOverrides(theme.tokens, next)).length) throw new AppError('validation_failed', 'contrast below 4.5:1')

    if (input.mode === 'switch_template' && input.rearrangeBlocks) {
      const enabledLocales = (Array.isArray(row.locales) ? row.locales : []).filter((l): l is SiteLocale => isSiteLocale(l))
      const fallbackLocale: SiteLocale = isSiteLocale(row.default_locale) ? row.default_locale : 'en'
      const siteLocales = enabledLocales.length > 0 ? [...new Set(enabledLocales)] : [fallbackLocale]
      await materializeTemplateSuitePagesInTx({
        tx,
        session,
        siteId,
        industry: theme.industry,
        siteLocales,
        rearrangeBlocks: input.rearrangeBlocks,
      })
    }

    const updated = await tx.query<{ revision: string }>(
      `UPDATE site SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales)))
         || jsonb_build_object('theme', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2 RETURNING ${REVISION} AS revision`,
      [siteId, session.tenantId, JSON.stringify({ id: theme.id, ...(Object.keys(next).length ? { overrides: next } : {}) })],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.template_switched', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, themeId: theme.id, updatedAt: updated.rows[0]?.revision }
  })
}
