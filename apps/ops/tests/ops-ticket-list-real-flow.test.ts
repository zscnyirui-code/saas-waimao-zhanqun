// OPS:/tickets（A7-02、I1-02）：全部工单都能找到，已解决和已关闭的也在内；可按状态筛选、搜索、翻页。
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = randomBytes(32).toString('hex')
const SUPPORT_ID = 'e4000000-0000-4000-8000-000000000001'
const QA_ID = 'e4000000-0000-4000-8000-000000000002'
const TENANT_A = 'a4000000-0000-4000-8000-000000000001'
const TENANT_B = 'b4000000-0000-4000-8000-000000000002'
const RESOLVED_A = 'c4000001-0000-4000-8000-000000000001'
const CLOSED_B = 'c4000002-0000-4000-8000-000000000002'
const WAITING_B = 'c4000003-0000-4000-8000-000000000003'

const { getOpsDbMock, jar, localeState } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>(), localeState: { value: 'en' } }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeState.value, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

type Query = { status?: string; q?: string; page?: string }

/** 打开 /tickets，返回整页 HTML。页面还不存在时给出明确的失败原因。 */
async function open(query: Query = {}): Promise<string> {
  const file = new URL('../src/app/tickets/page.tsx', import.meta.url).pathname
  expect(existsSync(file), 'GET /tickets has no page: apps/ops/src/app/tickets/page.tsx is missing').toBe(true)
  const page = (await import(/* @vite-ignore */ file)) as { default: (props: { searchParams: Promise<Query> }) => Promise<ReactElement> }
  return renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(query) }))
}
/** 页面里工单详情链接的工单编号，按出现次序去重 */
const ticketIds = (html: string) => [...new Set([...html.matchAll(/href="\/tickets\/([0-9a-f-]{36})\?tenantId=/g)].map((m) => m[1]))]

let tdb: TestDb
let newestFirst: string[] = []

const sessionFor = async (staffId: string, email: string, extra: object) => {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role: 'OPS_SUPPORT', mfaVerified: true, iat: now, exp: now + 600, ...extra }, SECRET))
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'support@platform.example', 'Support Agent', now()), ($2, 'qa@platform.example', 'QA Reader', now())`,
      [SUPPORT_ID, QA_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT'), ($2, 'REVIEWER')`, [SUPPORT_ID, QA_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'alpha', 'Alpha Lamp Sdn Bhd', 'Alpha Lamp', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'beta', 'Beta Kettle Pte Ltd', 'Beta Kettle', 'SG', 'small_appliance', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    const add = (id: string, tenant: string, subject: string, at: string) =>
      tx.query(`INSERT INTO ticket (id, tenant_id, category, subject, source, created_at) VALUES ($1, $2, 'SITE', $3, 'STAFF', $4::timestamptz)`, [
        id,
        tenant,
        subject,
        at,
      ])
    // 最早的三张：已解决、已关闭、等商户回复；之后 60 张处理中的工单
    await add(RESOLVED_A, TENANT_A, 'Logo upload was rejected', '2026-12-01T01:00:00Z')
    await add(CLOSED_B, TENANT_B, 'Domain renewal question', '2026-12-01T02:00:00Z')
    await add(WAITING_B, TENANT_B, 'Kettle page translation', '2026-12-01T03:00:00Z')
    await tx.query(`UPDATE ticket SET status = 'RESOLVED' WHERE id = $1`, [RESOLVED_A])
    await tx.query(`UPDATE ticket SET status = 'CLOSED' WHERE id = $1`, [CLOSED_B])
    await tx.query(`UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE id = $1`, [WAITING_B])
    const ids = [RESOLVED_A, CLOSED_B, WAITING_B]
    for (let i = 0; i < 60; i += 1) {
      const id = `d4${String(i).padStart(6, '0')}-0000-4000-8000-000000000001`
      await add(id, TENANT_A, `Routine question ${i}`, new Date(Date.parse('2026-12-02T00:00:00Z') + i * 60_000).toISOString())
      ids.push(id)
    }
    newestFirst = ids.reverse()
  })
}, 180_000)

beforeEach(async () => {
  localeState.value = 'en'
  await sessionFor(SUPPORT_ID, 'support@platform.example', {})
})
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('ops ticket list', () => {
  it('lists every ticket newest first, and following the page links reaches all of them once', async () => {
    const seen: (string | undefined)[] = []
    let page = 1
    for (; page <= 70; page += 1) {
      const html = await open(page === 1 ? {} : { page: String(page) })
      seen.push(...ticketIds(html))
      if (!new RegExp(`href="/tickets\\?[^"]*page=${page + 1}\\b`).test(html)) break
    }
    expect(page, 'all 63 tickets were put on one page').toBeGreaterThan(1)
    expect(seen).toEqual(newestFirst)
  })

  it('finds resolved and closed tickets by status, with the merchant name and the status in words', async () => {
    const resolved = await open({ status: 'RESOLVED' })
    expect(ticketIds(resolved)).toEqual([RESOLVED_A])
    expect(resolved).toContain(`href="/tickets/${RESOLVED_A}?tenantId=${TENANT_A}"`)
    expect(resolved).toContain('Logo upload was rejected')
    expect(resolved).toContain('Alpha Lamp')

    const closed = await open({ status: 'CLOSED' })
    expect(ticketIds(closed)).toEqual([CLOSED_B])
    expect(closed).toContain(`href="/tickets/${CLOSED_B}?tenantId=${TENANT_B}"`)
    expect(closed).toContain('Beta Kettle')
    expect(closed).not.toContain('Alpha Lamp')
    // 筛选项里两页都有这两个词，多出来的那一次在工单行上
    const times = (html: string, word: string) => html.split(word).length
    expect(times(closed, 'Closed')).toBeGreaterThan(times(resolved, 'Closed'))
    expect(times(resolved, 'Resolved')).toBeGreaterThan(times(closed, 'Resolved'))
    expect(ticketIds(await open({ status: 'WAITING_CUSTOMER' }))).toEqual([WAITING_B])
  })

  it('searches by subject, merchant and the short number shown to staff, and keeps the filter in the page links', async () => {
    expect(ticketIds(await open({ q: 'logo UPLOAD' }))).toEqual([RESOLVED_A])
    expect(ticketIds(await open({ q: 'beta kettle' }))).toEqual([WAITING_B, CLOSED_B])
    expect(ticketIds(await open({ q: 'TKT-c4000002' }))).toEqual([CLOSED_B])
    expect(ticketIds(await open({ q: 'beta kettle', status: 'CLOSED' }))).toEqual([CLOSED_B])
    expect(ticketIds(await open({ q: 'no such ticket' }))).toEqual([])

    const next = /href="(\/tickets\?[^"]*page=2[^"]*)"/.exec(await open({ q: 'Routine', status: 'OPEN' }))?.[1]?.replaceAll('&amp;', '&') ?? ''
    const params = new URLSearchParams(next.split('?')[1])
    expect([params.get('q'), params.get('status')]).toEqual(['Routine', 'OPEN'])
  })

  it('shows the list in Chinese', async () => {
    localeState.value = 'zh-CN'
    const html = await open({ status: 'CLOSED' })
    expect(html).toContain('已关闭')
    expect(ticketIds(html)).toEqual([CLOSED_B])
  })

  it('sends a signed-out visitor to sign in and shows no ticket', async () => {
    jar.clear()
    await expect(open()).rejects.toThrow(/^NEXT_REDIRECT:\/login\?next=%2Ftickets/)
  })

  it('a session restricted to one merchant never sees another merchant', async () => {
    const env = {
      NODE_ENV: 'production',
      OPS_QA_READONLY_SESSION_ENABLED: '1',
      OPS_QA_READONLY_EMAIL: 'qa@platform.example',
      OPS_QA_READONLY_TENANT_IDS: TENANT_B,
      ACCESS_GATE_PASSWORD: randomBytes(16).toString('hex'),
    }
    const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    try {
      const sessionId = await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const res = await tx.query<{ id: string }>(
          `INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
           VALUES ($1, 'OPS', sha256(gen_random_uuid()::text::bytea), 'EMAIL_CODE', now(), now() + interval '15 minutes', now() + interval '15 minutes') RETURNING id::text AS id`,
          [QA_ID],
        )
        return res.rows[0]?.id
      })
      await sessionFor(QA_ID, 'qa@platform.example', { role: 'OPS_READONLY', staffRole: 'REVIEWER', sessionId, qaTenantIds: [TENANT_B] })
      expect(ticketIds(await open())).toEqual([WAITING_B, CLOSED_B])
      expect(ticketIds(await open({ q: 'logo upload' }))).toEqual([])
    } finally {
      for (const [key, value] of Object.entries(before)) vi.stubEnv(key, value)
    }
  })
})
