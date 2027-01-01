// The Chatwoot connection on a database that is already in use. Servers have run 1450, 1451 and 1452, and the migrator
// refuses a number that is not above the last applied one, so the migration has to be 1453. The database is filled at 1452
// with website chats in every state and with other channels, then upgraded: no stored row changes, chats go on as before,
// and only a chat that is connected to a real inbox gets the new switch and the widget token.
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations, type MigrationFile, migrateUp, migrationStatus } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const MIGRATION = '1453_d5_chatwoot_connection.sql'
/** The repository as it is when 1453 is the newest: later migrations have upgrade tests of their own */
const upTo1453 = (): MigrationFile[] => loadMigrations().filter((f) => f.name < '1454')
/** What the servers have run. The connection is left out by name, whatever its number: none of them has it */
const onServers = (): MigrationFile[] => loadMigrations().filter((f) => f.name < '1453' && !f.name.endsWith('_d5_chatwoot_connection.sql'))

type Role = 'OWNER' | 'SALES' | 'VIEWER'
interface Shop {
  tenantId: string
  siteId: string
  users: Record<Role, string>
}
interface ChatRow {
  id: string
  status: string
  hub_inbox_id: string | null
  token: string | null
  web_chat_enabled: boolean
  disconnected: boolean
}

let tdb: TestDb
let shops = 0

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const member = async <T extends Record<string, unknown>>(shop: Shop, sql: string, params: unknown[] = [], role: Role = 'OWNER') =>
  tdb.db.asTenant({ tenantId: shop.tenantId, userId: shop.users[role], actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)
const visitor = async <T extends Record<string, unknown>>(shop: Shop, sql: string, params: unknown[] = []) =>
  tdb.db.asPublic({ tenantId: shop.tenantId }, async (tx) => (await tx.query<T>(sql, params)).rows)

async function openShop(): Promise<Shop> {
  const shop: Shop = { tenantId: randomUUID(), siteId: randomUUID(), users: { OWNER: randomUUID(), SALES: randomUUID(), VIEWER: randomUUID() } }
  const slug = `chat-upgrade-${++shops}`
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'U', 'U', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  for (const [role, id] of Object.entries(shop.users)) {
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'U')", [id, `${role.toLowerCase()}@${slug}.test`])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [shop.tenantId, id, role])
  }
  await platform('INSERT INTO site (id, tenant_id) VALUES ($1, $2)', [shop.siteId, shop.tenantId])
  return shop
}

const keyOf = (name: string) => createHash('sha256').update(name).digest('hex')
const say = async (shop: Shop, who: string, body = 'MOQ?') =>
  (
    await visitor<{ outcome: string }>(shop, "SELECT d5_chat_visitor_say($1, $2, $3, 'auto', 'I am an AI', 'en') AS outcome", [shop.siteId, keyOf(who), body])
  )[0]?.outcome
const history = async (shop: Shop, who: string) =>
  (await visitor<{ sender_type: string; body: string }>(shop, 'SELECT sender_type, body FROM d5_chat_visitor_history($1)', [keyOf(who)])).map(
    (m) => `${m.sender_type}: ${m.body}`,
  )
const turn = (shop: Shop, on: boolean, role: Role = 'OWNER') => member(shop, 'SELECT d5_set_web_chat($1)', [on], role)
const widgetToken = async (shop: Shop) => (await visitor<{ token: string | null }>(shop, 'SELECT d5_chatwoot_widget_token() AS token'))[0]?.token
/** The website chats of a shop, oldest first */
const chats = (shop: Shop) =>
  platform<ChatRow & Record<string, unknown>>(
    `SELECT id, status, hub_inbox_id, chatwoot_website_token AS token, web_chat_enabled, disconnected_at IS NOT NULL AS disconnected
       FROM channel_account WHERE tenant_id = $1 AND channel = 'WEB_CHAT' ORDER BY created_at, id`,
    [shop.tenantId],
  )
const countOf = async (shop: Shop, table: 'conversation' | 'message') =>
  (await platform<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [shop.tenantId]))[0]?.n

/** A channel the platform connected: stored as waiting, then active with its inbox */
async function connect(shop: Shop, channel: string, inbox: string, address: string | null = null): Promise<string> {
  const id = randomUUID()
  await platform("INSERT INTO channel_account (id, tenant_id, channel, label, address) VALUES ($1, $2, $3, 'Channel', $4)", [
    id,
    shop.tenantId,
    channel,
    address,
  ])
  await platform("UPDATE channel_account SET hub_inbox_id = $2, credentials_enc = '\\x01ff', status = 'ACTIVE' WHERE id = $1", [id, inbox])
  return id
}

/**
 * Every stored row of every table the platform role reads (row security hides the rows from the owner of the tables), without
 * the two new columns. `connection` is what those two hold
 */
async function snapshot() {
  const tables = await platform<{ name: string }>(
    `SELECT relname AS name FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND has_table_privilege('app_platform', oid, 'SELECT') ORDER BY relname`,
  )
  const rows: Record<string, string[]> = {}
  const connection: unknown[] = []
  for (const { name } of tables) {
    if (name === 'schema_migration') continue
    const stored = await platform<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) AS row FROM "${name}" t`)
    rows[name] = stored
      .map(({ row }) => {
        if (name !== 'channel_account') return JSON.stringify(row)
        const { chatwoot_website_token, web_chat_enabled, ...before } = row
        connection.push({ chatwoot_website_token, web_chat_enabled })
        return JSON.stringify(before)
      })
      .sort()
  }
  return { rows, connection }
}

describe('the number of the migration', () => {
  it('is 1453, used once, and nothing is left at 1449', () => {
    const names = loadMigrations().map((f) => f.name)
    expect(names.filter((n) => n.startsWith('1449'))).toEqual([])
    expect(names.filter((n) => n.startsWith('1453'))).toEqual([MIGRATION])
    expect(names.filter((n) => n.endsWith('_d5_chatwoot_connection.sql'))).toEqual([MIGRATION])
  })
})

describe('upgrading a database that is in use', () => {
  let active: Shop // the built-in chat is on
  let off: Shop // the built-in chat was on and is switched off
  let hub: Shop // connected to a real inbox, a person answers
  let hubWithToken: Shop // the same, and gets its widget token after the upgrade
  let channels: Shop // WhatsApp, Telegram and mail, never a website chat
  let latestBefore: string | null
  let before: Awaited<ReturnType<typeof snapshot>>
  let after: Awaited<ReturnType<typeof snapshot>>
  let applied: string[]

  beforeAll(async () => {
    tdb = await createTestDb({ engine: 'pglite', files: onServers(), cache: false })
    latestBefore = (await migrationStatus(tdb.admin, onServers())).latest
    active = await openShop()
    off = await openShop()
    hub = await openShop()
    hubWithToken = await openShop()
    channels = await openShop()

    await turn(active, true)
    await connect(active, 'WHATSAPP', '501', '+60123456789')
    expect(await say(active, 'anna', 'before')).toBe('AI')
    await turn(off, true)
    expect(await say(off, 'ben', 'before')).toBe('AI')
    await turn(off, false)
    await connect(hub, 'WEB_CHAT', '77')
    expect(await say(hub, 'carl', 'before')).toBe('AI')
    await member(hub, "UPDATE conversation SET handled_by = 'HUMAN'")
    await connect(hubWithToken, 'WEB_CHAT', '78')
    expect(await say(hubWithToken, 'dora', 'before')).toBe('AI')

    const whatsapp = await connect(channels, 'WHATSAPP', '502', '+60987654321')
    const telegram = await connect(channels, 'TELEGRAM', '503', 'upgrade_bot')
    await platform("UPDATE channel_account SET status = 'ERROR', last_error = 'token_expired' WHERE id = $1", [telegram])
    await platform("INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ($1, 'EMAIL', 'Mail', 'sales@upgrade.test')", [channels.tenantId])
    const conversation = randomUUID()
    await platform("INSERT INTO conversation (id, tenant_id, channel, channel_account_id, handled_by) VALUES ($1, $2, 'WHATSAPP', $3, 'HUMAN')", [
      conversation,
      channels.tenantId,
      whatsapp,
    ])
    await platform(
      "INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, external_message_id) VALUES ($1, $2, 'BUYER', 'WHATSAPP', 'hi', 'wamid.1')",
      [channels.tenantId, conversation],
    )
    await platform("INSERT INTO conversation (tenant_id, channel, site_id) VALUES ($1, 'WEB_FORM', $2)", [channels.tenantId, channels.siteId])

    before = await snapshot()
    applied = (await migrateUp(tdb.admin, { files: upTo1453() })).applied
    after = await snapshot()
  }, 180_000)
  afterAll(() => tdb?.close())

  it('applies 1453 alone on top of 1452', () => {
    expect(latestBefore).toBe('1452_a1_signup_ten_industries.sql')
    expect(applied).toEqual([MIGRATION])
  })

  it('changes no stored row: chats get no token and stay switched on, and Chatwoot is added to the list of components', () => {
    // active: chat + WhatsApp, off: chat, two connected chats, WhatsApp + Telegram + mail
    expect(before.rows.channel_account).toHaveLength(8)
    expect(before.rows.conversation).toHaveLength(6)
    // four chats of disclosure, question and answer, and one WhatsApp message
    expect(before.rows.message).toHaveLength(13)
    const { oss_component: componentsBefore, ...rowsBefore } = before.rows
    const { oss_component: componentsAfter, ...rowsAfter } = after.rows
    expect(rowsAfter).toEqual(rowsBefore)
    expect(after.connection).toEqual(Array(8).fill({ chatwoot_website_token: null, web_chat_enabled: true }))

    const added = (componentsAfter as string[]).filter((row) => !(componentsBefore as string[]).includes(row))
    expect(componentsAfter).toHaveLength((componentsBefore as string[]).length + 1)
    expect(added.map((row) => JSON.parse(row))).toMatchObject([{ key: 'chatwoot', kind: 'SYSTEM', status: 'ADOPTED', license_spdx: 'MIT' }])
  })

  it('a built-in chat that was on goes on in the same conversation, and off and on again work as before', async () => {
    const whatsapp = () => platform("SELECT to_jsonb(a) AS row FROM channel_account a WHERE tenant_id = $1 AND channel = 'WHATSAPP'", [active.tenantId])
    const otherChannel = await whatsapp()
    const [first] = await chats(active)
    expect(await widgetToken(active)).toBeNull()
    expect(await say(active, 'anna', 'after')).toBe('AI')
    expect(await history(active, 'anna')).toEqual(['BUYER: before', 'AI: auto', 'BUYER: after', 'AI: auto'])
    expect(await countOf(active, 'conversation')).toBe(1)

    // on while it is on makes no second chat
    await turn(active, true)
    expect(await chats(active)).toEqual([first])

    // off disconnects a built-in chat, and doing it twice is the same as once
    await turn(active, false)
    await turn(active, false)
    expect(await chats(active)).toEqual([{ ...first, status: 'DISCONNECTED', disconnected: true }])
    const stored = await countOf(active, 'message')
    expect(await say(active, 'anna', 'while off')).toBe('OFF')
    expect(await say(active, 'new visitor', 'while off')).toBe('OFF')
    expect(await countOf(active, 'message')).toBe(stored)
    expect(await countOf(active, 'conversation')).toBe(1)

    // on opens a new built-in chat, once
    await turn(active, true)
    await turn(active, true)
    const rows = await chats(active)
    expect(rows).toHaveLength(2)
    const live = rows.find((r) => r.id !== first?.id)
    expect(live).toEqual({
      id: live?.id,
      status: 'ACTIVE',
      hub_inbox_id: `builtin:${live?.id}`,
      token: null,
      web_chat_enabled: true,
      disconnected: false,
    })
    expect(await say(active, 'anna', 'again')).toBe('AI')
    expect((await history(active, 'anna')).slice(-2)).toEqual(['BUYER: again', 'AI: auto'])
    expect(await countOf(active, 'conversation')).toBe(1)
    expect(await whatsapp()).toEqual(otherChannel)
  })

  it('a chat that was switched off stays off until the merchant turns it on', async () => {
    const [old] = await chats(off)
    expect(old).toMatchObject({ status: 'DISCONNECTED', web_chat_enabled: true, token: null })
    expect(await say(off, 'ben', 'after')).toBe('OFF')
    expect(await widgetToken(off)).toBeNull()
    expect(await history(off, 'ben')).toEqual(['BUYER: before', 'AI: auto'])

    await turn(off, true)
    const rows = await chats(off)
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual(old)
    expect(rows.filter((r) => r.status === 'ACTIVE')).toHaveLength(1)
    expect(await say(off, 'ben', 'after')).toBe('AI')
    expect(await history(off, 'ben')).toEqual(['BUYER: before', 'AI: auto', 'BUYER: after', 'AI: auto'])
  })

  it('a shop without a website chat stays without one until the merchant turns it on', async () => {
    expect(await say(channels, 'eve')).toBe('OFF')
    await turn(channels, false)
    expect(await chats(channels)).toEqual([])
    await turn(channels, true)
    expect(await chats(channels)).toMatchObject([{ status: 'ACTIVE', web_chat_enabled: true, token: null }])
    expect(await say(channels, 'eve')).toBe('AI')
  })

  it('a chat with a real inbox and no token yet keeps its person, and the switch no longer disconnects it', async () => {
    const [row] = await chats(hub)
    expect(row).toMatchObject({ status: 'ACTIVE', hub_inbox_id: '77', token: null })
    expect(await widgetToken(hub)).toBeNull()
    expect(await say(hub, 'carl', 'after')).toBe('HUMAN')
    expect(await history(hub, 'carl')).toEqual(['BUYER: before', 'AI: auto', 'BUYER: after'])

    await turn(hub, false)
    expect(await chats(hub)).toEqual([{ ...row, web_chat_enabled: false }])
    expect(await say(hub, 'carl', 'while off')).toBe('OFF')
    await turn(hub, true)
    expect(await chats(hub)).toEqual([row])
    expect(await say(hub, 'carl', 'again')).toBe('HUMAN')
    expect(await history(hub, 'carl')).toEqual(['BUYER: before', 'AI: auto', 'BUYER: after', 'BUYER: again'])
  })

  describe('a chat that gets its widget token after the upgrade', () => {
    const TOKEN = 'upgrade-test-token'
    let row: ChatRow

    beforeAll(async () => {
      await platform("UPDATE channel_account SET chatwoot_website_token = $2 WHERE tenant_id = $1 AND channel = 'WEB_CHAT'", [hubWithToken.tenantId, TOKEN])
      row = (await chats(hubWithToken))[0] as ChatRow
      expect(row).toMatchObject({ status: 'ACTIVE', hub_inbox_id: '78', token: TOKEN, web_chat_enabled: true })
    })

    it('off hides it and keeps inbox and token, on brings back the same one, however often it is pressed', async () => {
      expect(await widgetToken(hubWithToken)).toBe(TOKEN)
      await turn(hubWithToken, false)
      await turn(hubWithToken, false)
      expect(await chats(hubWithToken)).toEqual([{ ...row, web_chat_enabled: false }])
      expect(await widgetToken(hubWithToken)).toBeNull()
      const stored = await countOf(hubWithToken, 'message')
      expect(await say(hubWithToken, 'dora', 'while off')).toBe('OFF')
      expect(await countOf(hubWithToken, 'message')).toBe(stored)

      await turn(hubWithToken, true)
      await turn(hubWithToken, true)
      expect(await chats(hubWithToken)).toEqual([row])
      expect(await widgetToken(hubWithToken)).toBe(TOKEN)
      expect(await say(hubWithToken, 'dora', 'after')).toBe('AI')
      expect(await history(hubWithToken, 'dora')).toEqual(['BUYER: before', 'AI: auto', 'BUYER: after', 'AI: auto'])
    })

    it('the token is read through the function alone, and only for the own shop', async () => {
      expect(await widgetToken(hubWithToken)).toBe(TOKEN)
      for (const other of [active, off, hub, channels]) expect(await widgetToken(other)).toBeNull()

      const denied = { code: '42501' }
      await expect(visitor(hubWithToken, 'SELECT chatwoot_website_token FROM channel_account')).rejects.toMatchObject(denied)
      await expect(visitor(hubWithToken, 'SELECT web_chat_enabled FROM channel_account')).rejects.toMatchObject(denied)
      await expect(member(hubWithToken, 'SELECT chatwoot_website_token FROM channel_account')).rejects.toMatchObject(denied)
      await expect(member(hubWithToken, "SELECT id FROM channel_account WHERE chatwoot_website_token LIKE 'u%'")).rejects.toMatchObject(denied)
      await expect(member(hubWithToken, 'SELECT d5_chatwoot_widget_token()')).rejects.toMatchObject(denied)
      // a member sees the switch of the own shop, and changes it only through the function
      expect(await member(hubWithToken, 'SELECT id, web_chat_enabled FROM channel_account')).toEqual([{ id: row.id, web_chat_enabled: true }])
      expect(await member(hub, 'SELECT id FROM channel_account WHERE id = $1', [row.id])).toEqual([])
      await expect(member(hubWithToken, 'UPDATE channel_account SET web_chat_enabled = false')).rejects.toMatchObject(denied)
    })

    it('one token belongs to one shop, and only to a website chat', async () => {
      const give = (shop: Shop, channel: string, token: string) =>
        platform("UPDATE channel_account SET chatwoot_website_token = $3 WHERE tenant_id = $1 AND channel = $2 AND status <> 'DISCONNECTED'", [
          shop.tenantId,
          channel,
          token,
        ])
      await expect(give(hub, 'WEB_CHAT', TOKEN)).rejects.toMatchObject({ code: '23505' })
      await expect(give(channels, 'WHATSAPP', 'another-test-token')).rejects.toMatchObject({ code: '23514' })
      expect(await widgetToken(hub)).toBeNull()
    })

    it('a member without the right, or of another shop, switches nothing', async () => {
      const builtIn = await chats(active)
      for (const role of ['SALES', 'VIEWER'] as const)
        for (const shop of [hubWithToken, active])
          for (const on of [false, true])
            await expect(turn(shop, on, role), `${role} ${on}`).rejects.toMatchObject({ code: '42501', message: '没有开关聊天窗的权限' })
      await expect(turn({ ...hubWithToken, users: hub.users }, false)).rejects.toMatchObject({ message: '该用户不是此租户的 ACTIVE 成员' })
      await expect(visitor(hubWithToken, 'SELECT d5_set_web_chat(false)')).rejects.toMatchObject({ code: '42501' })
      // another shop's owner switching the own chat does not reach this one
      await turn(hub, false)
      expect(await chats(hubWithToken)).toEqual([row])
      expect(await chats(active)).toEqual(builtIn)
      await turn(hub, true)
    })
  })

  it('a token on a built-in chat is not handed out: that chat has no inbox behind it', async () => {
    const shop = await openShop()
    await turn(shop, true)
    await platform("UPDATE channel_account SET chatwoot_website_token = 'built-in-test-token' WHERE tenant_id = $1", [shop.tenantId])
    const [row] = await chats(shop)
    expect(row).toMatchObject({ status: 'ACTIVE', hub_inbox_id: `builtin:${row?.id}`, token: 'built-in-test-token', web_chat_enabled: true })
    expect(await widgetToken(shop)).toBeNull()
  })

  it('a visitor still has 20 messages in ten minutes', async () => {
    const shop = await openShop()
    await turn(shop, true)
    for (let i = 1; i <= 20; i++) expect(await say(shop, 'fast'), `message ${i}`).toBe('AI')
    const stored = await countOf(shop, 'message')
    expect(await say(shop, 'fast')).toBe('LIMIT')
    expect(await countOf(shop, 'message')).toBe(stored)
    expect(await say(shop, 'somebody else')).toBe('AI')
  })

  it('a shop still has 200 new chats in an hour, and the chats it has go on', async () => {
    const shop = await openShop()
    const other = await openShop()
    await turn(shop, true)
    await turn(other, true)
    const [row] = await chats(shop)
    const earlier = (count: number, hours: number) =>
      platform(
        `INSERT INTO conversation (tenant_id, channel, channel_account_id, handled_by, created_at)
         SELECT $1, 'WEB_CHAT', $2, 'AI', now() - make_interval(mins => $4) FROM generate_series(1, $3::int)`,
        [shop.tenantId, row?.id, count, hours * 60],
      )
    await earlier(30, 2)
    await earlier(199, 0)
    expect(await say(shop, 'number 200')).toBe('AI')
    const stored = await countOf(shop, 'conversation')
    expect(stored).toBe(230)
    expect(await say(shop, 'number 201')).toBe('LIMIT')
    expect(await countOf(shop, 'conversation')).toBe(stored)
    expect(await say(shop, 'number 200')).toBe('AI')
    expect(await say(other, 'number 201')).toBe('AI')
  })

  it('leaves the platform role without the right to create anything in the schema', async () => {
    const allowed = await platform<{ role: string; may: boolean }>(
      "SELECT r AS role, has_schema_privilege(r, 'public', 'CREATE') AS may FROM unnest(ARRAY['app_platform', 'app_public', 'app_user']) r",
    )
    expect(allowed).toEqual([
      { role: 'app_platform', may: false },
      { role: 'app_public', may: false },
      { role: 'app_user', may: false },
    ])
    await expect(platform('CREATE TABLE left_open (id int)')).rejects.toMatchObject({ code: '42501' })
  })

  it('running the migrator again applies nothing and changes nothing', async () => {
    const stored = await snapshot()
    expect((await migrateUp(tdb.admin, { files: upTo1453() })).applied).toEqual([])
    expect(await snapshot()).toEqual(stored)
    expect((await migrationStatus(tdb.admin, upTo1453())).pending).toEqual([])
  })
})
