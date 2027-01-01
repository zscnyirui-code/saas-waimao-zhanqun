// #70 / C5-01: turn the chosen style into stored draft pages. No model writes any copy: the text is the built-in
// skeleton plus the company's registered name and its confirmed company facts (referenced, never retyped).
// Existing drafts are never overwritten; choosing another style only changes the site's theme.

import { isDeepStrictEqual } from 'node:util'
import { AppError, assertCan, isRole, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { extractPersistedInquiryFormFromSiteSettings } from '@platform/db-repositories/c3-inquiry-settings'
import { BUILTIN_DEMOS, type BuiltinDemo, getBuiltinDemo } from '@platform/renderer/builtin-demos'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { coreRegistry, type PageData, type PageType, type SiteSettings, siteSettingsSchema } from '@platform/sitespec'
import { z } from 'zod'
import { demoHomePage } from '@/app/editor/demo-page'
import { createDefaultInquiryDesignerFields } from '@/app/editor/form-designer/form-designer-model'
import { fromPuckData } from '@/editor/puck-data'
import { COMPANY_NAME_COLUMNS, type CompanyNameSource, companyNameFor } from '@/server/company-names'
import { createSitePageInTx, replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import { saveInquiryDesigner } from '@/server/inquiry-form-designer'
import { buildDefaultCompliancePage } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'
import { buyerSpecName } from '@/server/spec-names'
import { isInternalFact } from '../lib/fact-evidence-rule.ts'

export const generateDraftSchema = z.strictObject({
  scheme: z.enum(['A', 'B', 'C']),
  theme: z.enum(['technical', 'architectural', 'catalog']),
  builtinThemeId: z.string().min(1).max(60),
  locale: z.enum(['zh-CN', 'en']),
  /** one of the demo designs: its theme and pages are put on the draft the way the editor's gallery does it */
  demoId: z
    .string()
    .refine((id) => BUILTIN_DEMOS.some((demo) => demo.id === id), 'unknown design')
    .optional(),
})

export interface GeneratedDraft {
  readonly mode: 'template_fallback'
  readonly aiRewritten: false
  readonly draftId: string
  readonly pages: readonly ('home' | 'company' | 'contact')[]
  /** the merchant's saved colours could not be read in the chosen design and were taken off */
  readonly colorsRemoved?: boolean
  /** Addresses of every skeleton page the site now has. */
  readonly routes: readonly string[]
}

const PAGES: readonly { type: PageType; route: string }[] = [
  { type: 'HOME', route: '/' },
  { type: 'ABOUT', route: '/company' },
  { type: 'CONTACT', route: '/contact' },
  { type: 'PRIVACY', route: '/privacy' },
  { type: 'TERMS', route: '/terms' },
]

type Company = CompanyNameSource
type CompanyFact = { readonly id: string; readonly attribute_key: string; readonly names?: Readonly<Record<string, string>> | null }

const word = (locale: SiteLocale, en: string, cn: string, tw: string) => (locale === 'zh-TW' ? tw : locale.startsWith('zh') ? cn : en)
const nameFor = (company: Company, locale: SiteLocale) => companyNameFor(company, locale)

/** The product list of a new home page. It lists whatever is on sale when the site is published; the published page leaves it out while there is nothing */
export const starterProductList = (locale: SiteLocale) => ({
  type: 'ProductGrid',
  props: {
    id: 'home-products',
    _v: 1,
    title: word(locale, 'Products', '产品', '產品'),
    source: { kind: 'all' },
    limit: 12,
    columns: 3,
    showInquiryButton: true,
  },
})

function skeletonPage(type: PageType, locale: SiteLocale, company: Company, facts: readonly CompanyFact[]): PageData {
  // Legal pages are stored without a company name; publishing fills in the current one
  if (type !== 'HOME' && type !== 'ABOUT') return buildDefaultCompliancePage(type, locale)
  const name = nameFor(company, locale)
  const inquiry = buildDefaultCompliancePage('HOME', locale).content
  const products = type === 'HOME' ? [starterProductList(locale)] : []
  const table =
    facts.length > 0
      ? [
          {
            type: 'SpecTable',
            props: {
              id: 'company-facts',
              _v: 1,
              title: word(locale, 'Company information', '公司信息', '公司資訊'),
              striped: true,
              source: {
                kind: 'rows',
                rows: facts.map((f) => ({ label: buyerSpecName(f.attribute_key, f.names, locale).slice(0, 60), value: { $fact: f.id } })),
              },
            },
          },
        ]
      : []
  return {
    root: { props: { title: type === 'HOME' ? word(locale, 'Home', '首页', '首頁') : word(locale, 'Company', '公司介绍', '公司介紹') } },
    content: [
      { type: 'Hero', props: { id: 'company-hero', _v: 1, headline: name, media: { kind: 'none' }, align: 'start' } },
      ...products,
      ...table,
      ...inquiry,
    ],
  } as PageData
}

/** The home page a new workspace starts with: its own name and an inquiry form, nothing made up. */
export function starterHomePage(companyName: string): PageData {
  return skeletonPage('HOME', 'en', { legal_name: companyName, display_name_zh: null }, [])
}

/** The starter page of workspaces that signed up before it listed products */
const withoutProducts = (page: PageData): PageData => ({ ...page, content: page.content.filter((block) => block.type !== 'ProductGrid') })

/** True while a home page is still exactly what signup put there, so generating may replace it. */
function isUntouchedSeed(version: number, stored: unknown, companyName: string): boolean {
  return (
    version === 1 &&
    [starterHomePage(companyName), withoutProducts(starterHomePage(companyName)), demoHomePage('en')].some((seed) => {
      const parsed = fromPuckData(seed, coreRegistry)
      return parsed.ok && isDeepStrictEqual(stored, parsed.page)
    })
  )
}

async function ensureSite(tx: Tx, tenantId: string): Promise<{ id: string; default_locale: SiteLocale; locales: SiteLocale[]; settings: unknown }> {
  const find = () =>
    tx.query<{ id: string; default_locale: string; locales: string[]; settings: unknown }>(
      'SELECT id, default_locale, locales, settings FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1 FOR UPDATE',
      [tenantId],
    )
  let row = (await find()).rows[0]
  if (!row) {
    await tx.query(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) ON CONFLICT (tenant_id) DO NOTHING`, [tenantId])
    row = (await find()).rows[0]
  }
  if (!row) throw new AppError('external_unavailable', 'site could not be created')
  const locales = row.locales.filter(isSiteLocale)
  return { id: row.id, default_locale: row.default_locale as SiteLocale, locales, settings: row.settings }
}

function initialSettings(
  themeId: string,
  site: { default_locale: SiteLocale; locales: readonly SiteLocale[] },
  company: Company,
  pageIds: ReadonlyMap<PageType, string>,
): SiteSettings {
  const each = (text: (l: SiteLocale) => string) => Object.fromEntries(site.locales.map((l) => [l, text(l)]))
  const page = (type: PageType) => String(pageIds.get(type))
  return siteSettingsSchema.parse({
    schemaVersion: 1,
    theme: { id: themeId },
    defaultLocale: site.default_locale,
    locales: site.locales,
    header: {
      logo: null,
      nav: [
        { label: each((l) => word(l, 'Home', '首页', '首頁')), link: { kind: 'page', pageId: page('HOME') } },
        { label: each((l) => word(l, 'Company', '公司介绍', '公司介紹')), link: { kind: 'page', pageId: page('ABOUT') } },
        { label: each((l) => word(l, 'Contact', '联系我们', '聯絡我們')), link: { kind: 'page', pageId: page('CONTACT') } },
      ],
      languageSwitcher: site.locales.length > 1,
      inquiryButton: { enabled: true, label: each((l) => word(l, 'Inquire now', '立即询盘', '立即詢價')) },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: page('PRIVACY'), termsPageId: page('TERMS') },
      copyright: each((l) => nameFor(company, l)),
      social: [],
      aiNotice: false,
    },
    contact: {},
    seo: { titleTemplate: each((l) => `%s · ${nameFor(company, l)}`), defaultDescription: each((l) => nameFor(company, l)) },
    analytics: {},
  })
}

/** A new site starts with the form the designer offers, saved, so publishing does not wait for a visit there. */
async function saveStartingInquiryForm(db: Db, session: AdminSession): Promise<void> {
  const site = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; settings: unknown }>(
      'SELECT id, settings FROM site WHERE tenant_id = app_tenant_id() ORDER BY created_at, id LIMIT 1',
    )
    return res.rows[0]
  })
  if (!site || extractPersistedInquiryFormFromSiteSettings(site.settings)) return
  await saveInquiryDesigner(db, session, site.id, {
    // without the file field: absent means off, and nothing the merchant ticked on a form block is hidden
    fields: createDefaultInquiryDesignerFields()
      .filter((f) => f.key !== 'attachment')
      .map((f) => ({ key: f.key, visibility: f.visibility, labels: { ...f.labels } })),
  })
}

/** The confirmed company facts a generated page may list */
async function companyFacts(tx: Tx, tenantId: string): Promise<CompanyFact[]> {
  return (
    await tx.query<CompanyFact & { names?: Record<string, string> | null; buyer_visible?: boolean | null }>(
      `SELECT id, attribute_key, (SELECT d.names FROM custom_attribute_def d WHERE d.tenant_id = fact.tenant_id AND d.key = fact.attribute_key) AS names,
              (SELECT d.buyer_visible FROM custom_attribute_def d WHERE d.tenant_id = fact.tenant_id AND d.key = fact.attribute_key) AS buyer_visible
         FROM fact
        WHERE tenant_id = $1 AND subject_type = 'COMPANY' AND subject_id IS NULL AND status = 'CONFIRMED'
          AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
        ORDER BY attribute_key LIMIT 20`,
      [tenantId],
    )
  ).rows.filter((f) => !isInternalFact(f.attribute_key, f.names, f.buyer_visible))
}

/** The company page as setup writes it, for a site that no longer has one; menu entries of the deleted one follow. */
export async function createCompanyPageInTx(tx: Tx, session: AdminSession): Promise<{ pageId: string } | 'no_site' | 'address_taken'> {
  const site = (
    await tx.query<{ id: string; default_locale: SiteLocale; locales: SiteLocale[] }>(
      'SELECT id, default_locale, locales FROM site WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1 FOR UPDATE',
      [session.tenantId],
    )
  ).rows[0]
  const company = (
    await tx.query<Company>(`SELECT ${COMPANY_NAME_COLUMNS} FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = $1`, [
      session.tenantId,
    ])
  ).rows[0]
  if (!site || !company) return 'no_site'
  const route = PAGES.find((p) => p.type === 'ABOUT')?.route ?? '/company'
  const taken = await tx.query('SELECT 1 FROM page WHERE tenant_id = $1 AND site_id = $2 AND route = $3', [session.tenantId, site.id, route])
  if (taken.rows.length) return 'address_taken'
  const facts = await companyFacts(tx, session.tenantId)
  const [first = site.default_locale, ...rest] = [site.default_locale, ...site.locales.filter((l) => l !== site.default_locale)]
  const page = (locale: SiteLocale) => skeletonPage('ABOUT', locale, company, facts)
  const { pageId } = await createSitePageInTx(tx, session, { route, pageType: 'ABOUT', locale: first, title: '', templatePage: page(first) })
  for (const locale of rest) await replaceSitePageDraftInTx(tx, session, { pageId, locale, page: page(locale) })
  // redirects are answered before pages: one left from this address (a rename, or added by hand) would hide the new page
  const addresses = [route, ...site.locales.map((locale) => `/${locale}${route}`)]
  const freed = await tx.query<{ from_path: string; to_path: string }>(
    'DELETE FROM redirect WHERE tenant_id = $1 AND site_id = $2 AND from_path = ANY($3::text[]) RETURNING from_path, to_path',
    [session.tenantId, site.id, addresses.flatMap((address) => [address, `${address}/`])],
  )
  for (const rule of freed.rows) {
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'redirect.removed_for_page', 'page', $3, $4::jsonb)`,
      [session.tenantId, session.userId, pageId, JSON.stringify({ from: rule.from_path, to: rule.to_path })],
    )
  }
  const gone = await tx.query<{ id: string }>(
    `SELECT target_id::text AS id FROM audit_log WHERE tenant_id = $1 AND action = 'page.deleted' AND metadata ->> 'pageType' = 'ABOUT'`,
    [session.tenantId],
  )
  for (const { id } of gone.rows) {
    await tx.query('UPDATE site SET settings = replace(settings::text, $3, $4)::jsonb WHERE tenant_id = $1 AND id = $2 AND settings::text LIKE $5', [
      session.tenantId,
      site.id,
      id,
      pageId,
      `%${id}%`,
    ])
  }
  return { pageId }
}

/** The style and preview steps are done once the whole draft is there */
async function markDraftStepsInTx(tx: Tx, tenantId: string, userId: string): Promise<void> {
  const done = await tx.query<{ id: string; added: string[] }>(
    `WITH before AS (SELECT id, completed_steps FROM onboarding_session WHERE tenant_id = $1 AND status = 'IN_PROGRESS' FOR UPDATE)
     UPDATE onboarding_session s
        SET completed_steps = before.completed_steps || ARRAY(SELECT x FROM unnest(ARRAY['STYLE','PREVIEW']) x WHERE x <> ALL (before.completed_steps)),
            current_step = CASE WHEN s.current_step IN ('STYLE', 'PREVIEW') THEN 'NOTIFICATIONS' ELSE s.current_step END,
            last_activity_at = statement_timestamp()
       FROM before
      WHERE s.id = before.id
      RETURNING s.id, ARRAY(SELECT x FROM unnest(ARRAY['STYLE','PREVIEW']) x WHERE x <> ALL (before.completed_steps)) AS added`,
    [tenantId],
  )
  for (const step of done.rows[0]?.added ?? []) {
    await tx.query(`INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step) VALUES ($1, $2, $3, 'STEP_COMPLETED', $4)`, [
      tenantId,
      done.rows[0]?.id,
      userId,
      step,
    ])
  }
}

/**
 * The demo's theme and pages over the draft, through the gallery's own save, so there is one way a design is put on a
 * site. It runs after the draft: if it fails the request fails, the steps stay open and the same request finishes it.
 */
async function applyDemo(db: Db, session: AdminSession, demo: BuiltinDemo): Promise<{ routes: readonly string[]; colorsRemoved: boolean }> {
  const ownColors = () =>
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ own: boolean }>(
        `SELECT settings #> '{theme,overrides,color}' IS NOT NULL AS own FROM site WHERE tenant_id = app_tenant_id() ORDER BY created_at LIMIT 1`,
      )
      return res.rows[0]?.own === true
    })
  const had = await ownColors()
  const site = await loadTemplateSnapshot(db, session)
  await saveSiteTemplate(db, session, site.siteId, {
    themeId: demo.themeId,
    mode: 'switch_template',
    inquiryAccentPreset: 'indigo',
    applyScope: 'draft_only',
    rearrangeBlocks: true,
    publish: false,
    baseUpdatedAt: site.updatedAt,
  })
  // the save drops colours that the design cannot be read in; the merchant is told
  const colorsRemoved = had && !(await ownColors())
  const routes = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await markDraftStepsInTx(tx, session.tenantId, session.userId)
    const pages = await tx.query<{ route: string }>('SELECT route FROM page WHERE tenant_id = $1 AND site_id = $2 ORDER BY route', [
      session.tenantId,
      site.siteId,
    ])
    return pages.rows.map((p) => p.route)
  })
  return { routes, colorsRemoved }
}

export async function generateOnboardingDraft(db: Db, session: AdminSession, input: z.infer<typeof generateDraftSchema>): Promise<GeneratedDraft> {
  if (!getBuiltinThemeById(input.builtinThemeId)) throw new AppError('validation_failed', 'unknown style')
  const demo = input.demoId ? getBuiltinDemo(input.demoId) : undefined
  const { tenantId, userId } = session
  const draft = await db.asTenant<GeneratedDraft>({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const access = await tx.query<Company & { role: string }>(
      `SELECT m.role, ${COMPANY_NAME_COLUMNS} FROM tenant t JOIN membership m ON m.tenant_id = t.id
         LEFT JOIN company_profile p ON p.tenant_id = t.id
        WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND m.user_id = $2 AND m.status = 'ACTIVE'`,
      [tenantId, userId],
    )
    const company = access.rows[0]
    if (!company || !isRole(company.role)) throw new AppError('forbidden', 'active membership required')
    assertCan({ role: company.role }, 'page.edit', 'write')

    const site = await ensureSite(tx, tenantId)
    const facts = await companyFacts(tx, tenantId)
    const existing = await tx.query<{ id: string; page_type: PageType; route: string; draft_version: number; en: unknown }>(
      `SELECT id, page_type, route, draft_version, draft_data -> 'locales' -> 'en' AS en FROM page WHERE tenant_id = $1 AND site_id = $2`,
      [tenantId, site.id],
    )
    const pageIds = new Map<PageType, string>(existing.rows.map((r) => [r.page_type, r.id]))
    const takenRoutes = new Set(existing.rows.map((r) => r.route))
    const seed = existing.rows.find((r) => r.page_type === 'HOME' && isUntouchedSeed(r.draft_version, r.en, company.legal_name))
    if (seed) {
      for (const locale of site.locales) {
        await replaceSitePageDraftInTx(tx, session, { pageId: seed.id, locale, page: skeletonPage('HOME', locale, company, facts) })
      }
    }
    for (const { type, route } of PAGES) {
      if (pageIds.has(type) || takenRoutes.has(route)) continue
      const docs = site.locales.map((locale) => ({ locale, page: skeletonPage(type, locale, company, facts) }))
      const first = docs[0]
      if (!first) throw new AppError('validation_failed', 'the site has no language')
      for (const d of docs) {
        const checked = fromPuckData(d.page, coreRegistry)
        if (!checked.ok) throw new AppError('validation_failed', checked.issues.join('; '))
      }
      const created = await createSitePageInTx(tx, session, { route, pageType: type, locale: first.locale, title: '', templatePage: first.page })
      for (const d of docs.slice(1)) await replaceSitePageDraftInTx(tx, session, { pageId: created.pageId, locale: d.locale, page: d.page })
      pageIds.set(type, created.pageId)
    }

    // every page type above exists now unless the merchant already uses its address for a page of their own
    const complete = PAGES.every((p) => pageIds.has(p.type))
    if (site.settings === null && !complete) throw new AppError('conflict', 'a page address needed by the skeleton is already in use')
    // a demo brings its own theme with its pages, so a saved one is left for that save
    if (site.settings === null || !demo) {
      await tx.query(
        site.settings === null
          ? 'UPDATE site SET settings = $3::jsonb WHERE id = $1 AND tenant_id = $2'
          : `UPDATE site SET settings = jsonb_set(settings, '{theme,id}', $3::jsonb) WHERE id = $1 AND tenant_id = $2`,
        [site.id, tenantId, JSON.stringify(site.settings === null ? initialSettings(input.builtinThemeId, site, company, pageIds) : input.builtinThemeId)],
      )
    }

    if (!demo) {
      // a draft in a plain style is a new choice: a demo design saved earlier is let go
      await tx.query(`UPDATE onboarding_session SET step_data = jsonb_set(step_data, '{WIZARD}', $2::jsonb) WHERE tenant_id = $1`, [
        tenantId,
        JSON.stringify({ theme: input.theme }),
      ])
      await markDraftStepsInTx(tx, tenantId, userId)
    }

    const home = pageIds.get('HOME')
    const routeOf = new Map(existing.rows.map((r) => [r.page_type, r.route]))
    return {
      mode: 'template_fallback',
      aiRewritten: false,
      draftId: String(home),
      pages: (
        [
          ['home', 'HOME'],
          ['company', 'ABOUT'],
          ['contact', 'CONTACT'],
        ] as const
      )
        .filter(([, type]) => pageIds.has(type))
        .map(([key]) => key),
      routes: PAGES.filter((p) => pageIds.has(p.type)).map((p) => routeOf.get(p.type) ?? p.route),
    }
  })
  await saveStartingInquiryForm(db, session)
  return demo ? { ...draft, ...(await applyDemo(db, session, demo)) } : draft
}

/** Theme id saved for this workspace's site, so a reload shows the style that was generated. */
export async function readSavedThemeId(db: Db, session: AdminSession): Promise<{ themeId: string; industry: string | null } | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ themeId: string | null; industry: string | null }>(
      `SELECT s.settings -> 'theme' ->> 'id' AS "themeId", t.industry_pack AS industry
         FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`,
      [session.tenantId],
    )
    const row = res.rows[0]
    return row?.themeId ? { themeId: row.themeId, industry: row.industry } : null
  })
}

export async function readShopIndustry(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ industry: string | null }>('SELECT industry_pack AS industry FROM tenant WHERE id = $1', [session.tenantId])
    return res.rows[0]?.industry ?? null
  })
}

/** The workspace's own name and product names, so the style preview is filled with them instead of sample text. */
export async function readStylePreviewContent(db: Db, session: AdminSession, locale: 'zh-CN' | 'en') {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const company = (await tx.query<Company>('SELECT legal_name, display_name_zh FROM tenant WHERE id = $1', [session.tenantId])).rows[0]
    if (!company) return null
    const products = await tx.query<{ name: string; model: string | null }>(
      `SELECT name_zh AS name, model_no AS model FROM product
        WHERE tenant_id = $1 AND status <> 'DISCONTINUED' ORDER BY sort_order, created_at, id LIMIT 3`,
      [session.tenantId],
    )
    return { companyName: nameFor(company, locale), products: products.rows }
  })
}
