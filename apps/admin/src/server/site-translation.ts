// C5-07：给站点加第二语言、逐页录入译文。没有机器翻译：每一处文字由商户自己填，填全了才保存整页。
// 可选语言以渲染器里整套固定文案都有译文的语言为准（SITE_CHROME）。

import { AppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { SITE_CHROME, type TranslatedSiteLocale } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { normalizeStoredDocument, type PageData, type PageType, REQUIRED_PAGE_TYPES } from '@platform/sitespec'
import { fromPuckData } from '@/editor/puck-data'
import { isInternalFact } from '../lib/fact-evidence-rule.ts'
import { formLabelsWithoutTraditional, ownFormTexts } from './inquiry-form-compile.ts'
import { buildDefaultCompliancePage, storedFooterColumns } from './merchant-site-compile.ts'
import { insertVersion, type PageSession, TRACKED_TRANSLATION_LOCALES } from './pages.ts'
import { ownTextTranslation } from './site-own-texts.ts'

export const TRANSLATABLE_LOCALES = Object.keys(SITE_CHROME) as TranslatedSiteLocale[]
export const isTranslatableLocale = (v: unknown): v is TranslatedSiteLocale => typeof v === 'string' && (TRANSLATABLE_LOCALES as string[]).includes(v)

// 程序自带中英文的必需页面，这两种语言不用商户录入
const hasBuiltinRequiredPages = (locale: string): boolean => locale === 'en' || locale === 'zh-CN'

/** 不是给人看的字符串属性 */
const NOT_COPY = new Set(['id', 'href', 'videoId', 'icon', 'ratio'])

export type TranslatableString = { key: string; source: string; maxLength?: number }
export type TranslationPage = {
  /** 已入库页面的 id；还没建过的必需页面是页面类型 */
  key: string
  type: PageType
  route: string
  /** The page's own title, to tell custom pages apart */
  title: string
  strings: (TranslatableString & { target: string })[]
  /** 这门语言已经有整页内容（可能比原文旧） */
  hasTarget: boolean
  /** C5-05：存过译文之后原文又改了 */
  stale: boolean
}
export type SiteTranslation = {
  siteId: string
  defaultLocale: SiteLocale
  secondLocale: SiteLocale | null
  canEdit: boolean
  pages: TranslationPage[]
  /** zh-TW sites: inquiry form labels still only in Simplified; they are translated in the form designer. */
  formLabels: string[]
  /** Other texts the merchant wrote (menu, specification names, form wording), filed under `key`. */
  ownTexts: { key: string; source: string; target: string }[]
}

type Zod = {
  _zod: {
    def: {
      type: string
      format?: string
      innerType?: Zod
      in?: Zod
      element?: Zod
      options?: Zod[]
      shape?: Record<string, Zod>
      getter?: () => Zod
    }
  }
  maxLength?: number | null
  safeParse(v: unknown): { success: boolean }
}
type Visit = (key: string, value: string, set: (next: string) => void, maxLength: number | undefined) => void

function walk(schema: Zod, value: unknown, key: string, set: (next: string) => void, visit: Visit): void {
  const def = schema._zod.def
  const inner = def.innerType ?? def.in ?? def.getter?.()
  if (inner) {
    walk(inner, value, key, set, visit)
    return
  }
  if (def.type === 'string') {
    if (typeof value === 'string' && value.trim() !== '' && !def.format) visit(key, value, set, schema.maxLength ?? undefined)
  } else if (def.type === 'union') {
    const option = def.options?.find((o) => o.safeParse(value).success)
    if (option) walk(option, value, key, set, visit)
  } else if (def.type === 'array' && def.element && Array.isArray(value)) {
    const element = def.element
    value.forEach((item, i) => {
      walk(
        element,
        item,
        `${key}.${i}`,
        (next) => {
          value[i] = next
        },
        visit,
      )
    })
  } else if (def.type === 'object' && def.shape && value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const [k, child] of Object.entries(def.shape)) {
      if (!NOT_COPY.has(k))
        walk(
          child,
          record[k],
          `${key}.${k}`,
          (next) => {
            record[k] = next
          },
          visit,
        )
    }
  }
}

/** 逐个访问页面里给买家看的文字；键是“区块 id.属性路径”，两种语言靠它对上 */
export function visitPageText(page: PageData, visit: Visit): void {
  const root = page.root.props as Record<string, unknown>
  for (const [k, max] of [
    ['title', 200],
    ['description', 300],
  ] as const) {
    const value = root[k]
    if (typeof value === 'string' && value.trim() !== '')
      visit(
        `root.${k}`,
        value,
        (next) => {
          root[k] = next
        },
        max,
      )
  }
  const blocks = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const block of list as { type: string; props: Record<string, unknown> }[]) {
      const def = FULL_BLOCK_REGISTRY.get(block.type)
      if (!def) continue
      const slots = new Set<string>(def.slots ?? [])
      const shape = (def.props as unknown as Zod)._zod.def.shape ?? {}
      for (const [k, child] of Object.entries(shape)) {
        if (slots.has(k)) blocks(block.props[k])
        else if (!NOT_COPY.has(k))
          walk(
            child,
            block.props[k],
            `${String(block.props.id)}.${k}`,
            (next) => {
              block.props[k] = next
            },
            visit,
          )
      }
    }
  }
  blocks(page.content)
}

type PageDoc = { schemaVersion?: number; locales?: Record<string, PageData> }
type PageRow = { id: string; route: string; page_type: PageType; draft_version: number; draft_data: PageDoc }

const REQUIRED_ROUTES: Partial<Record<PageType, string>> = { CONTACT: '/contact', PRIVACY: '/privacy', TERMS: '/terms', NOT_FOUND: '/not-found' }

async function readSiteRows(tx: Tx, tenantId: string) {
  const site = await tx.query<{ id: string; default_locale: SiteLocale; locales: string[] }>(
    'SELECT id, default_locale, locales FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1',
    [tenantId],
  )
  const siteRow = site.rows[0]
  if (!siteRow) return null
  const pages = await tx.query<PageRow>(
    `SELECT id, route, page_type, draft_version, draft_data FROM page WHERE tenant_id = $1 AND site_id = $2
      ORDER BY (page_type <> 'HOME'), created_at, id`,
    [tenantId, siteRow.id],
  )
  return { site: siteRow, pages: pages.rows.map((row) => ({ ...row, draft_data: normalizeStoredDocument(row.draft_data) })) }
}

/** 页面表里的页面，加上还没建过、由程序兜底的必需页面 */
function sourcePages(
  pages: readonly PageRow[],
  defaultLocale: SiteLocale,
): { key: string; type: PageType; route: string; row: PageRow | null; source: PageData }[] {
  const out = pages.flatMap((row) => {
    const source = row.draft_data?.locales?.[defaultLocale]
    return source ? [{ key: row.id, type: row.page_type, route: row.route, row: row as PageRow | null, source }] : []
  })
  for (const type of REQUIRED_PAGE_TYPES) {
    if (type === 'HOME' || pages.some((p) => p.page_type === type)) continue
    out.push({ key: type, type, route: REQUIRED_ROUTES[type] ?? `/${type.toLowerCase()}`, row: null, source: buildDefaultCompliancePage(type, defaultLocale) })
  }
  return out
}

const member = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId })

async function canEditPages(tx: Tx, tenantId: string): Promise<boolean> {
  const r = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [tenantId])
  return r.rows[0]?.allowed === true
}

/** Menu and footer wording saved under the old default is read as English too. */
function withEnglish(value: unknown, old: string): unknown {
  if (Array.isArray(value)) return value.map((item) => withEnglish(item, old))
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value).map(([key, item]) => [key, withEnglish(item, old)] as const)
  const out = Object.fromEntries(entries)
  return typeof out[old] === 'string' && out.en === undefined ? { ...out, en: out[old] } : out
}

/**
 * A site whose default language cannot be produced would go out marked as that language and written in English. It
 * becomes an English site, keeping the language in its list; returns the language replaced.
 */
export async function makeDefaultLocaleProducible(db: Db, session: PageSession): Promise<SiteLocale | null> {
  return db.asTenant({ actor: 'MEMBER', ...member(session) }, async (tx) => {
    const found = await readSiteRows(tx, session.tenantId)
    if (!found || isTranslatableLocale(found.site.default_locale)) return null
    const { id, default_locale: old, locales } = found.site
    // the program wrote these pages in English under the old mark
    for (const row of found.pages) {
      const text = row.draft_data?.locales?.[old]
      if (!text || row.draft_data.locales?.en) continue
      const doc = { schemaVersion: row.draft_data.schemaVersion ?? 1, locales: { ...row.draft_data.locales, en: text } }
      const next = row.draft_version + 1
      await tx.query('UPDATE page SET draft_data = $1::jsonb, draft_version = $2, updated_at = now() WHERE id = $3 AND tenant_id = $4', [
        JSON.stringify(doc),
        next,
        row.id,
        session.tenantId,
      ])
      await insertVersion(tx, session, row.id, next, doc)
    }
    const next = ['en', ...locales.filter((l) => l !== 'en')]
    const stored = (await tx.query<{ settings: unknown }>('SELECT settings FROM site WHERE tenant_id = $1 AND id = $2', [session.tenantId, id])).rows[0]
      ?.settings
    const settings = stored ? { ...(withEnglish(stored, old) as Record<string, unknown>), defaultLocale: 'en', locales: next } : null
    await tx.query(`UPDATE site SET default_locale = 'en', locales = $3::text[], settings = $4::jsonb WHERE tenant_id = $1 AND id = $2`, [
      session.tenantId,
      id,
      next,
      settings && JSON.stringify(settings),
    ])
    return old
  })
}

export async function loadSiteTranslation(db: Db, session: PageSession): Promise<SiteTranslation | null> {
  return db.asTenant({ actor: 'MEMBER', ...member(session), readOnly: true }, async (tx) => {
    const found = await readSiteRows(tx, session.tenantId)
    if (!found) return null
    const { site, pages } = found
    const second = site.locales.find((l): l is SiteLocale => l !== site.default_locale && isSiteLocale(l)) ?? null
    const hasHome = pages.some((p) => p.page_type === 'HOME' && p.draft_data?.locales?.[site.default_locale])
    const staleRows = second
      ? await tx.query<{ page_id: string }>(`SELECT page_id FROM translation_status WHERE tenant_id = $1 AND locale = $2 AND status = 'STALE'`, [
          session.tenantId,
          second,
        ])
      : null
    const stale = new Set(staleRows?.rows.map((r) => r.page_id))
    const settings = second
      ? (await tx.query<{ settings: unknown }>('SELECT settings FROM site WHERE tenant_id = $1 AND id = $2', [session.tenantId, site.id])).rows[0]?.settings
      : null
    return {
      siteId: site.id,
      defaultLocale: site.default_locale,
      secondLocale: second,
      canEdit: await canEditPages(tx, session.tenantId),
      formLabels: second === 'zh-TW' ? formLabelsWithoutTraditional(settings) : [],
      ownTexts: second ? await ownTexts(tx, session.tenantId, settings, site.default_locale, second) : [],
      pages:
        second && hasHome
          ? sourcePages(pages, site.default_locale).map(({ key, type, route, row, source }) => {
              const target = row?.draft_data?.locales?.[second] ?? (!row && hasBuiltinRequiredPages(second) ? buildDefaultCompliancePage(type, second) : null)
              const done = new Map<string, string>()
              if (target) visitPageText(structuredClone(target), (k, v) => done.set(k, v))
              const strings: TranslationPage['strings'] = []
              visitPageText(structuredClone(source), (k, v, _set, maxLength) =>
                strings.push({ key: k, source: v, target: done.get(k) ?? '', ...(maxLength ? { maxLength } : {}) }),
              )
              return { key, type, route, title: String(source.root?.props?.title ?? ''), strings, hasTarget: target !== null, stale: stale.has(key) }
            })
          : [],
    }
  })
}

async function ownTexts(tx: Tx, tenantId: string, settings: unknown, defaultLocale: SiteLocale, second: SiteLocale): Promise<SiteTranslation['ownTexts']> {
  const found = new Map<string, string>()
  const nav = (settings as { header?: { nav?: { label?: Partial<Record<string, string>> }[] } } | null)?.header?.nav
  for (const { label } of nav ?? []) {
    const key = label?.en ?? label?.['zh-CN']
    // the built-in menu has its own wording in every language
    if (key && !label?.[second] && !BUILTIN_MENU.has(key)) found.set(key, label?.[defaultLocale] ?? key)
  }
  for (const column of storedFooterColumns(settings)) {
    for (const text of [column.title, ...column.links.map((item) => item.label)]) {
      const key = text.en ?? text['zh-CN']
      if (key && !text[second]) found.set(key, text[defaultLocale] ?? key)
    }
  }
  const specs = await tx.query<{ key: string; names: Partial<Record<string, string>>; buyer_visible: boolean | null }>(
    'SELECT key, names, buyer_visible FROM custom_attribute_def WHERE tenant_id = $1 ORDER BY key',
    [tenantId],
  )
  // a field buyers never see needs no wording for them
  for (const { names } of specs.rows.filter((row) => !isInternalFact(row.key, row.names, row.buyer_visible))) {
    const key = names.en?.trim() || names['zh-CN']?.trim()
    if (key && !names[second]?.trim()) found.set(key, names[defaultLocale]?.trim() || key)
  }
  // Chinese and English form labels are written in the form designer
  if (second === 'ar') for (const t of ownFormTexts(settings, defaultLocale)) found.set(t.key, t.source)
  return [...found].map(([key, source]) => ({ key, source, target: ownTextTranslation(settings, second, key) ?? '' }))
}

const BUILTIN_MENU = new Set(['Home', 'Products', 'Company', 'Contact', '首页', '产品目录', '产品', '公司介绍', '联系我们'])

/** Saves the translations of those texts; an emptied field goes back to the built-in or original wording. */
export async function saveOwnTexts(db: Db, session: PageSession, values: Readonly<Record<string, string>>): Promise<void> {
  const state = await loadSiteTranslation(db, session)
  const second = state?.secondLocale
  if (!state || !second) throw new AppError('precondition_failed', 'add a second language first')
  const known = new Set(state.ownTexts.map((t) => t.key))
  const map = Object.fromEntries(
    Object.entries(values)
      .map(([k, v]) => [k, v.trim().slice(0, 300)] as const)
      .filter(([k, v]) => known.has(k) && v !== ''),
  )
  await db.asTenant({ actor: 'MEMBER', ...member(session) }, async (tx) => {
    if (!(await canEditPages(tx, session.tenantId))) throw new AppError('forbidden', 'no permission to edit the site')
    await tx.query(
      `UPDATE site SET settings = jsonb_set(
           coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales))),
           '{textTranslations}', coalesce(settings->'textTranslations', '{}'::jsonb) || jsonb_build_object($3::text, $4::jsonb))
        WHERE tenant_id = $1 AND id = $2`,
      [session.tenantId, state.siteId, second, JSON.stringify(map)],
    )
  })
}

/** 加上、换掉或去掉第二语言（表单里显示的那一个），其余语言原样保留。已录的译文草稿保留。 */
export async function setSecondLocale(db: Db, session: PageSession, locale: string | null): Promise<void> {
  if (locale !== null && !isTranslatableLocale(locale)) throw new AppError('validation_failed', 'unsupported site language')
  await db.asTenant({ actor: 'MEMBER', ...member(session) }, async (tx) => {
    if (!(await canEditPages(tx, session.tenantId))) throw new AppError('forbidden', 'no permission to edit the site')
    const found = await tx.query<{ id: string; default_locale: string; locales: string[] }>(
      'SELECT id, default_locale, locales FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1 FOR UPDATE',
      [session.tenantId],
    )
    const site = found.rows[0]
    if (!site) return
    const others = site.locales.filter((l) => l !== site.default_locale)
    const shown = others.findIndex((l) => isSiteLocale(l))
    const chosen = locale === null || locale === site.default_locale ? [] : [locale]
    // a language the site already has only moves to the shown place, nothing is dropped for it
    const already = locale !== null && others.includes(locale)
    others.splice(Math.max(shown, 0), shown < 0 || already ? 0 : 1, ...chosen)
    await tx.query(
      `UPDATE site SET locales = $3::text[],
              settings = CASE WHEN settings IS NULL THEN NULL ELSE jsonb_set(settings, '{locales}', to_jsonb($3::text[])) END
        WHERE tenant_id = $1 AND id = $2`,
      [session.tenantId, site.id, [...new Set([site.default_locale, ...others])]],
    )
  })
}

export type SaveTranslationResult = { ok: true } | { ok: false; missing: number; issues: string[] }

/** 保存一页译文：以默认语言那一页的结构为底，逐处换成商户填的文字。有一处没填就整页不存。 */
export async function savePageTranslation(
  db: Db,
  session: PageSession,
  input: { pageKey: string; values: Readonly<Record<string, string>> },
): Promise<SaveTranslationResult> {
  return db.asTenant({ actor: 'MEMBER', ...member(session) }, async (tx): Promise<SaveTranslationResult> => {
    if (!(await canEditPages(tx, session.tenantId))) throw new AppError('forbidden', 'no permission to edit the site')
    const found = await readSiteRows(tx, session.tenantId)
    const second = found?.site.locales.find((l) => l !== found.site.default_locale)
    if (!found || !second) throw new AppError('precondition_failed', 'add a second language first')
    const page = sourcePages(found.pages, found.site.default_locale).find((p) => p.key === input.pageKey)
    if (!page) throw new AppError('not_found', 'page not found')
    const target = structuredClone(page.source)
    let missing = 0
    visitPageText(target, (key, _source, set) => {
      const value = (input.values[key] ?? '').trim()
      if (value === '') missing++
      else set(value)
    })
    if (missing > 0) return { ok: false, missing, issues: [] }
    const parsed = fromPuckData(target, FULL_BLOCK_REGISTRY)
    if (!parsed.ok) return { ok: false, missing: 0, issues: parsed.issues }

    let row = page.row
    if (!row) {
      const created = await tx.query<{ id: string }>(
        `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, $3, $4, $5::jsonb, 0) RETURNING id`,
        [session.tenantId, found.site.id, page.route, page.type, JSON.stringify({ schemaVersion: 1, locales: { [found.site.default_locale]: page.source } })],
      )
      row = {
        id: (created.rows[0] as { id: string }).id,
        route: page.route,
        page_type: page.type,
        draft_version: 0,
        draft_data: { locales: { [found.site.default_locale]: page.source } },
      }
    }
    const doc = {
      schemaVersion: row.draft_data?.schemaVersion ?? 1,
      locales: { ...(row.draft_data?.locales ?? {}), [second]: parsed.page },
    }
    const next = row.draft_version + 1
    const updated = await tx.query(
      'UPDATE page SET draft_data = $1::jsonb, draft_version = $2, updated_at = now() WHERE id = $3 AND tenant_id = $4 AND draft_version = $5 RETURNING id',
      [JSON.stringify(doc), next, row.id, session.tenantId, row.draft_version],
    )
    if (updated.rows.length === 0) throw new AppError('conflict', 'the page changed while saving')
    await insertVersion(tx, session, row.id, next, doc)
    // C5-05 / C5-09：记下这份译文依据的版本。原文之后改了，编辑器保存会把它标为过期。
    if (TRACKED_TRANSLATION_LOCALES.some((l) => l === second)) {
      await tx.query(
        `INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id)
         SELECT $1::uuid, $2::uuid, $3, $4, 'UP_TO_DATE', id FROM page_version WHERE tenant_id = $1::uuid AND page_id = $2::uuid AND version = $5
         ON CONFLICT (page_id, locale) DO UPDATE
           SET source_locale = EXCLUDED.source_locale, status = 'UP_TO_DATE', source_version_id = EXCLUDED.source_version_id`,
        [session.tenantId, row.id, second, found.site.default_locale, next],
      )
    }
    return { ok: true }
  })
}

/** 这些语言里还缺整页译文的页面（路由）。发布时用：缺一页就不发，免得买家看到半中半英的网站。 */
export async function untranslatedPages(db: Db, session: PageSession, locales: readonly SiteLocale[]): Promise<{ locale: SiteLocale; route: string }[]> {
  if (locales.length === 0) return []
  return db.asTenant({ actor: 'MEMBER', ...member(session), readOnly: true }, async (tx) => {
    const found = await readSiteRows(tx, session.tenantId)
    if (!found) return []
    const pages = sourcePages(found.pages, found.site.default_locale)
    return locales.flatMap((locale) =>
      pages.filter((p) => (p.row ? !p.row.draft_data?.locales?.[locale] : !hasBuiltinRequiredPages(locale))).map((p) => ({ locale, route: p.route })),
    )
  })
}
