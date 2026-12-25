// @vitest-environment happy-dom
// Page item #60 /mobile/products: the workspace's own products, search, and a quick edit that is still there after a reload.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => browser.session, currentSession: async () => browser.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

import { PATCH } from '@/app/api/merchant/products/[productId]/basic/route'
import { MobileProductsList } from '@/app/mobile/products/mobile-products-list'
import MobileProductsPage from '@/app/mobile/products/page'

type ListProps = Parameters<typeof MobileProductsList>[0]

/** Props of the product list the server page renders, or null when it renders the empty state instead. */
async function listed(): Promise<ListProps | null> {
  const page = (await MobileProductsPage({ searchParams: Promise.resolve({}) })) as ReactElement<{ children: ReactElement<ListProps>[] }>
  const first = page.props.children[0]
  return first?.type === MobileProductsList ? first.props : null
}

describe('#60 mobile products', () => {
  let tdb: TestDb
  const sessions: { tenantId: string; userId: string }[] = []

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id`, [`owner@${slug}.test`])
        const session = { tenantId: t.rows[0]?.id ?? '', userId: u.rows[0]?.id ?? '' }
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [session.tenantId, session.userId])
        sessions.push(session)
      }
      for (const [name, slug, model] of [
        ['LED panel', 'led-panel', 'LP-1'],
        ['Flood light', 'flood-light', 'FL-9'],
      ])
        await tx.query(`INSERT INTO product (tenant_id, name_zh, slug, model_no) VALUES ($1, $2, $3, $4)`, [sessions[0]?.tenantId, name, slug, model])
    })
    Object.assign(browser.session, sessions[0])
  }, 60_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('lists the stored products, searches them and keeps a quick edit after a reload', async () => {
    const props = await listed()
    if (!props) throw new Error('product list not rendered')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let saved: Promise<Response> | null = null
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const productId = url.split('/').at(-2) ?? ''
      const request = new Request(`https://admin.test${url}`, init)
      // happy-dom drops the browser-controlled Origin header, so it is supplied the way a same-origin browser request would.
      Object.defineProperty(request, 'headers', { value: new Map([...Object.entries(init.headers ?? {}), ['origin', 'https://admin.test']]) })
      saved = PATCH(request, { params: Promise.resolve({ productId }) })
      return saved
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(h(MobileProductsList, props)))
    const rows = () => [...host.querySelectorAll('[data-product-row]')].map((row) => row.textContent)
    expect(rows()).toHaveLength(2)

    const search = host.querySelector<HTMLInputElement>('input[type=search]')
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(search, 'fl-9')
      search?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rows()).toEqual([expect.stringContaining('Flood light')])

    await act(async () => host.querySelector<HTMLButtonElement>('[data-product-row] button')?.click())
    const name = host.querySelector<HTMLInputElement>('input[name=nameZh]')
    if (name) name.value = 'Flood light 200W'
    await act(async () => {
      host.querySelector('form')?.requestSubmit()
    })
    await act(async () => {
      await saved
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(host.querySelector('[role=status]')?.textContent).toBe('Saved.')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()

    const reloaded = (await listed())?.products
    expect(reloaded).toEqual(expect.arrayContaining([expect.objectContaining({ nameZh: 'Flood light 200W', modelNo: 'FL-9' })]))
  })

  it("never shows another workspace's products", async () => {
    Object.assign(browser.session, sessions[1])
    expect(await listed()).toBeNull()
  })
})
