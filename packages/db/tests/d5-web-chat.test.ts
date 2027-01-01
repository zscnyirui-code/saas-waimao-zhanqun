// D5 website chat (migration 1392): the buyer only reaches their own conversation, and only inside the tenant of the host.
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

let tdb: TestDb
const tenants = [randomUUID(), randomUUID()] as const
const owners = [randomUUID(), randomUUID()] as const
const sales = randomUUID()
const viewer = randomUUID()
const key = createHash('sha256').update('visitor-one').digest('hex')

const seed = (sql: string, params: unknown[]) => as('app_platform', tenants[0], null, sql, params)

beforeAll(async () => {
  tdb = await createTestDb()
  for (const [i, tenant] of tenants.entries()) {
    await seed(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, $2, 'Chat Co', 'Chat Co', 'CN')`, [tenant, `chat-${i}`])
    await seed(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2::text)`, [owners[i], `owner-${i}@chat.test`])
    await seed(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, owners[i]])
  }
  for (const [user, role] of [
    [sales, 'SALES'],
    [viewer, 'VIEWER'],
  ]) {
    await seed(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2::text)`, [user, `${role}@chat.test`])
    await seed(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenants[0], user, role])
  }
})
afterAll(async () => {
  await tdb?.close()
})

async function as<T>(role: 'app_public' | 'app_user' | 'app_platform', tenant: string, user: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await tdb.admin.query('BEGIN')
  try {
    await tdb.admin.query(`SET LOCAL ROLE ${role}`)
    await tdb.admin.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenant, user ?? ''])
    const res = await tdb.admin.query(sql, params)
    await tdb.admin.query('COMMIT')
    return res.rows as T[]
  } catch (error) {
    await tdb.admin.query('ROLLBACK')
    throw error
  }
}

const say = async (tenant: string, visitorKey = key) =>
  (
    await as<{ outcome: string }>('app_public', tenant, null, `SELECT d5_chat_visitor_say(NULL, $1, 'MOQ?', 'auto', 'I am an AI', 'en') AS outcome`, [
      visitorKey,
    ])
  )[0]?.outcome
const history = (tenant: string) => as<{ sender_type: string; body: string }>('app_public', tenant, null, 'SELECT * FROM d5_chat_visitor_history($1)', [key])
const toggle = (user: string, on: boolean) => as('app_user', tenants[0], user, 'SELECT d5_set_web_chat($1)', [on])

it('stores nothing until the merchant turns chat on, then keeps it inside that tenant', async () => {
  expect(await say(tenants[0])).toBe('OFF')
  await expect(toggle(sales, true)).rejects.toThrow()
  await expect(toggle(viewer, true)).rejects.toThrow()
  await toggle(owners[0], true)

  expect(await say(tenants[0])).toBe('AI')
  expect((await history(tenants[0])).map((m) => m.sender_type)).toEqual(['BUYER', 'AI'])
  // the same key on another tenant's site reaches nothing
  expect(await history(tenants[1])).toEqual([])
  expect(await say(tenants[1])).toBe('OFF')
  expect(await as('app_user', tenants[1], owners[1], 'SELECT id FROM conversation')).toEqual([])
  expect(await as('app_user', tenants[1], owners[1], 'SELECT id FROM message')).toEqual([])
  // the buyer role has no table access of its own
  await expect(as('app_public', tenants[0], null, 'SELECT body FROM message')).rejects.toThrow()

  await as('app_user', tenants[0], owners[0], `UPDATE conversation SET handled_by = 'HUMAN'`)
  expect(await say(tenants[0])).toBe('HUMAN')
  expect((await history(tenants[0])).map((m) => m.sender_type)).toEqual(['BUYER', 'AI', 'BUYER'])

  for (let i = 0; i < 18; i += 1) await say(tenants[0])
  expect(await say(tenants[0])).toBe('LIMIT')

  await toggle(owners[0], false)
  expect(await say(tenants[0])).toBe('OFF')
  await toggle(owners[0], true)
  expect(await say(tenants[0], createHash('sha256').update('visitor-two').digest('hex'))).toBe('AI')
})

it('Chatwoot-provisioned row: buyer edge reads widget token only via RPC, and the merchant switch flips web_chat_enabled without disconnecting the inbox', async () => {
  const tenant = tenants[1]
  const owner = owners[1]
  // Platform provisions the tenant like the single-tenant rollout: PENDING row, then ACTIVE with the real
  // Chatwoot inbox id and website token (public identifier, test value only).
  const rows = await as<{ id: string }>(
    'app_platform',
    tenant,
    null,
    `INSERT INTO channel_account (tenant_id, channel, label) VALUES ($1, 'WEB_CHAT', 'Website chat') RETURNING id`,
    [tenant],
  )
  await as(
    'app_platform',
    tenant,
    null,
    `UPDATE channel_account SET hub_inbox_id = '1', chatwoot_website_token = 'test-website-token', status = 'ACTIVE' WHERE id = $1`,
    [rows[0]?.id],
  )
  const state = async () =>
    (
      await as<{ status: string; hub_inbox_id: string; web_chat_enabled: boolean }>(
        'app_platform',
        tenant,
        null,
        `SELECT status, hub_inbox_id, web_chat_enabled FROM channel_account WHERE tenant_id = $1 AND channel = 'WEB_CHAT'`,
        [tenant],
      )
    )[0]

  // Buyer edge reads only its own tenant widget token via narrow RPC; direct channel_account access is forbidden.
  expect(await as<{ token: string | null }>('app_public', tenant, null, 'SELECT d5_chatwoot_widget_token() AS token')).toEqual([
    { token: 'test-website-token' },
  ])
  expect(await as<{ token: string | null }>('app_public', tenants[0], null, 'SELECT d5_chatwoot_widget_token() AS token')).toEqual([{ token: null }])
  await expect(as('app_public', tenant, null, 'SELECT chatwoot_website_token FROM channel_account')).rejects.toThrow(/permission denied/i)

  await as('app_user', tenant, owner, 'SELECT d5_set_web_chat($1)', [false])
  expect(await state()).toEqual({ status: 'ACTIVE', hub_inbox_id: '1', web_chat_enabled: false })
  expect(await as<{ token: string | null }>('app_public', tenant, null, 'SELECT d5_chatwoot_widget_token() AS token')).toEqual([{ token: null }])
  expect(await say(tenant, createHash('sha256').update('visitor-chatwoot').digest('hex'))).toBe('OFF')

  await as('app_user', tenant, owner, 'SELECT d5_set_web_chat($1)', [true])
  expect(await state()).toEqual({ status: 'ACTIVE', hub_inbox_id: '1', web_chat_enabled: true })
  expect(await as<{ token: string | null }>('app_public', tenant, null, 'SELECT d5_chatwoot_widget_token() AS token')).toEqual([
    { token: 'test-website-token' },
  ])
})
