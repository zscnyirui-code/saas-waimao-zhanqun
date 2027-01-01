// The merchant's switch for the website chat, when a shop has more than one: the platform can connect a real inbox beside
// the built-in chat, or a second inbox. Off means that no chat of the shop answers, whatever rows it has; on brings the
// connected ones back, and a built-in chat beside them only when none of them works: on always gives a chat that answers.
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
/** The row that on makes when the shop has no chat that works */
const opened = (rows: Row[], before: Row[]) => rows.filter((row) => !before.some((b) => b.id === row.id))
const anOpenedChat = (shop: Shop, row: Row | undefined) => ({
  id: row?.id,
  tenant_id: shop.tenantId,
  channel: 'WEB_CHAT',
  status: 'ACTIVE',
  hub_inbox_id: `builtin:${row?.id}`,
  web_chat_enabled: true,
  chatwoot_website_token: null,
  connected_by: shop.owner,
})
const isLiveChat = (row: Row) => row.channel === 'WEB_CHAT' && row.status !== 'DISCONNECTED'

const say = async (shop: Shop, who = 'anna') =>
  (
    await visitor<{ outcome: string }>(shop, "SELECT d5_chat_visitor_say(NULL, $1, 'MOQ?', 'auto', 'I am an AI', 'en') AS outcome", [
      createHash('sha256').update(who).digest('hex'),
    ])
  )[0]?.outcome
const switchedOff = async (shop: Shop) => (await visitor<{ off: boolean | null }>(shop, 'SELECT d5_web_chat_switched_off() AS off'))[0]?.off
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

  it('on again: every connected chat is back, and one built-in chat is opened only if none of them works', async () => {
    const shop = await openShop(chats)
    const other = await openShop(chats)
    const before = await rowsOf(shop)
    await turn(other, false)
    const otherBefore = await rowsOf(other)

    await turn(shop, false)
    await turn(shop, true)
    const on = await rowsOf(shop)
    const kept = on.filter((row) => before.some((b) => b.id === row.id))
    expect(kept).toEqual(whenOff(before).map((row) => (isLiveChat(row as Row) ? { ...row, web_chat_enabled: true } : row)))
    const works = kept.some((row) => row.channel === 'WEB_CHAT' && row.status === 'ACTIVE')
    const added = opened(on, before)
    expect(added).toMatchObject(works ? [] : [anOpenedChat(shop, added[0])])
    expect(await say(shop)).toBe('AI')
    expect(await consoleSaysOn(shop)).toBe(true)
    const answers = on.filter((row) => row.channel === 'WEB_CHAT' && row.status === 'ACTIVE')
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
    const added = opened(rows, before)
    expect(added).toMatchObject([anOpenedChat(shop, added[0])])
    expect(await say(shop)).toBe('AI')
    expect(await widgetToken(shop)).toBeNull()
  })
})

// The inbox is being connected, or the connection broke: nobody would read what a buyer writes there
describe('turning on a shop none of whose chats works', () => {
  const pending = (chat: Chat): Chat => ({ ...chat, status: 'PENDING' })
  const broken = (chat: Chat): Chat => ({ ...chat, status: 'ERROR' })
  const hidden = (chat: Chat): Chat => ({ ...chat, enabled: false })
  const gone = (chat: Chat): Chat => ({ ...chat, status: 'DISCONNECTED' })
  const NOT_WORKING: [string, Chat[]][] = [
    ['an inbox with a token that is not connected yet', [pending(WITH_TOKEN)]],
    ['an inbox without a token that is not connected yet', [pending(NO_TOKEN)]],
    ['a token without an inbox yet', [pending({ token: true })]],
    ['an inbox with a token and an error', [broken(WITH_TOKEN)]],
    ['an inbox without a token and with an error', [broken(NO_TOKEN)]],
    ['a hidden inbox that is not connected yet', [hidden(pending(WITH_TOKEN))]],
    ['a hidden inbox with an error', [hidden(broken(NO_TOKEN))]],
    ['the built-in chat off and an inbox that is not connected yet', [gone(BUILT_IN), pending(WITH_TOKEN)]],
    ['an inbox with an error and the built-in chat off', [broken(WITH_TOKEN), gone(BUILT_IN)]],
    ['one inbox not connected yet, one with an error and one disconnected', [pending(NO_TOKEN), broken(WITH_TOKEN), gone(WITH_TOKEN)]],
  ]
  const shown = (rows: Row[]) => rows.map((row) => (isLiveChat(row) && isConnected(row) ? { ...row, web_chat_enabled: true } : row))
  const working = (rows: Row[]) => rows.filter((row) => row.channel === 'WEB_CHAT' && row.status === 'ACTIVE')

  it.each(NOT_WORKING)('%s: opens one built-in chat that answers, however often it is pressed, and touches no other shop', async (_name, chats) => {
    const shop = await openShop(chats)
    const other = await openShop(chats)
    const before = await rowsOf(shop)
    const otherBefore = await rowsOf(other)
    expect(await say(shop)).toBe('OFF')

    await turn(shop, true)
    const on = await rowsOf(shop)
    const added = opened(on, before)
    expect(added).toMatchObject([anOpenedChat(shop, added[0])])
    expect(on.filter((row) => row !== added[0])).toEqual(shown(before))
    expect(await switchedOff(shop)).toBe(false)
    expect(await consoleSaysOn(shop)).toBe(true)
    // the hello of the chat, what the visitor wrote, and the answer
    expect(await say(shop)).toBe('AI')
    expect(await stored(shop)).toEqual({ conversations: 1, messages: 3 })

    await turn(shop, true)
    expect(await rowsOf(shop)).toEqual(on)

    await turn(shop, false)
    expect(await say(shop)).toBe('OFF')
    expect(await switchedOff(shop)).toBe(true)
    await turn(shop, true)
    await turn(shop, true)
    const again = await rowsOf(shop)
    expect(working(again)).toMatchObject([anOpenedChat(shop, working(again)[0])])
    expect(again.filter((row) => before.some((b) => b.id === row.id))).toEqual(shown(before))
    expect(await say(shop)).toBe('AI')

    expect(await rowsOf(other)).toEqual(otherBefore)
    expect(await say(other)).toBe('OFF')
  })

  // One connection here, so the presses wait for one another; that they also do so on a server is the lock asked for below
  it.each(NOT_WORKING)('%s: pressed five times at once, there is one built-in chat', async (_name, chats) => {
    const shop = await openShop(chats)
    const before = await rowsOf(shop)
    await Promise.all(Array.from({ length: 5 }, () => turn(shop, true)))
    expect(opened(await rowsOf(shop), before)).toHaveLength(1)
    const locks = await tdb.db.asTenant({ tenantId: shop.tenantId, userId: shop.owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query('SELECT d5_set_web_chat(true)')
      return (await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND mode = 'ExclusiveLock'")).rows
    })
    expect(locks).toEqual([{ n: 1 }])
  })

  it.each(NOT_WORKING)('%s: a member without the right opens none', async (_name, chats) => {
    const shop = await openShop(chats)
    const before = await rowsOf(shop)
    await expect(turn(shop, true, shop.viewer)).rejects.toMatchObject({ code: '42501', message: '没有开关聊天窗的权限' })
    expect(await rowsOf(shop)).toEqual(before)
  })

  it.each([
    ['not connected yet', pending(WITH_TOKEN)],
    ['with an error', broken(WITH_TOKEN)],
  ])('an inbox that was %s works later: its token is handed out beside the built-in chat, and off and on cover both', async (_name, inbox) => {
    const shop = await openShop([inbox])
    const before = await rowsOf(shop)
    const mine = before.find((row) => row.channel === 'WEB_CHAT') as Row
    await turn(shop, true)
    expect(await widgetToken(shop)).toBeNull()
    expect(await say(shop)).toBe('AI')
    await platform("UPDATE channel_account SET status = 'ACTIVE', last_error = NULL WHERE id = $1", [mine.id])

    const row = async () => (await rowsOf(shop)).find((r) => r.id === mine.id)
    expect(working(await rowsOf(shop))).toHaveLength(2)
    expect(await widgetToken(shop)).toBe(mine.chatwoot_website_token)
    expect(await switchedOff(shop)).toBe(false)
    expect(await say(shop)).toBe('AI')
    expect(await say(shop, 'somebody new')).toBe('AI')
    const kept = await stored(shop)

    await turn(shop, false)
    expect(await row()).toMatchObject({ status: 'ACTIVE', web_chat_enabled: false, hub_inbox_id: mine.hub_inbox_id })
    expect(opened(await rowsOf(shop), before)).toMatchObject([{ status: 'DISCONNECTED' }])
    expect(await widgetToken(shop)).toBeNull()
    expect(await switchedOff(shop)).toBe(true)
    expect(await consoleSaysOn(shop)).toBe(false)
    expect(await say(shop)).toBe('OFF')
    expect(await stored(shop)).toEqual(kept)

    // the inbox works now: on needs no built-in chat any more
    await turn(shop, true)
    expect(working(await rowsOf(shop)).map((r) => r.id)).toEqual([mine.id])
    expect(opened(await rowsOf(shop), before)).toHaveLength(1)
    expect(await widgetToken(shop)).toBe(mine.chatwoot_website_token)
    expect(await say(shop)).toBe('AI')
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

// Chatwoot makes the token itself: 24 characters of base58. It is printed into the pages of the shop, and the function that
// hands it out must never give two shops the same one.
describe('the widget token', () => {
  const REAL = 'zX3vQ8mKpT5wN1rYbC7dHfJg'
  const insert = (shop: Shop, token: string | null) =>
    platform("INSERT INTO channel_account (tenant_id, channel, label, chatwoot_website_token) VALUES ($1, 'WEB_CHAT', 'Website chat', $2)", [
      shop.tenantId,
      token,
    ])
  const update = (shop: Shop, token: string | null) =>
    platform("UPDATE channel_account SET chatwoot_website_token = $2 WHERE tenant_id = $1 AND channel = 'WEB_CHAT'", [shop.tenantId, token])
  const storedTokens = async (shop: Shop) => (await rowsOf(shop)).filter((row) => row.channel === 'WEB_CHAT').map((row) => row.chatwoot_website_token)

  it.each([
    ['as Chatwoot makes it', REAL],
    ['of the tests', 'test-website-token'],
    ['of the upgrade test', 'upgrade-test-token'],
    ['with an underscore', 'token_with_lines'],
    ['of 8 characters', 'Abcdefg1'],
    ['of 200 characters', 'a'.repeat(200)],
  ])('%s is stored and handed out as it is', async (_name, token) => {
    const shop = await openShop([NO_TOKEN])
    await update(shop, token)
    expect(await storedTokens(shop)).toEqual([token])
    expect(await widgetToken(shop)).toBe(token)
    await update(shop, null)
    expect(await widgetToken(shop)).toBeNull()

    const fresh = await openShop([])
    await insert(fresh, token)
    expect(await storedTokens(fresh)).toEqual([token])
  })

  const half = REAL.slice(0, 12)
  const REFUSED: [string, string][] = [
    ['a space before it', ` ${REAL}`],
    ['a space after it', `${REAL} `],
    ['a space inside', `${half} ${half}`],
    ['only spaces', ' '.repeat(12)],
    ['a tab before it', `\t${REAL}`],
    ['a tab after it', `${REAL}\t`],
    ['a newline before it', `\n${REAL}`],
    ['a newline after it', `${REAL}\n`],
    ['a newline inside', `${half}\n${half}`],
    ['a carriage return and newline after it', `${REAL}\r\n`],
    ['a second line that is wrong', `${REAL}\n<script>`],
    ['a non-breaking space after it', `${REAL}\u00a0`],
    ['an invisible space after it', `${REAL}\u200b`],
    ['a double quote', `${REAL}"`],
    ['a single quote', `${REAL}'`],
    ['a tag', `${half}<b>${half}`],
    ["$' (the text after a match, in a replacement)", `${REAL}$'`],
    ['$& (the match itself, in a replacement)', `${REAL}$&`],
    ['a Cyrillic letter that looks Latin', `${half}\u0430${half}`],
    ['a full-width letter', `${half}\uff21${half}`],
    ['a letter with an accent', `${half}\u00e9${half}`],
    ['digits of another script', `${half}\u0661${half}`],
    ['nothing in it', ''],
    ['7 characters', 'Abcdefg'],
    ['201 characters', 'a'.repeat(201)],
  ]
  it.each(REFUSED)('is refused with %s, for a new row and for a stored one', async (_name, token) => {
    const shop = await openShop([NO_TOKEN])
    await expect.soft(update(shop, token)).rejects.toMatchObject({ code: '23514' })
    expect.soft(await storedTokens(shop)).toEqual([null])
    const fresh = await openShop([])
    await expect.soft(insert(fresh, token)).rejects.toMatchObject({ code: '23514' })
    expect(await storedTokens(fresh)).toEqual([])
  })

  it('is never handed out to two shops, also when the second writes it a little differently', async () => {
    const token = `Own${REAL.slice(3)}` // secret-scan:allow made-up test value
    const first = await openShop([NO_TOKEN])
    const second = await openShop([NO_TOKEN])
    await update(first, token)
    await expect(update(second, token)).rejects.toMatchObject({ code: '23505' })
    await expect(insert(await openShop([]), token)).rejects.toMatchObject({ code: '23505' })
    for (const written of [` ${token}`, `${token} `, `  ${token}  `]) {
      await expect.soft(update(second, written), JSON.stringify(written)).rejects.toMatchObject({ code: '23514' })
      expect.soft(await widgetToken(second), JSON.stringify(written)).toBeNull()
    }
    expect(await widgetToken(first)).toBe(token)
  })

  it('is another one when a letter is large instead of small', async () => {
    const first = await openShop([NO_TOKEN])
    const second = await openShop([NO_TOKEN])
    await update(first, 'CaseMattersHere')
    await update(second, 'casemattershere')
    expect(await widgetToken(first)).toBe('CaseMattersHere')
    expect(await widgetToken(second)).toBe('casemattershere')
  })
})

// The storefront asks this before it serves a page: pages published while chat was on still carry the built-in window.
// Only a shop that switched its chat off is told so; one that never had a chat is served as it always was.
describe('whether a shop switched its chat off', () => {
  const OFF: Chat = { ...BUILT_IN, status: 'DISCONNECTED' }
  const hidden = (chat: Chat): Chat => ({ ...chat, enabled: false })

  it.each<[string, Chat[], boolean]>([
    ['no chat ever', [], false],
    ['the built-in chat on', [BUILT_IN], false],
    ['the built-in chat off', [OFF], true],
    ['the built-in chat off and on again', [OFF, BUILT_IN], false],
    ['the built-in chat off twice', [OFF, OFF], true],
    ['an inbox with a token', [WITH_TOKEN], false],
    ['an inbox without a token', [NO_TOKEN], false],
    ['a hidden inbox with a token', [hidden(WITH_TOKEN)], true],
    ['a hidden inbox without a token', [hidden(NO_TOKEN)], true],
    ['a hidden inbox and one that is on', [hidden(WITH_TOKEN), NO_TOKEN], false],
    ['two hidden inboxes', [hidden(WITH_TOKEN), hidden(NO_TOKEN)], true],
    ['the built-in chat on and a hidden inbox', [BUILT_IN, hidden(WITH_TOKEN)], false],
    ['the built-in chat off and an inbox', [OFF, WITH_TOKEN], false],
    ['the built-in chat off and a hidden inbox', [OFF, hidden(WITH_TOKEN)], true],
    ['an inbox that was disconnected', [{ ...WITH_TOKEN, status: 'DISCONNECTED' }], true],
    ['an inbox that is not connected yet', [{ ...WITH_TOKEN, status: 'PENDING' }], false],
    ['a hidden inbox that is not connected yet', [{ ...hidden(WITH_TOKEN), status: 'PENDING' }], true],
    ['an inbox with an error', [{ ...WITH_TOKEN, status: 'ERROR' }], false],
    ['a hidden inbox with an error', [{ ...hidden(WITH_TOKEN), status: 'ERROR' }], true],
    // a chat that takes no message yet does not turn a switched-off shop on
    ['the built-in chat off and an inbox that is not connected yet', [OFF, { ...WITH_TOKEN, status: 'PENDING' }], true],
    ['the built-in chat off and an inbox with an error', [OFF, { ...NO_TOKEN, status: 'ERROR' }], true],
    ['a hidden inbox and one that is not connected yet', [hidden(WITH_TOKEN), { ...NO_TOKEN, status: 'PENDING' }], true],
    [
      'an inbox that was disconnected and one that is not connected yet',
      [
        { ...WITH_TOKEN, status: 'DISCONNECTED' },
        { ...WITH_TOKEN, status: 'PENDING' },
      ],
      true,
    ],
    ['the built-in chat off, one not connected yet and one that is on', [OFF, { ...NO_TOKEN, status: 'PENDING' }, WITH_TOKEN], false],
    [
      'one not connected yet and one with an error',
      [
        { ...WITH_TOKEN, status: 'PENDING' },
        { ...NO_TOKEN, status: 'ERROR' },
      ],
      false,
    ],
  ])('%s', async (_name, chats, off) => {
    const others = [await openShop([OFF]), await openShop([hidden(WITH_TOKEN)]), await openShop([BUILT_IN]), await openShop([])]
    const shop = await openShop(chats)
    expect(await switchedOff(shop)).toBe(off)
    // each of the others has its own answer, whatever this one says
    expect(await Promise.all(others.map(switchedOff))).toEqual([true, true, false, false])
  })

  it.each(SHOPS)('follows the switch in a shop with %s', async (_name, chats) => {
    const shop = await openShop(chats)
    expect(await switchedOff(shop)).toBe(false)
    await turn(shop, false)
    expect(await switchedOff(shop)).toBe(true)
    await turn(shop, true)
    expect(await switchedOff(shop)).toBe(false)
  })

  it('is about the website chat alone: another channel that was disconnected says nothing', async () => {
    const shop = await openShop([])
    await platform("UPDATE channel_account SET status = 'DISCONNECTED' WHERE tenant_id = $1 AND channel = 'WHATSAPP'", [shop.tenantId])
    expect(await switchedOff(shop)).toBe(false)
    // and one that is on does not stand in for a chat that is off
    expect(await switchedOff(await openShop([OFF]))).toBe(true)
  })

  it('is false when no shop is named, and only the storefront may ask', async () => {
    const off = await openShop([OFF])
    const unnamed = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_public')
      return (await tx.query<{ off: boolean }>('SELECT d5_web_chat_switched_off() AS off')).rows
    })
    expect(unnamed).toEqual([{ off: false }])
    await expect(
      tdb.db.asTenant({ tenantId: off.tenantId, userId: off.owner, actor: 'MEMBER' }, (tx) => tx.query('SELECT d5_web_chat_switched_off()')),
    ).rejects.toMatchObject({ code: '42501' })
    // the storefront learns yes or no, never a row
    await expect(visitor(off, 'SELECT status FROM channel_account')).rejects.toMatchObject({ code: '42501' })
    const [made] = await platform(
      `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile AS volatility, p.pronargs AS arguments,
              p.prorettype::regtype::text AS returns, 'search_path=public, pg_temp' = ANY (p.proconfig) AS fixed_path,
              (SELECT array_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END ORDER BY 1)
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)::text[] AS callers
         FROM pg_proc p WHERE p.proname = 'd5_web_chat_switched_off'`,
    )
    expect(made).toEqual({
      owner: 'app_platform',
      definer: true,
      volatility: 's',
      arguments: 0,
      returns: 'boolean',
      fixed_path: true,
      callers: ['app_public'],
    })
  })
})
