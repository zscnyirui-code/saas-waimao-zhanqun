// The name a company goes by in one language, the update of generated drafts when the merchant changes it, and the
// check for pages that would show a Chinese name to readers of another language. The registered name is not changed.
import type { SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { fromPuckData } from '@/editor/puck-data'
import { replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import type { AdminSession } from '@/server/session'

type Names = Readonly<Record<string, string | undefined>>

export interface CompanyNameSource {
  readonly legal_name: string
  readonly display_name_zh: string | null
  readonly short_names?: Names | null
  readonly legal_names?: Names | null
  /** /content/brand: a private company name keeps the saved names off the website */
  readonly field_visibility?: Readonly<Record<string, string>> | null
}

export const COMPANY_NAME_COLUMNS = 't.legal_name, t.display_name_zh, p.short_names, p.legal_names, p.field_visibility'

const clean = (value: string | null | undefined) =>
  (value ?? '')
    .replace(/[<>\r\n\t]/g, ' ')
    .trim()
    .slice(0, 60)

const chineseOnly = (name: string) => /\p{Script=Han}/u.test(name) && !/[A-Za-z]/.test(name)

/** The same order as the published header: the saved display name first; other languages never prefer a Chinese one. */
export function companyNameFor(source: CompanyNameSource, locale: SiteLocale): string {
  const shown = source.field_visibility?.companyName !== 'private'
  const short = shown ? (source.short_names ?? {}) : {}
  const legal = shown ? (source.legal_names ?? {}) : {}
  // the workspace name stands for the Chinese name only when it is Chinese (as buyer-seller-name has it)
  const display = /\p{Script=Han}/u.test(source.display_name_zh ?? '') ? source.display_name_zh : null
  if (locale.startsWith('zh')) return clean(short['zh-CN'] || short.en || display || legal['zh-CN'] || source.legal_name)
  const latin = [short.en, short['zh-CN'], short.vi, legal.en, legal['zh-CN'], legal.vi].map(clean).find((n) => n && !chineseOnly(n))
  return latin || clean(source.legal_name)
}

/** The registered name in Chinese and in Latin letters, for the two rows of /settings; empty when there is none. */
export function legalNameRows(source: CompanyNameSource): { readonly nameZh: string; readonly nameEn: string } {
  const legal = source.legal_names ?? {}
  const all = [legal.en, legal['zh-CN'], source.legal_name].map((n) => n?.trim() ?? '').filter(Boolean)
  return {
    nameZh: [legal['zh-CN'], source.display_name_zh, legal.en, source.legal_name].find((n) => n && chineseOnly(n)) ?? source.display_name_zh ?? '',
    nameEn: all.find((n) => !chineseOnly(n)) ?? '',
  }
}

/** Every form of the name a generated draft may hold. */
const namesOf = (source: CompanyNameSource) =>
  new Set(
    [source.legal_name, source.display_name_zh, ...Object.values(source.short_names ?? {}), ...Object.values(source.legal_names ?? {})]
      .map(clean)
      .filter(Boolean),
  )

export async function loadCompanyNames(tx: Tx): Promise<CompanyNameSource | undefined> {
  const res = await tx.query<CompanyNameSource>(
    `SELECT ${COMPANY_NAME_COLUMNS} FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = app_tenant_id()`,
  )
  return res.rows[0]
}

type Localized = Record<string, string>
type Settings = { footer?: { copyright?: Localized }; seo?: { titleTemplate?: Localized; defaultDescription?: Localized } }

// `lock` is for the writer; the check runs read-only
async function loadDrafts(tx: Tx, lock: '' | ' FOR UPDATE') {
  const site = (
    await tx.query<{ id: string; locales: string[]; settings: Settings | null }>(
      `SELECT id, locales, settings FROM site WHERE tenant_id = app_tenant_id() ORDER BY created_at, id LIMIT 1${lock}`,
    )
  ).rows[0]
  const pages = site
    ? (
        await tx.query<{ id: string; draft_data: { locales: Record<string, PageData> } }>(
          `SELECT id, draft_data FROM page WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid${lock}`,
          [site.id],
        )
      ).rows
    : []
  return { site, pages }
}

const headlineOf = (block: PageData['content'][number]) => (block.type === 'Hero' ? (block.props as { headline?: unknown }).headline : undefined)

/**
 * Brings headings, title templates and descriptions that are exactly an earlier form of the company name up to date in
 * the draft. Anything else is the merchant's own text and stays; published pages change on the next publish.
 * Returns how many headings and title templates changed.
 */
export async function refreshCompanyNameInDrafts(tx: Tx, session: AdminSession, before: CompanyNameSource, after: CompanyNameSource): Promise<number> {
  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'page.edit', 'write') AS allowed`)
  if (!can.rows[0]?.allowed) return 0
  const old = namesOf(before)
  const { site, pages } = await loadDrafts(tx, ' FOR UPDATE')
  if (!site) return 0

  const settings = structuredClone(site.settings)
  let changed = false
  let count = 0
  const swap = (map: Localized | undefined, wrap: (name: string) => string, counted = false) => {
    for (const [locale, text] of Object.entries(map ?? {})) {
      const next = wrap(companyNameFor(after, locale as SiteLocale))
      if (!map || text === next || ![...old].some((name) => text === wrap(name))) continue
      map[locale] = next
      changed = true
      if (counted) count += 1
    }
  }
  swap(settings?.footer?.copyright, (name) => name)
  swap(settings?.seo?.titleTemplate, (name) => `%s · ${name}`, true)
  swap(settings?.seo?.defaultDescription, (name) => name)
  if (changed) await tx.query('UPDATE site SET settings = $1::jsonb WHERE tenant_id = app_tenant_id() AND id = $2::uuid', [JSON.stringify(settings), site.id])

  for (const page of pages) {
    for (const [locale, doc] of Object.entries(page.draft_data.locales ?? {})) {
      const next = companyNameFor(after, locale as SiteLocale)
      let edited = 0
      const content = doc.content.map((block) => {
        const headline = headlineOf(block)
        if (typeof headline !== 'string' || headline === next || !old.has(headline)) return block
        edited += 1
        return { ...block, props: { ...block.props, headline: next } }
      })
      const nextDoc = { ...doc, content } as PageData
      if (edited && fromPuckData(nextDoc, coreRegistry).ok) {
        await replaceSitePageDraftInTx(tx, session, { pageId: page.id, locale: locale as SiteLocale, page: nextDoc })
        count += edited
      }
    }
  }
  return count
}

/** True when a page in a language other than Chinese would show the company name in Chinese only. */
export async function showsChineseNameAbroad(tx: Tx): Promise<boolean> {
  const source = await loadCompanyNames(tx)
  if (!source) return false
  const chinese = [...namesOf(source)].filter(chineseOnly)
  const { site, pages } = await loadDrafts(tx, '')
  const locales = (site?.locales ?? ['en']).filter((l) => !l.startsWith('zh')) as SiteLocale[]
  return locales.some(
    (locale) =>
      (source.field_visibility?.companyName !== 'private' && chineseOnly(companyNameFor(source, locale))) ||
      chinese.some((name) => site?.settings?.seo?.titleTemplate?.[locale] === `%s · ${name}`) ||
      pages.some((page) => page.draft_data.locales?.[locale]?.content.some((block) => chinese.includes(String(headlineOf(block))))),
  )
}
