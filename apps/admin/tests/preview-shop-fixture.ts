// A shop whose pages have the parts that only a published site can answer: chat, catalog filter, both product searches,
// basket and downloads. For the tests of the editor's preview; real migrations on PGlite, real save and compile.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import type { createEntryDb } from '../../../packages/db/src/connect.ts'
import type { TestDb } from '../../../packages/db/src/testing'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'

export const PARTS_PAGE = '/parts'
export const SEARCH_PAGE = '/search'
export const FILES_PAGE = '/downloads'

const block = (type: string, props: Record<string, unknown>) => ({ type, props: { _v: 1, ...props } })

const PARTS = [
  block('Header', { id: 'parts-header', _variant: 'with-search', brandName: 'Parts Lighting', sticky: false, showLanguageSwitcher: false, showSearch: true }),
  block('ChatLauncher', { id: 'parts-chat', position: 'floating' }),
  block('Catalog', {
    id: 'parts-catalog',
    _variant: 'filter-sidebar',
    title: 'Lamps by finish',
    filterGroups: [{ name: 'Finish', key: 'finish', options: ['Brass', 'Matte black'] }],
    items: [
      { id: randomUUID(), name: 'Lamp one', specSummary: 'Brass' },
      { id: randomUUID(), name: 'Lamp two', specSummary: 'Matte black' },
    ],
    reviews: [],
    suggestions: [],
  }),
  block('InquiryForm', {
    id: 'parts-inquiry',
    title: 'Ask us',
    extraFields: [],
    submitLabel: 'Send inquiry',
    consentText: 'We use this to reply.',
    successMessage: 'Thank you.',
  }),
]
const SEARCH = [block('UtilityMessage', { id: 'search-box', kind: 'search-results', title: 'Find a product', actions: [] })]

export interface PreviewShop {
  readonly session: { tenantId: string; userId: string }
  /** the page with the parts, as the editor has it open */
  readonly opened: { pageId: string; version: number; page: PageData }
}

export async function openPreviewShop(tdb: TestDb, db: ReturnType<typeof createEntryDb>, slug: string): Promise<PreviewShop> {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Parts Lighting', 'Parts Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [session.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  await platform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const products = createExtendedPgRepositories(db)
  await products.upsertProductInDb({ ...session, sku: 'AL-100', modelNo: null, nameZh: 'Alpha lamp', slug: 'alpha-lamp', status: 'ACTIVE' })
  await products.upsertProductInDb({ ...session, sku: 'BT-200', modelNo: null, nameZh: 'Beta lamp', slug: 'beta-lamp', status: 'ACTIVE' })
  // a file the merchant made public, which the site offers on its downloads page
  const key = `tenants/${session.tenantId}/files/lamp-spec.pdf`
  const bytes = new TextEncoder().encode('%PDF-1.4 lamp')
  await getDefaultStorefrontPublishBundle()?.storage.putObject({ tenantId: session.tenantId, path: key, body: bytes, contentType: 'application/pdf' })
  await platform(
    `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, data_level,
                              data_level_confirmed_by, data_level_confirmed_at, scan_status, category, uploaded_by)
     VALUES ($1, 'PDF', 'lamp-spec.pdf', 'application/pdf', $2, repeat('a', 64), $3, 'PUBLIC', $4, now(), 'CLEAN', 'SPEC_SHEET', $4)`,
    [session.tenantId, bytes.byteLength, key, session.userId],
  )

  const add = async (route: string, content: unknown[], title: string) => {
    const page = { root: { props: { title } }, content } as unknown as PageData
    const pageId = randomUUID()
    const data = JSON.stringify({ schemaVersion: 1, locales: { en: page } })
    await platform(
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, draft_data, draft_version)
       SELECT $1, tenant_id, id, $3, 'CUSTOM', $4::jsonb, 1 FROM site WHERE tenant_id = $2`,
      [pageId, session.tenantId, route, data],
    )
    await platform("INSERT INTO page_version (tenant_id, page_id, version, data, author_type) VALUES ($1, $2, 1, $3::jsonb, 'SYSTEM')", [
      session.tenantId,
      pageId,
      data,
    ])
    return { pageId, version: 1, page }
  }
  await add(SEARCH_PAGE, SEARCH, 'Search')
  return { session, opened: await add(PARTS_PAGE, PARTS, 'Parts') }
}
