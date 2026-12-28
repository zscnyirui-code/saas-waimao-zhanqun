// Batch 33: "Use on website" right after an upload leads to the photo's page. Real upload routes and page.
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act, createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const now = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: now.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => now.session, requireSession: async () => now.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST, PUT } from '@/app/api/merchant/assets/uploads/route'
import PhotoPage from '@/app/assets/photo/[assetId]/page'

const ORIGIN = 'https://admin.neutral-host.test'
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16)])
let tdb: TestDb
let root = ''

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'upload-link-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  tdb = await createTestDb()
  now.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const one = async (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
    })
  const tenantId = await one(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ('link-co', 'Link Co', 'Link Co', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
  )
  const userId = await one(`INSERT INTO user_account (email, display_name) VALUES ('o@link.test', 'o') RETURNING id`)
  await one(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') RETURNING id`, [tenantId, userId])
  now.session = { tenantId, userId }
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

it('links to the page of the photo just uploaded', async () => {
  // the browser's requests go to the real routes
  const NodeRequest = Request
  const serve = async (url: string, init?: RequestInit) => {
    if (!url.startsWith('/api/merchant/assets/uploads')) return Response.json({ assets: [], items: [] })
    const headers = { origin: ORIGIN, ...(init?.headers as Record<string, string>) }
    const body = init?.method === 'PUT' ? new Uint8Array(png) : (init?.body as string)
    return (init?.method === 'PUT' ? PUT : POST)(new NodeRequest(`${ORIGIN}${url}`, { method: init?.method, headers, body }))
  }
  // happy-dom comes with vitest; a DOM of its own here keeps the routes on Node's Request
  const { Window } = createRequire(createRequire(import.meta.url).resolve('vitest/package.json'))('happy-dom') as {
    Window: new () => globalThis.Window & typeof globalThis
  }
  const window = new Window()
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const)
    vi.stubGlobal(name, name === 'window' ? window : (window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => serve(url, init))

  const { createRoot } = await import('react-dom/client')
  const { AssetDirectUploadWorkbench } = await import('@/app/assets/direct-upload/asset-direct-upload-workbench')
  const host = document.createElement('div')
  document.body.append(host)
  const view = createRoot(host)
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 300)))
  await act(async () => view.render(h(AssetDirectUploadWorkbench, { locale: 'en', autoFetch: false })))
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')
  const file = new File([png], 'plain.png', { type: 'image/png' })
  Object.defineProperty(picker, 'files', { configurable: true, value: Object.assign([file], { item: () => file }) })
  await act(async () => {
    picker?.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
  })
  await settle()
  await settle()
  const href = host.querySelector('[data-approval-next] a')?.getAttribute('href') ?? ''
  await act(async () => view.unmount())
  vi.unstubAllGlobals()

  expect(href).toMatch(/^\/assets\/photo\/[0-9a-f]{32}$/)
  const page = renderToStaticMarkup(h('div', null, await PhotoPage({ params: Promise.resolve({ assetId: href.split('/').pop() ?? '' }) })))
  expect(page).toContain('plain.png')
})
