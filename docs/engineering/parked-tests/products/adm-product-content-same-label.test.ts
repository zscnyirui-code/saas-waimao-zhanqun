// @vitest-environment happy-dom
// B4-13 /products/content-states: two products without an SKU can carry the same model number. Selecting, editing and
// saving one of them must act on that one. Real loader, real PATCH route, real database entry; only the session is controlled.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { loadContentSkus } from '@/app/products/content-states/load-skus'
import { ProductContentWorkbench } from '@/app/products/content-states/product-content-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const MODEL = 'DL-12'
const NAMES = ['Round downlight', 'Square downlight'] as const

describe('content states: products that share a label', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root
  const owner = { tenantId: '', userId: '' }

  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const cards = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-sku-selector]')]
  const card = (name: string) => {
    const found = cards().filter((button) => button.textContent?.includes(name))
    expect(found, `one card for ${name}`).toHaveLength(1)
    return found[0] as HTMLButtonElement
  }
  const noteField = () => host.querySelector('[data-field="draft-note"]') as HTMLInputElement
  const typeNote = async (text: string) => {
    const input = noteField()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    owner.tenantId = String(
      (
        await sql<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ('same-label', 'S', 'S', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        )
      )[0]?.id,
    )
    owner.userId = String((await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('o@same-label.test', 'o') RETURNING id"))[0]?.id)
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [owner.tenantId, owner.userId])
    for (const [index, name] of NAMES.entries()) {
      await sql("INSERT INTO product (tenant_id, name_zh, slug, model_no, sort_order, status) VALUES ($1, $2, $3, $4, $5, 'DRAFT')", [
        owner.tenantId,
        name,
        `downlight-${index}`,
        MODEL,
        index,
      ])
    }
  }, 120_000)

  beforeEach(async () => {
    ctx.session = owner
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const productId = /^\/api\/merchant\/products\/([^/]+)\/basic$/.exec(url)?.[1]
      if (!productId || init.method !== 'PATCH') throw new Error(`unexpected request ${init.method} ${url}`)
      const request = new Request(ORIGIN + url, { method: 'PATCH', body: init.body })
      // happy-dom drops the Origin a browser would add by itself
      Object.defineProperty(request, 'headers', { value: new Headers({ 'content-type': 'application/json', origin: ORIGIN }) })
      return patchBasic(request, { params: Promise.resolve({ productId }) })
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const { skus } = await loadContentSkus(db, owner)
    await act(async () => root.render(h(ProductContentWorkbench, { locale: 'en', initialSkus: skus, referenceDateIso: '2026-12-25', live: true })))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  afterAll(() => tdb?.close())

  it('marks only the chosen product as selected', async () => {
    expect(cards()).toHaveLength(2)
    await act(async () => card(NAMES[1]).click())
    expect(cards().map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
  })

  it('saves the edit to the chosen product and leaves the other one alone', async () => {
    await act(async () => card(NAMES[1]).click())
    await typeNote('for the square one')
    await act(async () => (host.querySelector('[data-action="save-content-state"]') as HTMLButtonElement).click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-save-state]')?.getAttribute('data-save-state')).toBe('saved')
    })

    const saved = await sql<{ name: string; note: string | null }>(
      'SELECT p.name_zh AS name, r.change_note AS note FROM product_revision r JOIN product p ON p.id = r.product_id WHERE p.tenant_id = $1',
      [owner.tenantId],
    )
    expect(saved).toEqual([{ name: NAMES[1], note: 'for the square one' }])

    await act(async () => card(NAMES[0]).click())
    expect(noteField().value).toBe('')
  })
})
