// The merchant's switch for the website chat, when a shop has more than one: the platform can connect a real inbox beside
// the built-in chat, or a second inbox. Off means that no chat of the shop answers, whatever rows it has; on brings the
// connected ones back and opens no built-in chat beside them.
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

type Status = 'PENDING' | 'ACTIVE' | 'ERROR' | 'DISCONNECTED'
/** A website chat as the platform stores it: the built-in one, or one with a real inbox, a widget token, or both */
interface Chat {
  builtin?: true
  inbox?: true
  token?: true
  status?: Status
  enabled?: false
}
type Row = Record<string, unknown> & { id: string; channel: string; status: Status; hub_inbox_id: string | null; chatwoot_website_token: string | null }
interface Shop {
  tenantId: string
  owner: string
  viewer: string
}

const BUILT_IN: Chat = { builtin: true }
const WITH_TOKEN: Chat = { inbox: true, token: true }
const NO_TOKEN: Chat = { inbox: true }

let tdb: TestDb
let made = 0

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const visitor = async <T extends Record<string, unknown>>(shop: Shop, sql: string, params: unknown[] = []) =>
  tdb.db.asPublic({ tenantId: shop.tenantId }, async (tx) => (await tx.query<T>(sql, params)).rows)
const turn = (shop: Shop, on: boolean | null, userId = shop.owner) =>
  tdb.db.asTenant({ tenantId: shop.tenantId, userId, actor: 'MEMBER' }, (tx) => tx.query('SELECT d5_set_web_chat($1)', [on]))

async function addChat(shop: Shop, chat: Chat): Promise<void> {
  const id = randomUUID()
  const n = ++made
  const status = chat.status ?? 'ACTIVE'
  await platform("INSERT INTO channel_account (id, tenant_id, channel, label) VALUES ($1, $2, 'WEB_CHAT', 'Website chat')", [id, shop.tenantId])
  await platform('UPDATE channel_account SET hub_inbox_id = $2, chatwoot_website_token = $3, web_chat_enabled = $4 WHERE id = $1', [
    id,
    chat.builtin ? `builtin:${id}` : chat.inbox ? `inbox-${n}` : null,
    chat.token ? `switch-test-token-${n}` : null,
    chat.enabled ?? true,
  ])
  if (status !== 'PENDING')
    await platform("UPDATE channel_account SET status = $2, last_error = CASE WHEN $2 = 'ERROR' THEN 'hub_unreachable' END WHERE id = $1", [id, status])
}

/** A shop with these chats, stored in this order, and WhatsApp, which the switch has nothing to do with */
async function openShop(chats: Chat[]): Promise<Shop> {
  const shop = { tenantId: randomUUID(), owner: randomUUID(), viewer: randomUUID() }
  const n = ++made
  await platform("INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, $2, 'S', 'S', 'MY')", [shop.tenantId, `switch-${n}`])
  for (const [role, id] of [
    ['OWNER', shop.owner],
    ['VIEWER', shop.viewer],
  ]) {
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'S')", [id, `${role}-${n}@switch.test`.toLowerCase()])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [shop.tenantId, id, role])
  }
  for (const chat of chats) await addChat(shop, chat)
  const whatsapp = randomUUID()
  await platform("INSERT INTO channel_account (id, tenant_id, channel, label, address) VALUES ($1, $2, 'WHATSAPP', 'WhatsApp', $3)", [
    whatsapp,
    shop.tenantId,
    `+601${String(n).padStart(8, '0')}`,
  ])
  await platform("UPDATE channel_account SET hub_inbox_id = $2, credentials_enc = '\\x01ff', status = 'ACTIVE' WHERE id = $1", [whatsapp, `inbox-wa-${n}`])
  return shop
}

/** Every channel of the shop as it is stored, but for the time of the last change */
const rowsOf = async (shop: Shop) =>
  (await platform<{ row: Row }>('SELECT to_jsonb(a) AS row FROM channel_account a WHERE tenant_id = $1 ORDER BY id', [shop.tenantId])).map(({ row }) => {
    const { updated_at: _time, ...kept } = row
    return kept as Row
  })
const isConnected = (row: Row) => row.chatwoot_website_token !== null || (row.hub_inbox_id !== null && !row.hub_inbox_id.startsWith('builtin:'))
const isLiveChat = (row: Row) => row.channel === 'WEB_CHAT' && row.status !== 'DISCONNECTED'

const say = async (shop: Shop, who = 'anna') =>
  (
    await visitor<{ outcome: string }>(shop, "SELECT d5_chat_visitor_say(NULL, $1, 'MOQ?', 'auto', 'I am an AI', 'en') AS outcome", [
      createHash('sha256').update(who).digest('hex'),
    ])
  )[0]?.outcome
const widgetToken = async (shop: Shop) => (await visitor<{ token: string | null }>(shop, 'SELECT d5_chatwoot_widget_token() AS token'))[0]?.token
/** What the console shows: the query and the rule of loadLiveChat in apps/admin/src/server/web-chat-pg.ts, as the member */
const consoleSaysOn = async (shop: Shop) =>
  tdb.db.asTenant({ tenantId: shop.tenantId, userId: shop.owner, actor: 'MEMBER', readOnly: true }, async (tx) =>
    (
      await tx.query<{ web_chat_enabled: boolean }>(
        "SELECT hub_inbox_id, web_chat_enabled FROM channel_account WHERE tenant_id = $1::uuid AND channel = 'WEB_CHAT' AND status = 'ACTIVE'",
        [shop.tenantId],
      )
    ).rows.some((r) => r.web_chat_enabled !== false),
  )
const stored = async (shop: Shop) =>
  (
    await platform(
      `SELECT (SELECT count(*)::int FROM conversation WHERE tenant_id = $1) AS conversations,
              (SELECT count(*)::int FROM message WHERE tenant_id = $1) AS messages`,
      [shop.tenantId],
    )
  )[0]

beforeAll(async () => {
  tdb = await createTestDb()
}, 120_000)
afterAll(() => tdb?.close())

const SHOPS: [string, Chat[]][] = [
  ['the built-in chat, then an inbox with a token', [BUILT_IN, WITH_TOKEN]],
  ['an inbox with a token, then the built-in chat', [WITH_TOKEN, BUILT_IN]],
  ['the built-in chat, then an inbox without a token', [BUILT_IN, NO_TOKEN]],
  ['an inbox without a token, then the built-in chat', [NO_TOKEN, BUILT_IN]],
  ['two inboxes with tokens', [WITH_TOKEN, WITH_TOKEN]],
  ['two inboxes without tokens', [NO_TOKEN, NO_TOKEN]],
  ['an inbox without a token and one with', [NO_TOKEN, WITH_TOKEN]],
  ['the built-in chat and two inboxes', [NO_TOKEN, BUILT_IN, WITH_TOKEN]],
  ['the built-in chat and an inbox that is not connected yet', [BUILT_IN, { ...WITH_TOKEN, status: 'PENDING' }]],
  ['the built-in chat and a token without an inbox yet', [BUILT_IN, { token: true, status: 'PENDING' }]],
  ['the built-in chat and an inbox with an error', [BUILT_IN, { ...NO_TOKEN, status: 'ERROR' }]],
  ['an inbox that works and one with an error', [NO_TOKEN, { ...WITH_TOKEN, status: 'ERROR' }]],
  ['the built-in chat, an inbox and one that was disconnected', [{ ...WITH_TOKEN, status: 'DISCONNECTED' }, BUILT_IN, WITH_TOKEN]],
  ['one inbox with a token', [WITH_TOKEN]],
  ['one inbox without a token', [NO_TOKEN]],
  ['one inbox that is not connected yet', [{ ...WITH_TOKEN, status: 'PENDING' }]],
  ['one inbox with an error', [{ ...WITH_TOKEN, status: 'ERROR' }]],
]

describe.each(SHOPS)('a shop with %s', (_name, chats) => {
  /** The rows once the switch is off: connected chats are only hidden, built-in ones are disconnected */
  const whenOff = (rows: Row[]) =>
    rows.map((row) => {
      if (!isLiveChat(row)) return row
      return isConnected(row) ? { ...row, web_chat_enabled: false } : { ...row, status: 'DISCONNECTED', disconnected_at: expect.any(String) }
    })

  it('off: no chat of the shop answers, and the connected ones keep status, inbox and token', async () => {
    const shop = await openShop(chats)
    const other = await openShop(chats)
    const before = await rowsOf(shop)
    const otherBefore = await rowsOf(other)
    const answered = chats.some((c) => (c.status ?? 'ACTIVE') === 'ACTIVE')
    expect(await say(shop)).toBe(answered ? 'AI' : 'OFF')
    const kept = await stored(shop)

    await turn(shop, false)
    expect.soft(await say(shop)).toBe('OFF')
    expect.soft(await say(shop, 'somebody new')).toBe('OFF')
    expect.soft(await stored(shop)).toEqual(kept)
    expect.soft(await widgetToken(shop)).toBeNull()
    expect.soft(await consoleSaysOn(shop)).toBe(false)
    const off = await rowsOf(shop)
    expect(off).toEqual(whenOff(before))

    await turn(shop, false)
    expect(await rowsOf(shop)).toEqual(off)

    expect(await rowsOf(other)).toEqual(otherBefore)
    expect(await say(other)).toBe(answered ? 'AI' : 'OFF')
  })

  it('on again: every connected chat is back, and no built-in one is opened or brought back', async () => {
    const shop = await openShop(chats)
    const other = await openShop(chats)
    const before = await rowsOf(shop)
    await turn(other, false)
    const otherBefore = await rowsOf(other)

    await turn(shop, false)
    await turn(shop, true)
    const on = await rowsOf(shop)
    expect(on).toEqual(whenOff(before).map((row) => (isLiveChat(row as Row) ? { ...row, web_chat_enabled: true } : row)))
    const answers = on.filter((row) => row.channel === 'WEB_CHAT' && row.status === 'ACTIVE')
    expect(await say(shop)).toBe(answers.length > 0 ? 'AI' : 'OFF')
    expect(await consoleSaysOn(shop)).toBe(answers.length > 0)
    const tokens = answers.flatMap((row) => row.chatwoot_website_token ?? [])
    const token = await widgetToken(shop)
    if (tokens.length > 0) expect(tokens).toContain(token)
    else expect(token).toBeNull()

    await turn(shop, true)
    expect(await rowsOf(shop)).toEqual(on)
    expect(await rowsOf(other)).toEqual(otherBefore)
    expect(await say(other)).toBe('OFF')
  })

  it('a member without the right changes nothing', async () => {
    const shop = await openShop(chats)
    const before = await rowsOf(shop)
    for (const on of [false, true]) await expect(turn(shop, on, shop.viewer)).rejects.toMatchObject({ code: '42501', message: '没有开关聊天窗的权限' })
    expect(await rowsOf(shop)).toEqual(before)
  })
})

describe('turning on', () => {
  it('brings back every inbox that is hidden, also when no off came before', async () => {
    const shop = await openShop([
      { ...WITH_TOKEN, enabled: false },
      { ...NO_TOKEN, enabled: false },
    ])
    const before = await rowsOf(shop)
    expect(await say(shop)).toBe('OFF')
    await turn(shop, true)
    expect(await rowsOf(shop)).toEqual(before.map((row) => ({ ...row, web_chat_enabled: true })))
  })

  it.each([
    ['with a token', WITH_TOKEN],
    ['without a token', NO_TOKEN],
  ])('brings back a hidden inbox %s while the built-in chat is still there, and opens no other', async (_name, inbox) => {
    const shop = await openShop([BUILT_IN, { ...inbox, enabled: false }])
    const before = await rowsOf(shop)
    await turn(shop, true)
    const rows = await rowsOf(shop)
    expect(rows.map((r) => r.id)).toEqual(before.map((r) => r.id))
    expect(rows.filter((r) => r.channel === 'WEB_CHAT' && isConnected(r))).toMatchObject([{ status: 'ACTIVE', web_chat_enabled: true }])
    expect(await say(shop)).toBe('AI')
  })

  it('opens one built-in chat when the only inbox was disconnected', async () => {
    const shop = await openShop([{ ...WITH_TOKEN, status: 'DISCONNECTED' }])
    const before = await rowsOf(shop)
    await turn(shop, true)
    await turn(shop, true)
    const rows = await rowsOf(shop)
    expect(rows).toHaveLength(before.length + 1)
    for (const row of before) expect(rows).toContainEqual(row)
    const opened = rows.find((r) => !before.some((b) => b.id === r.id))
    expect(opened).toMatchObject({ channel: 'WEB_CHAT', status: 'ACTIVE', hub_inbox_id: `builtin:${opened?.id}`, web_chat_enabled: true })
    expect(await say(shop)).toBe('AI')
    expect(await widgetToken(shop)).toBeNull()
  })
})

describe('neither on nor off', () => {
  it.each<[string, Chat[]]>([
    ['no chat', []],
    ['the built-in chat on', [BUILT_IN]],
    ['the built-in chat off', [{ ...BUILT_IN, status: 'DISCONNECTED' }]],
    ['an inbox with a token', [WITH_TOKEN]],
    ['the built-in chat and an inbox with a token', [BUILT_IN, WITH_TOKEN]],
  ])('changes nothing and raises nothing in a shop with %s, and is still refused without the right', async (_name, chats) => {
    const shop = await openShop(chats)
    const before = await rowsOf(shop)
    await expect(turn(shop, null, shop.viewer)).rejects.toMatchObject({ code: '42501', message: '没有开关聊天窗的权限' })
    expect(await rowsOf(shop)).toEqual(before)
    await expect(turn(shop, null)).resolves.toBeDefined()
    expect(await rowsOf(shop)).toEqual(before)
  })
})
