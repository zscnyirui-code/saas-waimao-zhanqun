// Track 1 + Track 6 defects reproduced on main at e742714: real migrations, the real `admin` database entry, real handlers and pages.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn(), cookies: new Map<string, string>() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: (k: string, v: string) => mocks.cookies.set(k, v), delete: (k: string) => mocks.cookies.delete(k) }),
  headers: async () => new Headers(),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/signup/signup-workbench', () => ({
  SignupWorkbench: (p: { mailTransportMode: string }) => createElement('i', null, `mode:${p.mailTransportMode}`),
}))

import { POST as growthPost } from '@/app/api/r3r4/growth/route'
import { POST as partnersPost } from '@/app/api/r4/partners/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import { requestCode } from '@/app/login/actions'
import PartnersPage from '@/app/partners/page'
import ExtensionsPage from '@/app/settings/extensions/page'
import SignupPage from '@/app/signup/page'
import { EXTENSION_CATALOG } from '@/server/r4-partner-extensions-store'

const ORIGIN = 'https://admin.neutral-host.test'

describe('Track 1 + Track 6 real flows (admin entry)', () => {
  let tdb: TestDb
  let ws: { tenantId: string; userId: string }

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)
  const send = (handler: (r: Request) => Promise<Response>, path: string, fields: Record<string, string>): Promise<Response> => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    return handler(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  }
  const partners = (fields: Record<string, string>) => send(partnersPost, '/api/r4/partners', fields)
  const growth = (fields: Record<string, string>) => send(growthPost, '/api/r3r4/growth', fields)
  const html = async (page: Promise<ReactNode>): Promise<string> => renderToStaticMarkup(createElement('div', null, await page))

  beforeAll(async () => {
    tdb = await createTestDb()
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('t16', 'Track Co Ltd', '验收有限公司', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await id("INSERT INTO user_account (email, display_name) VALUES ('owner@t16.test', 'Owner') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    ws = { tenantId, userId }
  }, 90_000)
  beforeEach(() => {
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    mocks.session.mockResolvedValue(ws)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterAll(() => tdb.close())

  describe('sign-in and signup mail outside the local profile', () => {
    beforeEach(() => {
      vi.stubEnv('APP_PROFILE', 'production')
      vi.stubEnv('DATABASE_URL', 'postgres://unused')
      for (const k of ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'MAIL_FROM', 'AWS_SES_REGION', 'AWS_SES_ACCESS_KEY_ID', 'AWS_SES_SECRET_ACCESS_KEY'])
        vi.stubEnv(k, '')
    })
    const askForCode = () => {
      const form = new FormData()
      form.set('email', 'owner@t16.test')
      return requestCode({ step: 'email' }, form)
    }

    it('sign-in emails the code through the configured provider and never shows it on the page', async () => {
      vi.stubEnv('RESEND_API_KEY', 'test-key')
      const mail = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
      vi.stubGlobal('fetch', mail)
      expect(await askForCode()).toEqual({ step: 'code', email: 'owner@t16.test' })
      expect(mail).toHaveBeenCalledTimes(1)
      const body = JSON.parse(String(mail.mock.calls[0]?.[1].body))
      expect(body.to).toEqual(['owner@t16.test'])
      expect(body.text).toMatch(/\b\d{6}\b/)
    })

    it('sign-in does not claim a code was sent when no provider is configured or the provider fails', async () => {
      expect(await askForCode()).toMatchObject({ step: 'email', error: 'mailFailed' })
      vi.stubEnv('RESEND_API_KEY', 'test-key')
      vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
      expect(await askForCode()).toMatchObject({ step: 'email', error: 'mailFailed' })
    })

    it('the signup page is usable exactly when the sender it uses is configured', async () => {
      mocks.session.mockResolvedValue(null)
      vi.stubEnv('RESEND_API_KEY', 'test-key')
      expect(await html(SignupPage({}))).toContain('mode:connected')
      vi.stubEnv('RESEND_API_KEY', '')
      for (const k of ['AWS_SES_REGION', 'AWS_SES_ACCESS_KEY_ID', 'AWS_SES_SECRET_ACCESS_KEY']) vi.stubEnv(k, 'x')
      expect(await html(SignupPage({}))).toContain('mode:production_unconfigured')
    })
  })

  it('no extension can be switched on without anything behind it; a flag stored earlier is not shown as enabled', async () => {
    for (const { code } of EXTENSION_CATALOG) {
      expect((await partners({ action: 'toggle_extension', capabilityCode: code, nextEnabled: 'true' })).status, code).toBe(409)
    }
    expect(await sql('SELECT 1 FROM tenant_extension_capability WHERE tenant_id = $1', [ws.tenantId])).toEqual([])
    await sql("INSERT INTO tenant_extension_capability (tenant_id, capability_code, enabled) VALUES ($1, 'A6_12_ZALO_NOTIFY', true)", [ws.tenantId])
    const page = await html(ExtensionsPage())
    expect(page).not.toMatch(/>Enabled<|Enable Capability/)
    expect(page).toContain('Not connected')
  })

  it('a hand-typed trade show contact is stored as manual entry, never as card OCR', async () => {
    await growth({ action: 'create_show', showName: 'Fair', cityCountry: 'Berlin', boothNo: 'A1', costUsd: '1' })
    const showId = await id('SELECT id FROM trade_show_event WHERE tenant_id = $1', [ws.tenantId])
    const lead = { action: 'create_show_lead', showId, buyerName: 'Anna', buyerCompany: 'B GmbH', buyerEmail: 'anna@b.test' }
    const page = await html(TradeShowsPage())
    expect(page).not.toMatch(/CARD_OCR|OCR/)
    const firstOption = page.match(/name="sourceMethod"[^>]*><option value="([A-Z_]+)"/)?.[1]
    expect(firstOption).toBe('MANUAL_IMPORT')
    expect((await growth(lead)).status).toBe(303)
    expect((await growth({ ...lead, buyerName: 'Otto', sourceMethod: 'CARD_OCR' })).status).toBe(400)
    expect(await sql('SELECT buyer_name, source_method FROM trade_show_lead WHERE tenant_id = $1', [ws.tenantId])).toEqual([
      { buyer_name: 'Anna', source_method: 'MANUAL_IMPORT' },
    ])
  })

  it('an owner can revoke an agency from the partners page', async () => {
    await partners({ action: 'authorize_partner', agencyName: 'Agency One', agencyContactEmail: 'ops@agency.test', accessScope: 'CONTENT_ONLY' })
    const before = await html(PartnersPage())
    const linkId = await id('SELECT id FROM partner_agency_link WHERE tenant_id = $1', [ws.tenantId])
    expect(before).toContain('value="revoke_partner"')
    expect(before).toContain(`value="${linkId}"`)
    expect((await partners({ action: 'revoke_partner', linkId })).status).toBe(303)
    const after = await html(PartnersPage())
    expect(after).toContain('REVOKED')
    expect(after).not.toContain('value="revoke_partner"')
  })
})
