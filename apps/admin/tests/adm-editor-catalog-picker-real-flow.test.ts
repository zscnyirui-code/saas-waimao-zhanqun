// @vitest-environment happy-dom
// Mounts the real editor and Puck canvas on a real workspace (PGlite with row-level security): the merchant picks the
// products of a grid in the side panel, the draft keeps them, and the site built from it shows exactly those cards.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction } from '@/app/editor/actions'
import { editorCatalogChoicesAction } from '@/app/editor/catalog-choices-action'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let host: HTMLDivElement
let root: Root
const outdoor = randomUUID()
const street = randomUUID()
const ids = { street: randomUUID(), flood: randomUUID(), bay: randomUUID(), draft: randomUUID(), foreign: randomUUID() }

async function seed(slug: string) {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  const factId = randomUUID()
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, 'Picker Lighting', 'Picker Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, slug],
    )
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  })
  await db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, risk_level, status, origin, confirmed_by, confirmed_at)
       VALUES ($1, $2, 'COMPANY', 'founded_year', '{"n":2014}'::jsonb, 'LOW', 'CONFIRMED', 'OWNER_INPUT', $3, now())`,
      [factId, shop.tenantId, shop.userId],
    )
  })
  return shop
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  const other = await seed('picker-other')
  await db.asTenant({ ...other, actor: 'MEMBER' }, (tx) =>
    tx.query(`INSERT INTO product (id, tenant_id, name_zh, slug, status) VALUES ($1, $2, '别家产品', 'foreign', 'ACTIVE')`, [ids.foreign, other.tenantId]),
  )
  const shop = await seed('picker-shop')
  await db.asTenant({ ...shop, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, names) VALUES
         ($1, $3, NULL, '户外灯', 'outdoor', '{"en":"Outdoor"}'), ($2, $3, $1, '路灯', 'street', '{"en":"Street lights"}')`,
      [outdoor, street, shop.tenantId],
    )
    await tx.query(
      `INSERT INTO product (id, tenant_id, category_id, name_zh, slug, sku, status, created_at) VALUES
         ($1, $5, $6, '路灯', 'street-light', 'SL-1', 'ACTIVE', now() - interval '3 min'),
         ($2, $5, NULL, '泛光灯', 'flood-light', 'FL-2', 'ACTIVE', now() - interval '2 min'),
         ($3, $5, NULL, '工矿灯', 'high-bay', 'HB-3', 'ACTIVE', now() - interval '1 min'),
         ($4, $5, NULL, '草稿', 'draft', 'DR-4', 'DRAFT', now())`,
      [ids.street, ids.flood, ids.bay, ids.draft, shop.tenantId, street],
    )
    for (const [id, title] of [
      [ids.street, 'Street light'],
      [ids.flood, 'Flood light'],
      [ids.bay, 'High bay'],
    ])
      await tx.query(`INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type) VALUES ($1, $2, 'en', $3, 'SYSTEM')`, [
        shop.tenantId,
        id,
        title,
      ])
  })
  env.session = shop
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
}, 120_000)
afterAll(async () => tdb?.close())

beforeEach(() => {
  ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const settle = (ms = 200) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
const cards = (html: string, blockClass: string) => {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return [...doc.querySelectorAll(`.${blockClass} [data-product-id]`)].map((card) => card.querySelector('h3')?.textContent)
}

it('names the live products and the category tree of this workspace only', async () => {
  expect(await editorCatalogChoicesAction('en')).toEqual({
    products: [
      { id: ids.street, name: 'Street light', sku: 'SL-1' },
      { id: ids.flood, name: 'Flood light', sku: 'FL-2' },
      { id: ids.bay, name: 'High bay', sku: 'HB-3' },
    ],
    categories: [
      { id: outdoor, name: 'Outdoor', path: 'Outdoor' },
      { id: street, name: 'Street lights', path: 'Outdoor / Street lights' },
    ],
  })
})

it('keeps the products and columns picked in the side panel, and the site shows them', async () => {
  const loaded = await loadHomeDraft(db, env.session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no home draft')
  const page = loaded.page
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(EditorClient, {
          locale: 'en',
          uiLocale: 'en',
          initialPage: page,
          persisted: { siteId: loaded.siteId, pageId: loaded.pageId, draftVersion: loaded.draftVersion },
          requiredBlockIds: requiredBlockIdsOf(page),
          factValues: loaded.factValues,
          loadCatalogChoices: editorCatalogChoicesAction,
        }),
      ),
    ),
  )
  await settle(400)
  const layer = host.querySelector<HTMLElement>('[data-puck-layer-tree-id="home-products"] [class*="_Layer-clickable"]')
  await act(async () => layer?.click())
  await settle()

  const choose = async (select: HTMLSelectElement | null | undefined, value: string) => {
    if (!select) throw new Error('no such choice')
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(50)
  }
  await choose(host.querySelector<HTMLSelectElement>('[data-kind-select]'), 'manual')
  for (const id of [ids.bay, ids.street]) {
    await act(async () => host.querySelector<HTMLInputElement>(`[data-product-option="${id}"]`)?.click())
    await settle(50)
  }
  await choose(host.querySelector<HTMLSelectElement>('#home-products_select_columns'), '{"value":2}')
  await settle(2400)
  expect(host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('saved')

  const saved = await loadHomeDraft(db, env.session, 'en')
  if (saved.status !== 'ok' || !saved.page) throw new Error('no saved draft')
  const grid = saved.page.content.find((b) => b.props.id === 'home-products')
  expect(grid?.props).toMatchObject({ source: { kind: 'manual', productIds: [ids.bay, ids.street] }, columns: 2 })

  const built = await previewAction(saved.page, 'en')
  if (!built.ok) throw new Error(built.message)
  expect(cards(built.html, 'block-productgrid')).toEqual(['High bay', 'Street light'])
  expect(built.html).toContain('card-grid cols-2')
})

it('shows related products, and as many category columns as were asked for', async () => {
  const loaded = await loadHomeDraft(db, env.session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no home draft')
  const page = {
    ...loaded.page,
    content: [
      ...loaded.page.content,
      { type: 'RelatedProducts', props: { id: 'rel', title: 'You may also need', limit: 4, productIds: [ids.flood, ids.draft, ids.street] } },
      { type: 'CategoryGrid', props: { id: 'cats', columns: 4, items: [{ categoryId: street, name: 'Street lights' }] } },
    ],
  } as PageData
  const built = await previewAction(page, 'en')
  if (!built.ok) throw new Error(built.message)
  // a product that is not live is left out
  expect(cards(built.html, 'block-relatedproducts')).toEqual(['Flood light', 'Street light'])
  const doc = new DOMParser().parseFromString(built.html, 'text/html')
  expect(doc.querySelector('.block-categorygrid .card-grid')?.className).toBe('card-grid cols-4')
  expect(built.html).toContain('.block-categorygrid .card-grid.cols-4')
})
