// Shared by the tests of the industry chosen at sign-up. No test in here.
import { randomUUID } from 'node:crypto'
import { BUILTIN_DEMOS } from '@platform/renderer/builtin-demos'
import type { PageData } from '@platform/sitespec'
import type { TestDb } from '../../../packages/db/src/testing'

/** Written out by hand: a trade that goes missing anywhere must be noticed */
export const TEN = [
  'auto_parts',
  'beauty_personal_care',
  'building_materials',
  'electronics',
  'furniture',
  'lighting',
  'machinery',
  'packaging',
  'small_appliance',
  'textiles',
] as const

/** What the name of a trade has to say, whatever its exact wording */
export const SAYS: Readonly<Record<string, readonly [en: RegExp, zh: RegExp]>> = {
  auto_parts: [/auto|vehicle/i, /汽车|汽配/],
  beauty_personal_care: [/beauty/i, /美妆|美容/],
  building_materials: [/building/i, /建材|建筑/],
  electronics: [/electronic/i, /电子/],
  furniture: [/furniture/i, /家具/],
  lighting: [/light/i, /灯|照明/],
  machinery: [/machin/i, /机械/],
  packaging: [/packag/i, /包装/],
  small_appliance: [/appliance/i, /小家电/],
  textiles: [/textile/i, /纺织/],
}

export const LEGAL = ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' }))
export const demosOf = (trade: string): string[] => BUILTIN_DEMOS.filter((d) => d.industry === trade).map((d) => d.id)

export type Shop = { tenantId: string; userId: string; siteId: string }
export type Section = PageData['content'][number]
export type StoredPage = { id: string; route: string; page_type: string; draft_version: number; doc: { locales: Record<string, PageData> } }

export function onPlatform(tdb: () => TestDb) {
  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb().admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  return {
    sql,
    legalDocs: () =>
      sql(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
        SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`),
    /** Puts in the packs a database without migration 1452 lacks, for tests that are about something else */
    async ensurePacks() {
      for (const code of TEN) {
        await sql('INSERT INTO industry_pack (code, names) VALUES ($1, $2::jsonb) ON CONFLICT (code) DO NOTHING', [
          code,
          JSON.stringify({ en: code, 'zh-CN': '行业' }),
        ])
        await sql(
          `INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
           SELECT id, '1.0', 'PUBLISHED', '{"en":"First","zh-CN":"初始"}', now() FROM industry_pack WHERE code = $1 ON CONFLICT (pack_id, version) DO NOTHING`,
          [code],
        )
      }
    },
    async addMember(tenantId: string, role: string): Promise<string> {
      const id = randomUUID()
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@shop.test`, role])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, id, role])
      return id
    },
    async openShop(slug: string, pack: string | null, opts: { settings?: object; locales?: string[]; ids?: [string, string, string]; name?: string } = {}) {
      const [tenantId, userId, siteId] = opts.ids ?? [randomUUID(), randomUUID(), randomUUID()]
      const locales = opts.locales ?? ['en']
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $3, $3, 'MY', $4, $5, $6)`,
        [tenantId, slug, opts.name ?? `${slug} Co`, pack, pack && '1.0', pack ? 'ACTIVE' : 'ONBOARDING'],
      )
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [userId, `owner@${slug}.test`, 'Owner'])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
      await sql('INSERT INTO site (id, tenant_id, default_locale, locales, settings) VALUES ($1, $2, $3, $4, $5::jsonb)', [
        siteId,
        tenantId,
        locales[0],
        locales,
        opts.settings ? JSON.stringify({ schemaVersion: 1, defaultLocale: locales[0], locales, ...opts.settings }) : null,
      ])
      return { tenantId, userId, siteId } satisfies Shop
    },
    pagesOf: (tenantId: string) =>
      sql<StoredPage>('SELECT id, route, page_type, draft_version, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [tenantId]),
    settingsOf: async (tenantId: string) =>
      (await sql<{ settings: Record<string, unknown> | null }>('SELECT settings FROM site WHERE tenant_id = $1', [tenantId]))[0]?.settings ?? null,
  }
}
export const contentOf = (pages: readonly StoredPage[], route: string, locale = 'en'): Section[] =>
  pages.find((p) => p.route === route)?.doc.locales[locale]?.content ?? []
