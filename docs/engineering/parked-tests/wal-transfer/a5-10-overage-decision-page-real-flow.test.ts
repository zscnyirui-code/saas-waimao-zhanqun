// @vitest-environment happy-dom
// A5-10 on /wallet/refund-dispute: raising the limit of a running task, or stopping it, must reach the stored hold.
// The real page component talks to the real route handlers on migrated PGlite; only the session cookie is controlled.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => browser.session, currentSession: async () => browser.session }))

import { POST as decide } from '@/app/api/wallet/holds/[holdId]/decision/route'
import { GET as loadPage } from '@/app/api/wallet/refund-dispute/route'
import { WalletRefundDisputeWorkbench } from '@/app/wallet/refund-dispute/wallet-refund-dispute-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const people: Record<string, { tenantId: string; userId: string }> = {}
let tdb: TestDb
let host: HTMLDivElement
let root: Root | null = null
let decisions: number[] = []

const signIn = (who: string) => Object.assign(browser.session, people[who])
const sendDecision = (ref: string, body: unknown) =>
  decide(
    new Request(`${ORIGIN}/api/wallet/holds/${ref}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ holdId: ref }) },
  )

async function holdRow(who: string, key: string) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ id: string; status: string; ceiling: string }>(
      'SELECT id::text AS id, status, ceiling_micros::text AS ceiling FROM hold WHERE tenant_id = $1::uuid AND idempotency_key = $2',
      [people[who]?.tenantId, key],
    )
    const row = res.rows[0]
    if (!row) throw new Error(`Missing hold ${key}`)
    const compact = row.id.replaceAll('-', '').toUpperCase()
    return { ref: `HLD-${compact.slice(0, 4)}${compact.slice(-4)}`, status: row.status, ceiling: row.ceiling }
  })
}

function find<E extends Element>(selector: string): E {
  const el = host.querySelector<E>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  return el
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))))
const reviewButton = (ref: string) => host.querySelector<HTMLButtonElement>(`[data-overage-ref="${ref}"] [data-action="open-overage-overlay"]`)

async function openPage(who: string) {
  signIn(who)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/wallet/refund-dispute') return loadPage()
    const ref = /^\/api\/wallet\/holds\/([^/]+)\/decision$/.exec(url)?.[1]
    if (!ref) throw new Error(`Unexpected request ${url}`)
    const reply = await sendDecision(decodeURIComponent(ref), JSON.parse(String(init.body)))
    decisions.push(reply.status)
    return reply
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(h(WalletRefundDisputeWorkbench, { locale: 'en' })))
  await vi.waitFor(async () => {
    await settle()
    expect(host.querySelector('[data-overage-card]')).not.toBeNull()
  }, 10_000)
}

async function decideInDialog(ref: string, action: 'confirm-overage' | 'reject-overage', cap?: string) {
  await act(async () => reviewButton(ref)?.click())
  if (cap) {
    const input = find<HTMLInputElement>('input[name="authorizedCapMajor"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, cap)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => find<HTMLInputElement>('input[name="confirmOverageRisk"]').click())
  }
  const before = decisions.length
  await act(async () => find<HTMLButtonElement>(`[data-action="${action}"]`).click())
  await vi.waitFor(async () => {
    await settle()
    expect(decisions.length).toBe(before + 1)
  }, 10_000)
  await settle()
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  browser.getDb.mockResolvedValue(db)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id ?? ''
    const user = (email: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    const staff = await user('staff@platform.test')
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff])
    for (const slug of ['acme', 'other']) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const userId = await user(`owner@${slug}.test`)
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      people[slug] = { tenantId, userId }
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [tenantId, userId])
      const topup = await id("INSERT INTO topup (tenant_id, currency, method, amount_minor, created_by) VALUES ($1, 'USD', 'MANUAL', 10000, $2) RETURNING id", [
        tenantId,
        userId,
      ])
      await tx.query("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1", [topup, `BANK-${slug}-0001`, staff])
    }
    const sales = await user('sales@acme.test')
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [people.acme?.tenantId, sales])
    people.acmeSales = { tenantId: people.acme?.tenantId ?? '', userId: sales }
  })
  for (const [who, key] of [
    ['acme', 'raise'],
    ['acme', 'stop'],
    ['acme', 'finished'],
    ['other', 'raise'],
  ] as const) {
    const session = people[who]
    if (!session) throw new Error('Missing session')
    await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      // 2.00 USD reserved; the database sets the limit to 1.5 times that, 3.00 USD
      await tx.query(
        "INSERT INTO hold (tenant_id, currency, amount_micros, task_key, budget_scope, idempotency_key) VALUES ($1, 'USD', 2000000, 'social.post', 'SOCIAL', $2)",
        [session.tenantId, key],
      )
      if (key === 'finished') await tx.query("UPDATE hold SET status = 'RELEASED' WHERE tenant_id = $1 AND idempotency_key = $2", [session.tenantId, key])
    })
  }
}, 120_000)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  decisions = []
  vi.unstubAllGlobals()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('A5-10 decide on a running task from the refund and dispute page', () => {
  it('offers a decision only for a task that is still running', async () => {
    const running = await holdRow('acme', 'raise')
    const finished = await holdRow('acme', 'finished')
    expect(finished.status).toBe('RELEASED')
    await openPage('acme')
    expect(reviewButton(running.ref)).not.toBeNull()
    expect(reviewButton(finished.ref)).toBeNull()
  })

  it('starts from the stored limit, not from zero', async () => {
    const hold = await holdRow('acme', 'raise')
    expect(hold.ceiling).toBe('3000000')
    await openPage('acme')
    await act(async () => reviewButton(hold.ref)?.click())
    expect(find<HTMLInputElement>('input[name="authorizedCapMajor"]').value).toBe('3.00')
  })

  it('saves the higher limit the merchant confirms, in the own workspace only', async () => {
    const hold = await holdRow('acme', 'raise')
    await openPage('acme')
    await decideInDialog(hold.ref, 'confirm-overage', '5.00')
    expect(host.querySelector('[data-overage-submit-error]')).toBeNull()
    expect(decisions).toEqual([200])
    expect(await holdRow('acme', 'raise')).toMatchObject({ status: 'ACTIVE', ceiling: '5000000' })
    expect(await holdRow('other', 'raise')).toMatchObject({ status: 'ACTIVE', ceiling: '3000000' })
  })

  it('releases the reserved money when the merchant rejects, once, and only in the own workspace', async () => {
    const hold = await holdRow('acme', 'stop')
    signIn('other')
    expect((await sendDecision(hold.ref, { decision: 'stop' })).status).toBe(404)
    signIn('acmeSales')
    expect((await sendDecision(hold.ref, { decision: 'stop' })).status).toBe(403)
    expect((await holdRow('acme', 'stop')).status).toBe('ACTIVE')

    await openPage('acme')
    await decideInDialog(hold.ref, 'reject-overage')
    expect(decisions).toEqual([200])
    expect((await holdRow('acme', 'stop')).status).toBe('RELEASED')
    expect((await holdRow('other', 'raise')).status).toBe('ACTIVE')

    const again = await sendDecision(hold.ref, { decision: 'stop' })
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({ code: 'hold_already_closed', status: 'RELEASED' })
  })
})
