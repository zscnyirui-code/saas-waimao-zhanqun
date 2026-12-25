// #109 /settings/referral on a deployment without WWW_URL: each workspace gets its own code in a link to the public website, not localhost.
// Real email sign-in, migrations and `admin` database entry; the page is rendered as the server renders it.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { configureAdminAuthBackend } from '@/server/auth'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => createElement('main', null, children) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

describe('#109 referral share link', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('WWW_URL', '')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [slug, email] of [
        ['acme', 'owner@acme.test'],
        ['other', 'owner@other.test'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email],
        )
      }
    })
  }, 180_000)
  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const pageFor = async (email: string): Promise<{ code: string; html: string }> => {
    const { requestCode, verifyCode } = await import('@/app/login/actions')
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:')
    const { default: Page } = await import('@/app/settings/referral/page')
    // as the deployed server runs it
    vi.stubEnv('NODE_ENV', 'production')
    const html = renderToStaticMarkup(await Page())
    vi.stubEnv('NODE_ENV', 'test')
    const code = html.match(/\/join\?ref=([0-9A-F]{8})/)?.[1] ?? ''
    return { code, html }
  }

  it('links to the public website with the workspace own code', async () => {
    const a = await pageFor('owner@acme.test')
    const b = await pageFor('owner@other.test')
    for (const page of [a, b]) expect(page.html).toContain(`value="https://residential-agent.com/join?ref=${page.code}"`)
    expect(a.code).not.toBe(b.code)
    expect(b.html).not.toContain(a.code)
  }, 60_000)
})
