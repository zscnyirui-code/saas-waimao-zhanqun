// @vitest-environment node
// B7-01: "the pack supplies seeds, the merchant can add and change" standard translations, on /content/glossary.
// Real page body and real route handlers over PGlite; only the session, locale and connection are fixtures.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { POST as changeLock, GET as listLocked } from '@/app/api/glossary/do-not-translate/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getRequestConfig: (fn: unknown) => fn, getLocale: async () => 'en' }))

const origin = 'https://merchant.example.test'
const endpoint = '/api/glossary/terms'
const pair = { sourceLocale: 'zh-CN', targetLocale: 'en' }
const query = `?${new URLSearchParams(pair)}`

let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(t.appDriver, 'admin'))
}, 120_000)
afterAll(async () => t?.close())
afterEach(() => vi.unstubAllGlobals())

type Handler = (request: Request) => Promise<Response>
async function terms(method: 'GET' | 'POST', init: { query?: string; body?: unknown; origin?: string } = {}): Promise<Response> {
  const file = fileURLToPath(new URL('../src/app/api/glossary/terms/route.ts', import.meta.url))
  if (!existsSync(file)) throw new Error('B7-01: there is no /api/glossary/terms route, so a merchant cannot read or write standard terms')
  const route = (await import(/* @vite-ignore */ file)) as Partial<Record<'GET' | 'POST', Handler>>
  const handler = route[method]
  if (!handler) throw new Error(`Missing ${method} ${endpoint}`)
  return handler(
    new Request(origin + endpoint + (init.query ?? ''), {
      method,
      ...(method === 'POST' ? { headers: { origin: init.origin ?? origin, 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
    }),
  )
}

async function workspace() {
  const tenantId = randomUUID()
  const users = { EDITOR: randomUUID(), VIEWER: randomUUID(), SALES: randomUUID() }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId, tenantId],
    )
    for (const [role, id] of Object.entries(users)) {
      await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [id, `${id}@example.test`, role])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, id, role])
    }
    // One term as the industry pack seeds it, one locked word that is not a translation.
    await tx.query(
      `INSERT INTO glossary_term(tenant_id,source_locale,source_term,locale,target,do_not_translate,origin)
       VALUES ($1,'zh-CN','色温','en','Colour temperature',false,'PACK_SEED'), ($1,'zh-CN','曜石 AX-72','en','曜石 AX-72',true,'MERCHANT')`,
      [tenantId],
    )
  })
  const signIn = (role: keyof typeof users) => session.mockResolvedValue({ tenantId, userId: users[role] })
  const stored = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = await tx.query<{ source_term: string; target: string; do_not_translate: boolean; origin: string }>(
        'SELECT source_term,target,do_not_translate,origin FROM glossary_term WHERE tenant_id=$1 ORDER BY source_term COLLATE "C"',
        [tenantId],
      )
      const audits = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND action='glossary.upsert_term'", [tenantId])
      return { rows: rows.rows, audits: audits.rows[0]?.n }
    })
  return { tenantId, users, signIn, stored }
}

it('an editor sees the seeded standard terms on the glossary page, adds one, changes one, and finds both after reopening', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const own = await workspace()
  own.signIn('EDITOR')
  const env = await setup({ happyDOM: { url: `${origin}/content/glossary` } })
  try {
    const dom = env.getVmContext() as unknown as Window & typeof globalThis
    for (const [key, value] of Object.entries({ window: dom, document: dom.document, self: dom, location: dom.location, IS_REACT_ACT_ENVIRONMENT: true })) {
      vi.stubGlobal(key, value)
    }
    let open = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), origin)
        const method = (init?.method ?? 'GET').toUpperCase()
        open += 1
        try {
          if (url.pathname === endpoint) {
            return await terms(method as 'GET' | 'POST', { query: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined })
          }
          if (url.pathname !== '/api/glossary/do-not-translate') throw new Error(`Unexpected request ${url.pathname}`)
          const request = new Request(url, {
            method,
            headers: { origin, 'content-type': 'application/json' },
            ...(init?.body ? { body: String(init.body) } : {}),
          })
          return await (method === 'GET' ? listLocked(request) : changeLock(request))
        } finally {
          open -= 1
        }
      }),
    )
    const { createRoot } = await import('react-dom/client')
    const { default: GlossaryPage } = await import('@/app/content/glossary/page')

    async function openPage() {
      const page = (await GlossaryPage()) as ReactElement<{ children: ReactNode }>
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, page.props.children)))
      // Quiet for several checks in a row, so a re-read that follows a save is waited for too.
      const settle = () =>
        act(async () => {
          let quiet = 0
          await vi.waitFor(
            () => {
              quiet = open === 0 ? quiet + 1 : 0
              expect(quiet).toBeGreaterThan(5)
            },
            { timeout: 5000, interval: 20 },
          )
        })
      await settle()
      const section = host.querySelector<HTMLElement>('[data-section="standard-terms"]')
      if (!section) throw new Error('B7-01: /content/glossary has no standard-terms section; only do-not-translate words can be managed')
      const rows = () => Array.from(section.querySelectorAll('[data-standard-term-list] > li'), (row) => row.textContent ?? '')
      async function save(sourceTerm: string, target: string) {
        const form = section?.querySelector<HTMLFormElement>('form[data-glossary-form="standard-term"]')
        if (!form) throw new Error('Missing the standard term form')
        for (const [name, value] of [
          ['sourceTerm', sourceTerm],
          ['target', target],
        ] as const) {
          const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)
          if (!input) throw new Error(`Missing input ${name}`)
          await act(async () => {
            Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(input, value)
            input.dispatchEvent(new dom.Event('input', { bubbles: true }))
          })
        }
        await act(async () => {
          form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
        })
        await settle()
      }
      const close = async () => {
        await act(async () => root.unmount())
        host.remove()
      }
      return { rows, save, close }
    }
    const has = (rows: readonly string[], source: string, target: string) => rows.filter((row) => row.includes(source) && row.includes(target)).length

    const first = await openPage()
    expect(first.rows()).toHaveLength(1)
    expect(has(first.rows(), '色温', 'Colour temperature')).toBe(1)
    await first.save('显色指数', 'Color rendering index (CRI)')
    expect(has(first.rows(), '显色指数', 'Color rendering index (CRI)')).toBe(1)
    await first.save('色温', 'Color temperature (CCT)')
    expect(has(first.rows(), '色温', 'Color temperature (CCT)')).toBe(1)
    expect(first.rows()).toHaveLength(2)
    await first.close()

    const again = await openPage()
    expect(again.rows()).toHaveLength(2)
    expect(has(again.rows(), '色温', 'Color temperature (CCT)')).toBe(1)
    expect(has(again.rows(), '显色指数', 'Color rendering index (CRI)')).toBe(1)
    await again.close()
    expect((await own.stored()).rows).toEqual([
      { source_term: '显色指数', target: 'Color rendering index (CRI)', do_not_translate: false, origin: 'MERCHANT' },
      { source_term: '曜石 AX-72', target: '曜石 AX-72', do_not_translate: true, origin: 'MERCHANT' },
      { source_term: '色温', target: 'Color temperature (CCT)', do_not_translate: false, origin: 'MERCHANT' },
    ])
  } finally {
    await env.teardown()
  }
}, 60_000)

it('replaying a save writes once, and one company never reads or changes the terms of another', async () => {
  const other = await workspace()
  const own = await workspace()
  const untouched = await other.stored()
  own.signIn('EDITOR')
  const body = { ...pair, sourceTerm: '色温', target: 'Color temperature (CCT)' }
  const first = await terms('POST', { body })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ changed: true })
  const replay = await terms('POST', { body })
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual({ changed: false })
  const saved = await own.stored()
  expect(saved.audits).toBe(1)
  expect(saved.rows).toHaveLength(2)
  expect(await other.stored()).toEqual(untouched)

  const read = async () => {
    const response = await terms('GET', { query })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toMatch(/no-store/)
    return JSON.stringify(await response.json())
  }
  const mine = await read()
  expect(mine).toContain('Color temperature (CCT)')
  expect(mine).not.toContain('曜石 AX-72')
  other.signIn('EDITOR')
  const theirs = await read()
  expect(theirs).toContain('Colour temperature')
  expect(theirs).not.toContain('Color temperature (CCT)')
})

it('refuses a signed-out visitor, a viewer who saves, a role without fact access, another origin, and equal languages', async () => {
  const own = await workspace()
  const before = await own.stored()
  const body = { ...pair, sourceTerm: '光束角', target: 'Beam angle' }
  session.mockResolvedValue(null)
  expect((await terms('GET', { query })).status).toBe(401)
  expect((await terms('POST', { body })).status).toBe(401)
  own.signIn('VIEWER')
  expect((await terms('GET', { query })).status).toBe(200)
  const viewer = await terms('POST', { body })
  expect(viewer.status).toBe(403)
  expect(await viewer.json()).toMatchObject({ code: 'forbidden' })
  own.signIn('SALES')
  expect((await terms('GET', { query })).status).toBe(403)
  own.signIn('EDITOR')
  expect((await terms('POST', { body, origin: 'https://elsewhere.example.test' })).status).toBe(403)
  for (const wrong of [
    { ...body, targetLocale: 'zh-CN' },
    { ...body, target: '  ' },
    { ...body, tenantId: own.tenantId },
  ]) {
    const response = await terms('POST', { body: wrong })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'invalid_input' })
  }
  expect(await own.stored()).toEqual(before)
})
