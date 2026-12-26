// A page locked by another editor, or a role that cannot edit, gets no model call and no charge. Real server action, handlers, migrations and `admin` database entry; only the model provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as ledger } from '@/app/api/merchant/wallet/usage/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { createHomeDraft } from '@/server/pages'

describe('the editor AI respects the page edit lock', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let calls = 0
  let pageId = ''
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const balance = async (name: string) =>
    Number((await sql<{ b: string }>('SELECT available_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people[name]?.tenantId]))[0]?.b ?? 0)
  const statement = async (name: string) => {
    who.session = people[name] ?? null
    return (await (await ledger(new Request('https://admin.test/api/merchant/wallet/usage'))).json()) as { items: { deductedMicros: string }[] }
  }
  // What the ops console's compensation grant writes
  const grant = async (name: string, micros: number, key: string) => {
    const tenantId = people[name]?.tenantId
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD') ON CONFLICT DO NOTHING", [tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', $2::bigint, 'launch credit', $3::uuid, $4)",
      [tenantId, micros, staffId, key],
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async () => {
      calls++
      const content = JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug, role] of [
      ['boss', 'acme', 'OWNER'],
      ['viewer', 'acme', 'VIEWER'],
      ['mate', 'acme', 'ADMIN'],
      ['other', 'other', 'OWNER'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      const tenantId = (await sql<{ id: string }>('SELECT id::text AS id FROM tenant WHERE slug = $1', [slug]))[0]?.id ?? ''
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
      people[name] = { tenantId, userId }
    }
    const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')", [])
    const endpoint = await id(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
      [],
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    const db = createEntryDb(tdb.appDriver, 'admin')
    const boss = people.boss as { tenantId: string; userId: string }
    const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']::text[])", [boss.tenantId])
    pageId = (await createHomeDraft(db, boss, siteId, 'en', demoHomePage('en'))).pageId
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const propose = async (name: string, id?: string) => {
    who.session = people[name] ?? null
    const before = calls
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en', ...(id ? [id] : []))
    return { res, called: calls - before }
  }
  const lock = async (name: string, seconds: number) => {
    await sql('DELETE FROM edit_lock WHERE page_id = $1::uuid', [pageId])
    await sql(
      "INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at) VALUES ($1::uuid, $2::uuid, $3::uuid, now() - interval '1 hour', now() + make_interval(secs => $4))",
      [people[name]?.tenantId, pageId, people[name]?.userId, seconds],
    )
  }
  const holds = async () => (await sql<{ n: string }>('SELECT count(*)::text AS n FROM hold'))[0]?.n

  it('refuses without a call, hold or charge while another user holds the lock', async () => {
    await grant('boss', 1_000_000, 'g-1')
    await lock('mate', 120)
    for (const id of [pageId, undefined]) {
      const { res, called } = await propose('boss', id)
      expect(res).toEqual({ ok: false, issues: [expect.stringContaining('mate@x.test')] })
      expect(called).toBe(0)
    }
    expect(await holds()).toBe('0')
    expect(await balance('boss')).toBe(1_000_000)
    expect((await statement('boss')).items).toEqual([])
  })

  it('proposes and charges with the own lock, and with a lock that has expired', async () => {
    for (const [holder, seconds] of [
      ['boss', 120],
      ['mate', -1],
    ] as const) {
      await lock(holder, seconds)
      const { res, called } = await propose('boss', pageId)
      expect(res).toMatchObject({ ok: true, mode: 'gateway' })
      expect(called).toBe(1)
    }
    expect(await balance('boss')).toBe(1_000_000 - 5200)
  })

  it('gives a viewer no call and no charge', async () => {
    const before = await balance('boss')
    const { res, called } = await propose('viewer', pageId)
    expect(res).toMatchObject({ ok: true, fallbackReason: 'read_only' })
    expect(called).toBe(0)
    expect(await balance('boss')).toBe(before)
  })
})
