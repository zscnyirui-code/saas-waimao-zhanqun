// @vitest-environment happy-dom
// The stop switch of the operations console knows every trade a shop can sign up with: staff find each by its name, stop
// and resume it, and what every automated action asks (app_automation_paused_by) then says so for the shops of that trade
// and for no other. Real route handlers, migrations and database roles; the real page on what the route answers.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { onPlatform, SAYS, TEN } from '../../admin/tests/w2-industry-kit.ts'

const { dbMock, jar } = vi.hoisted(() => ({ dbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => (jar.has(key) ? { name: key, value: jar.get(key) } : undefined) }),
  headers: async () => new Headers(),
}))

import { POST as pauseRoute } from '@/app/api/ops/automation/pause/route'
import { POST as executeRoute } from '@/app/api/ops/automation/resume/[id]/execute/route'
import { POST as resumeRoute } from '@/app/api/ops/automation/resume/route'
import { GET as snapshotRoute } from '@/app/api/ops/automation/route'
import { filterTenantsForDisplay, parseAutomationControlSnapshotPayload, toShortEntityRef } from '@/app/automation-control/automation-control-model'
import { AutomationControlWorkbench } from '@/app/automation-control/automation-control-workbench'
import { OPS_SESSION_COOKIE, signOpsSession } from '@/server/staff-session'

const ORIGIN = 'https://ops.neutral-host.test'
const SIGNING = 'w2-industry-automation-stop-signing-2027'
const OPERATOR = { id: randomUUID(), email: 'operator@platform.example' }
/** The codes of the console before the ten trades, with the packs each has always stood for */
const OLD_TARGETS = [
  ['lighting', ['lighting']],
  ['appliances', ['small_appliance', 'appliance', 'appliances']],
  ['hardware', ['hardware']],
  ['machinery', ['machinery']],
] as const
const OTHER_PACKS = ['hardware', 'appliance', 'appliances', 'toys_and_games'] as const
const LOCALES = [
  ['en', 0],
  ['zh-CN', 1],
] as const

/** Small appliances may keep the console's old code */
const packOf = (target: string) => (target === 'appliances' ? 'small_appliance' : target)
const targetOf = (trade: string) => (trade === 'small_appliance' ? 'appliances' : trade)

let tdb: TestDb
/** pack code, or "none", to the shop of that trade */
const shops = new Map<string, string>()
const idOf = (pack: string) => shops.get(pack) as string
const { sql } = onPlatform(() => tdb)

/** The browser environment drops an origin given at construction, so it is set afterwards */
function request(body: unknown): Request {
  const made = new Request(`${ORIGIN}/api`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  made.headers.set('origin', ORIGIN)
  return made
}
const post = (route: typeof pauseRoute, body: unknown): Promise<Response> => route(request(body))
const pauseBody = (target: string) => ({
  scope: 'INDUSTRY',
  targetIdentifier: target,
  reason: 'Channel incident in this trade',
  idempotencyKey: `idem-pause-${randomUUID()}`,
  pausedRemainingSlots: 0,
})
/** The trades and other packs whose shops may not act on their own right now */
async function stopped(): Promise<string[]> {
  const rows = await sql<{ id: string }>("SELECT id::text FROM tenant WHERE app_automation_paused_by(id, 'social.post') = 'PLATFORM'")
  const ids = new Set(rows.map((r) => r.id))
  return [...shops].flatMap(([pack, id]) => (ids.has(id) ? [pack] : [])).sort()
}
async function snapshot() {
  const res = await snapshotRoute()
  expect(res.status).toBe(200)
  const parsed = parseAutomationControlSnapshotPayload(await res.json())
  if (!parsed.ok) throw new Error('the page cannot read the answer')
  return parsed.snapshot
}
const writes = async () =>
  (await sql<{ n: number }>('SELECT ((SELECT count(*) FROM staff_action) + (SELECT count(*) FROM platform_automation_switch))::int AS n'))[0]?.n

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', SIGNING)
  tdb = await createTestDb()
  dbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await sql('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $2, now())', [OPERATOR.id, OPERATOR.email])
  await sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')", [OPERATOR.id])
  for (const code of OTHER_PACKS) {
    await sql(`INSERT INTO industry_pack (code, names) VALUES ($1, '{"en":"Other","zh-CN":"其他"}') ON CONFLICT (code) DO NOTHING`, [code])
    await sql(
      `INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
       SELECT id, '1.0', 'PUBLISHED', '{"en":"First","zh-CN":"初始"}', now() FROM industry_pack WHERE code = $1 ON CONFLICT (pack_id, version) DO NOTHING`,
      [code],
    )
  }
  for (const [n, pack] of [...TEN, ...OTHER_PACKS, 'none'].entries()) {
    const id = randomUUID()
    shops.set(pack, id)
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', $3, $4, $5)`,
      pack === 'none' ? [id, `shop-${n}`, null, null, 'ONBOARDING'] : [id, `shop-${n}`, pack, '1.0', 'ACTIVE'],
    )
  }
}, 180_000)
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})
beforeEach(async () => {
  const iat = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: OPERATOR.id, email: OPERATOR.email, role: 'OPERATIONS', mfaVerified: true, iat, exp: iat + 600 }, SIGNING),
  )
  await sql('UPDATE platform_automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
  await sql('UPDATE automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
})

describe('stopping one trade', () => {
  it.each(TEN)('%s: stops the shops of that trade and no others, and the console shows it', async (trade) => {
    const res = await post(pauseRoute, pauseBody(targetOf(trade)))
    expect(res.status, await res.clone().text()).toBe(200)
    // the old code of small appliances also stands for two older pack codes
    const stops = trade === 'small_appliance' ? ['appliance', 'appliances', 'small_appliance'] : [trade]
    expect(await stopped()).toEqual(stops)
    const { tenants, pauseReceipts } = await snapshot()
    expect(
      tenants
        .filter((t) => t.automationPaused)
        .map((t) => t.shortRef)
        .sort(),
    ).toEqual(stops.map((pack) => toShortEntityRef(idOf(pack), 'TNT')).sort())
    expect(pauseReceipts[0]).toMatchObject({ scope: 'INDUSTRY', targetIdentifier: targetOf(trade), affectedTenantCount: stops.length })
  })

  it('sent twice, it is one stop and one record', async () => {
    const body = pauseBody('furniture')
    for (let n = 0; n < 2; n++) expect((await post(pauseRoute, body)).status).toBe(200)
    expect(await stopped()).toEqual(['furniture'])
    expect(await sql('SELECT 1 FROM staff_action WHERE idempotency_key = $1', [body.idempotencyKey])).toHaveLength(1)
    expect(await sql("SELECT 1 FROM platform_automation_switch WHERE scope_key = 'furniture' AND resumed_at IS NULL")).toHaveLength(1)
  })

  it.each(OLD_TARGETS)('the old target %s still stops %j (guard)', async (target, packs) => {
    expect((await post(pauseRoute, pauseBody(target))).status).toBe(200)
    expect(await stopped()).toEqual([...packs].sort())
  })

  it.each(['toys_and_games', 'chemicals', 'Lighting', 'constructor', '__proto__', 'toString', ''])('refuses "%s", and writes nothing', async (target) => {
    const before = await writes()
    const res = await post(pauseRoute, pauseBody(target))
    expect([res.status, (await res.json()).code]).toEqual([400, 'invalid_input'])
    expect(await writes()).toBe(before)
    expect(await stopped()).toEqual([])
  })
})

describe('resuming', () => {
  it('lifts the stop of each trade by itself, and the others stay stopped', async () => {
    for (const trade of TEN) expect((await post(pauseRoute, pauseBody(targetOf(trade)))).status, trade).toBe(200)
    const all = [...TEN, 'appliance', 'appliances'].sort()
    expect(await stopped()).toEqual(all)

    const due = Date.now() + 2_500
    const keys = new Map<string, string>()
    for (const trade of TEN) {
      const members = trade === 'small_appliance' ? ['small_appliance', 'appliance', 'appliances'] : [trade]
      const refs = members.map((pack) => toShortEntityRef(idOf(pack), 'TNT'))
      // no UUID in it: the page shows those shortened, and the key is looked up on the page
      const key = `idem-resume-of-${trade}`
      const res = await post(resumeRoute, {
        reviewMode: 'DELAYED',
        scope: 'INDUSTRY',
        targetIdentifier: targetOf(trade),
        effectiveAt: new Date(due).toISOString(),
        reason: 'The channel is stable again',
        idempotencyKey: key,
        eligibleTenantRefs: refs,
        tenantSlotAllocations: refs.map((tenantRef) => ({ tenantRef, remainingActiveSlots: 0 })),
        totalRemainingActiveSlots: 0,
      })
      expect(res.status, `${trade} ${await res.clone().text()}`).toBe(200)
      keys.set(trade, key)
    }
    expect(await stopped()).toEqual(all)
    await new Promise((done) => setTimeout(done, Math.max(0, due - Date.now()) + 50))

    let left = all
    for (const trade of TEN) {
      const id = (await snapshot()).delayedResumes.find((r) => r.idempotencyKey === keys.get(trade))?.actionRef ?? 'none'
      const res = await executeRoute(request({}), { params: Promise.resolve({ id }) })
      expect(res.status, trade).toBe(200)
      left = left.filter((pack) => pack !== trade && !(trade === 'small_appliance' && pack.startsWith('appliance')))
      expect(await stopped(), trade).toEqual(left)
    }
    expect(left).toEqual([])
  }, 60_000)
})

describe('the page', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async () => snapshotRoute())
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function open(locale: 'en' | 'zh-CN') {
    await act(async () =>
      root.render(
        h(AutomationControlWorkbench, { locale, currentStaffId: OPERATOR.id, currentStaffRole: 'OPERATIONS', live: true, viewportMode: 'desktop' } as never),
      ),
    )
    for (let n = 0; n < 40 && !host.querySelector('tbody tr'); n++) await act(async () => new Promise((done) => setTimeout(done, 25)))
  }
  const choices = (name: string) => [...host.querySelectorAll<HTMLOptionElement>(`select[name="${name}"] option`)].filter((o) => o.value && o.value !== 'ALL')
  /** What the column "industry" says of a shop */
  const tradeOf = (pack: string) => {
    const ref = toShortEntityRef(idOf(pack), 'TNT')
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find((tr) => tr.textContent?.includes(ref))
    const heads = [...(row?.closest('table')?.querySelectorAll('thead th') ?? [])]
    const cell = row?.children[heads.findIndex((th) => /industry|行业/i.test(th.textContent ?? ''))]
    if (!cell) throw new Error(`no trade shown for ${pack}`)
    return cell.textContent ?? ''
  }

  it.each(LOCALES)('offers every trade once, by its own name, to filter, to stop and to resume (%s)', async (locale, at) => {
    await open(locale)
    for (const name of ['pauseScope', 'resumeScope'])
      await act(async () => host.querySelector<HTMLInputElement>(`input[name="${name}"][value="INDUSTRY"]`)?.click())
    for (const select of ['industry', 'pauseTargetKey', 'resumeTargetKey']) {
      const options = choices(select)
      const offered = options.map((o) => packOf(o.value))
      expect(offered.filter((code) => (TEN as readonly string[]).includes(code)).sort(), select).toEqual(TEN)
      for (const code of TEN) expect(options[offered.indexOf(code)]?.textContent, `${select} ${code}`).toMatch(SAYS[code]?.[at] as RegExp)
      expect(new Set(options.map((o) => o.textContent)).size, `${select}: no two with the same name`).toBe(options.length)
      if (locale === 'en') expect(options.map((o) => o.textContent).join()).not.toMatch(/\p{Script=Han}/u)
    }
  })

  it.each(LOCALES)('names the trade of every shop in the list (%s)', async (locale, at) => {
    await open(locale)
    for (const code of TEN) expect(tradeOf(code), code).toMatch(SAYS[code]?.[at] as RegExp)
  })

  it.each(LOCALES)('calls a trade it does not know unknown, not lighting or any other (%s)', async (locale, at) => {
    await open(locale)
    const shown = tradeOf('toys_and_games')
    expect(shown).toMatch(locale === 'en' ? /unknown/i : /未知/)
    for (const code of TEN) expect(shown, code).not.toMatch(SAYS[code]?.[at] as RegExp)
    // a shop that has not chosen yet is in no trade either
    for (const code of TEN) expect(tradeOf('none'), code).not.toMatch(SAYS[code]?.[at] as RegExp)
  })

  it('leaves shops of an unknown trade out of the list for lighting', async () => {
    const { tenants } = await snapshot()
    expect(filterTenantsForDisplay(tenants, { industry: 'lighting', keyword: '' }).map((t) => t.shortRef)).toEqual([toShortEntityRef(idOf('lighting'), 'TNT')])
  })
})
