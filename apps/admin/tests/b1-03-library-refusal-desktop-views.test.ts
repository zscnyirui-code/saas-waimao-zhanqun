// @vitest-environment happy-dom
// B1-03: the asset library names a refused file in the desktop list view and in the detail panel too, not only on the cards.
// The real page over stored rows; how a file gets refused is covered in b1-03-upload-scan-refusals-real-flow.test.ts.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const now = vi.hoisted(() => ({ session: null as unknown, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: now.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => now.session, requireSession: async () => now.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => now.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import AssetsPage from '@/app/assets/page'

const REFUSED = { en: 'Refused by the virus scan', 'zh-CN': '未通过病毒扫描，已拒收' }
let tdb: TestDb
let view: Root | null = null

beforeAll(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  tdb = await createTestDb()
  now.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  now.session = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const one = async (text: string, args: unknown[]) => (await tx.query<{ id: string }>(text, args)).rows[0]?.id as string
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('views-co', 'Co', '甲', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [],
    )
    const userId = await one(`INSERT INTO user_account (email, display_name) VALUES ('olive@example.test', 'Olive') RETURNING id`, [])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
    for (const [name, status, reason, digit] of [
      ['bad.png', 'REJECTED', 'virus found: Test-Signature', 'a'],
      ['clean.png', 'CLEAN', null, 'b'],
      ['waiting.png', 'PENDING', null, 'c'],
    ] as const) {
      const key = `assets/${tenantId}/${name}`
      const file = await one(
        `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
         VALUES ($1, 'IMAGE', $2, 'image/png', 10, repeat($3, 64), $4, $5) RETURNING id`,
        [tenantId, name, digit, key, userId],
      )
      await tx.query('UPDATE source_file SET scan_status = $2, scan_reason = $3 WHERE id = $1', [file, status, reason])
      await tx.query(
        `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, source_file_id)
         VALUES ($1, 'IMAGE', 'UPLOADED', $2, 'image/png', 10, repeat($3, 64), $4)`,
        [tenantId, key, digit, file],
      )
    }
    return { tenantId, userId }
  })
}, 120_000)

afterEach(async () => {
  await act(async () => view?.unmount())
  document.body.replaceChildren()
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await tdb?.close()
})

it.each(['en', 'zh-CN'] as const)('the list row and the detail panel say that the file was refused (%s)', async (locale) => {
  now.locale = locale
  const page = await AssetsPage({ searchParams: Promise.resolve({ live: '1' }) })
  const host = document.body.appendChild(document.createElement('div'))
  view = createRoot(host)
  await act(async () => view?.render(h('div', null, page)))
  const listView = host.querySelector<HTMLButtonElement>('[data-slot="segmented-control-item"][data-state="off"]')
  await act(async () => listView?.click())
  const row = (name: string) => host.querySelector<HTMLElement>(`[data-asset-row][data-asset-name="${name}"]`)
  const openDetail = async (name: string) => {
    await act(async () => row(name)?.querySelector<HTMLButtonElement>('[data-asset-inspect]')?.click())
    const text = document.querySelector('[role="dialog"]')?.textContent ?? ''
    expect(text).toContain(name)
    return text
  }

  expect(row('bad.png')?.textContent ?? '').toContain(REFUSED[locale])
  for (const name of ['clean.png', 'waiting.png']) {
    expect(row(name)?.textContent ?? '').toContain(name)
    expect(row(name)?.textContent).not.toContain(REFUSED[locale])
  }
  expect(await openDetail('bad.png')).toContain(REFUSED[locale])
  expect(await openDetail('clean.png')).not.toContain(REFUSED[locale])
})
