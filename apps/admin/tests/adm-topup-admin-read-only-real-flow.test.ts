// A real-money top-up is a wallet write: owner and finance only, admin reads. Real sign-in, route, page, migrations and
// database; the payment provider is a local stub. This is not real collection.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next-intl/server', async (original) => ({ ...(await original<object>()), getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
  notFound: () => {
    throw new Error('not-found')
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

import { POST as startTopup } from '@/app/api/wallet/topups/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import TopupPayPage from '@/app/wallet/topup/pay/[topupId]/page'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const CHECKOUT_VALUE = 'stub-checkout-value'

/** Every element the page returns, without rendering the shell around it */
function elements(node: ReactNode): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement(node)) return []
  const props = node.props as Record<string, unknown>
  return [props, ...elements(props.children as ReactNode)]
}

describe('online top-up by role', () => {
  let tdb: TestDb
  const jars: Record<string, Map<string, string>> = {}
  const creates: unknown[] = []

  const signIn = async (email: string) => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return browser.jar
  }
  const stored = <T extends Record<string, unknown>>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const start = async (email: string) => {
    browser.jar = jars[email] ?? new Map()
    const res = await startTopup(
      new Request(`${ORIGIN}/api/wallet/topups`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'online_qr', currency: 'USD', amountMinor: '5000' }),
      }),
    )
    return { status: res.status, body: (await res.json()) as { redirectUrl?: string } }
  }
  const payPage = async (email: string, topupId: string) => {
    browser.jar = jars[email] ?? new Map()
    const props = elements(await TopupPayPage({ params: Promise.resolve({ topupId }) }))
    return {
      state: props.find((p) => p['data-topup-state'])?.['data-topup-state'],
      checkout: props.filter((p) => 'clientSecret' in p).map((p) => p.clientSecret),
    }
  }

  beforeAll(async () => {
    const value = 'k'.repeat(16)
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('AIRWALLEX_CLIENT_ID', value)
    vi.stubEnv('AIRWALLEX_API_KEY', value)
    vi.stubEnv('AIRWALLEX_WEBHOOK_SECRET', value)
    vi.stubEnv('AIRWALLEX_ENV', 'prod')
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/login')) return Response.json({ token: 'stub-bearer', expires_at: new Date(Date.now() + 1_800_000).toISOString() })
      if (url.endsWith('/create')) creates.push(url)
      return Response.json({ id: 'int_role_1', status: 'REQUIRES_PAYMENT_METHOD', amount: 50, currency: 'USD', client_secret: CHECKOUT_VALUE })
    })
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    const roles = ['OWNER', 'ADMIN', 'FINANCE'] as const
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      )
      for (const role of roles) {
        const email = `${role.toLowerCase()}@acme.test`
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $2, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = 'acme' AND u.email = $1",
          [email, role],
        )
      }
    })
    for (const role of roles) jars[`${role.toLowerCase()}@acme.test`] = await signIn(`${role.toLowerCase()}@acme.test`)
  }, 180_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('refuses an admin who starts a top-up: no order here or at the provider', async () => {
    expect((await start('admin@acme.test')).status).toBe(403)
    expect(await stored('SELECT id FROM topup')).toEqual([])
    expect(creates).toEqual([])
  })

  it('lets owner and finance pay, and shows the admin the order without the means to pay it', async () => {
    const owner = await start('owner@acme.test')
    expect(owner.status).toBe(201)
    const finance = await start('finance@acme.test')
    expect([finance.status, finance.body.redirectUrl]).toEqual([201, owner.body.redirectUrl])
    expect(await stored('SELECT status FROM topup')).toEqual([{ status: 'PENDING' }])
    const topupId = owner.body.redirectUrl?.split('/').at(-1) as string

    expect(await payPage('admin@acme.test', topupId)).toEqual({ state: 'readonly', checkout: [] })
    for (const email of ['owner@acme.test', 'finance@acme.test']) {
      expect(await payPage(email, topupId)).toEqual({ state: 'pay', checkout: [CHECKOUT_VALUE] })
    }
  })
})
