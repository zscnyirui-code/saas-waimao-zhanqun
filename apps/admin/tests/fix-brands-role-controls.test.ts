// @vitest-environment happy-dom
// /brands offers only what POST /api/brands will do for the member's role: page.edit to save, site.publish to publish or take offline.
import { randomUUID } from 'node:crypto'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import BrandsPage from '@/app/brands/page'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

const tenantId = randomUUID()
const sessions = Object.fromEntries(['OWNER', 'EDITOR', 'VIEWER'].map((role) => [role, { tenantId, userId: randomUUID() }])) as Record<
  'OWNER' | 'EDITOR' | 'VIEWER',
  AdminSession
>
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'brand-roles', 'brand-roles', 'brand-roles', 'SG', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId],
    )
    for (const [role, s] of Object.entries(sessions)) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [s.userId, `${role}@brand-roles.test`, role])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, s.userId, role])
    }
    await tx.query(
      `INSERT INTO tenant_brand_profile (tenant_id, brand_code, brand_name, tone, site_slug, published_at)
       VALUES ($1, 'live', 'Live Brand', 'TECHNICAL', 'live-brand', now()), ($1, 'draft', 'Draft Brand', 'TECHNICAL', 'draft-brand', NULL)`,
      [tenantId],
    )
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

async function buttons(role: keyof typeof sessions): Promise<string[]> {
  mocks.session.mockResolvedValue(sessions[role])
  const html = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
  expect(html).toContain('Draft Brand')
  return [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1] ?? '').sort()
}

describe('/brands controls follow the permissions the API checks', () => {
  it('offers an owner every action', async () => {
    expect(await buttons('OWNER')).toEqual(['Add brand', 'Publish site', 'Republish', 'Save', 'Save', 'Take offline'])
  })

  it('offers an editor saving what is not live and adding, but nothing that changes a live site', async () => {
    expect(await buttons('EDITOR')).toEqual(['Add brand', 'Save'])
  })

  it('offers a viewer no action', async () => {
    expect(await buttons('VIEWER')).toEqual([])
  })

  it('leaves the fields editable only where saving is offered, and the values readable', async () => {
    const forms = async (role: keyof typeof sessions) => {
      mocks.session.mockResolvedValue(sessions[role])
      const host = document.createElement('div')
      host.innerHTML = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
      return Object.fromEntries(
        [...host.querySelectorAll('form')]
          .filter((form) => form.querySelector('input[name="brandName"]'))
          .map((form) => {
            const fields = [...form.querySelectorAll('input:not([type="hidden"]), select')]
            const locked = fields.filter((field) => field.closest('fieldset:disabled') || field.hasAttribute('disabled'))
            const name = form.querySelector('input[name="brandName"]')?.getAttribute('value') ?? 'new'
            return [name, locked.length === 0 ? 'editable' : locked.length === fields.length ? 'locked' : 'partly']
          }),
      )
    }
    expect(await forms('OWNER')).toEqual({ 'Live Brand': 'editable', 'Draft Brand': 'editable', new: 'editable' })
    expect(await forms('EDITOR')).toEqual({ 'Live Brand': 'locked', 'Draft Brand': 'editable', new: 'editable' })
    expect(await forms('VIEWER')).toEqual({ 'Live Brand': 'locked', 'Draft Brand': 'locked' })
  })
})
