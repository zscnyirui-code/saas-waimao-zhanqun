// D5-03 / D1-04: the stored chat is closed unless both Turnstile keys are set; a chat lead needs our hand-off token
// (so a stored conversation) AND Cloudflare's own Turnstile token.

import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

// Admin modules are loaded at run time: a static import would make this app's type check compile admin's '@/...' paths
type Who = { tenantId: string; userId: string }
type Outcome = Promise<'ok' | 'forbidden' | 'not_found'>
type Chat = {
  loadLiveChat: (db: unknown, who: Who) => Promise<{ conversations: { id: string }[] } & Record<string, unknown>>
  loadLiveChatMessages: (db: unknown, who: Who, id: string) => Promise<unknown>
  purgeExpiredChats: (db: unknown) => Promise<number>
  replyLiveChat: (db: unknown, who: Who, id: string, body: string) => Outcome
  setWebChatEnabled: (db: unknown, who: Who, enabled: boolean) => Promise<void>
  updateLiveChat: (db: unknown, who: Who, id: string, change: { handledBy?: 'AI' | 'HUMAN'; status?: 'OPEN' | 'RESOLVED' }) => Outcome
}
type Export = { exportDataset: (db: unknown, who: Who, input: { scope: string; format: string; piiRedacted: boolean }) => Promise<{ content: string }> }
const admin = async <T>(file: string) => (await import(/* @vite-ignore */ fileURLToPath(new URL(`../../admin/src/server/${file}`, import.meta.url)))) as T
const { exportDataset } = await admin<Export>('data-export.ts')
const { loadLiveChat, loadLiveChatMessages, purgeExpiredChats, replyLiveChat, setWebChatEnabled, updateLiveChat } = await admin<Chat>('web-chat-pg.ts')

const uid = (n: number) => `a3100000-2026-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, SITE_A, SPEC_VER_A, RELEASE_A, OWNER_A] = [uid(1), uid(11), uid(21), uid(31), uid(41)]
const [TENANT_B, SITE_B, SPEC_VER_B, RELEASE_B, OWNER_B] = [uid(2), uid(12), uid(22), uid(32), uid(42)]
const ROOT_DOMAIN = 'sites.neutral-host.test'
const HOST_A_ALIAS = `alpha-alias.${ROOT_DOMAIN}`
const HOST_A_CANONICAL = `alpha-primary.${ROOT_DOMAIN}`
const HOST_A_FROZEN = `alpha-frozen.${ROOT_DOMAIN}`
const HOST_B = `bravo-store.${ROOT_DOMAIN}`

function sendStorefrontHttp(params: {
  readonly port: number
  readonly hostHeader: string
  readonly pathname: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}): Promise<{ readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: params.port,
        path: params.pathname,
        method: params.method ?? 'GET',
        headers: {
          host: params.hostHeader,
          ...params.headers,
          ...(params.body !== undefined ? { 'content-length': String(Buffer.byteLength(params.body, 'utf8')) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (params.body !== undefined) req.write(params.body)
    req.end()
  })
}

describe('chat lead bot check outside sandbox', () => {
  let fx: TestDb
  let staticRoot: string
  let server: RunningStorefrontServer
  const seen: string[] = []

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    // Stands in for Cloudflare siteverify: each "cf-..." token passes once
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: URLSearchParams }) => {
      const token = init.body.get('response') ?? ''
      const success = token.startsWith('cf-') && !seen.includes(token)
      seen.push(token)
      return Response.json({ success })
    })
    staticRoot = mkdtempSync(path.join(tmpdir(), 'd5-chat-bot-check-'))
    fx = await createTestDb({ files: loadMigrations(), cache: false })
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
           ($1, 'owner-a@t3-storefront.test', 'Owner Alpha'),
           ($2, 'owner-b@t3-storefront.test', 'Owner Bravo')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
           ($1, 't3-alpha', 'Alpha Luminaires Ltd', '阿尔法照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2, 't3-bravo', 'Bravo Appliances Ltd', '布拉沃电器', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
           ($1, $2, 'OWNER', 'ACTIVE'),
           ($3, $4, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
           ($1, $2, 'en', ARRAY['en','zh-CN'], 'LIVE'),
           ($3, $4, 'en', ARRAY['en','zh-CN'], 'LIVE')`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B],
      )
      await tx.query(
        `INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, author_id, status) VALUES
           ($1, $2, $3, 1, '1.0', '{"pages":[]}'::jsonb, 'OWNER', $4, 'APPROVED'),
           ($5, $6, $7, 1, '1.0', '{"pages":[]}'::jsonb, 'OWNER', $8, 'APPROVED')`,
        [SPEC_VER_A, TENANT_A, SITE_A, OWNER_A, SPEC_VER_B, TENANT_B, SITE_B, OWNER_B],
      )
      for (const [relId, tenantId, siteId, specVerId, ownerId, qaId] of [
        [RELEASE_A, TENANT_A, SITE_A, SPEC_VER_A, OWNER_A, uid(51)],
        [RELEASE_B, TENANT_B, SITE_B, SPEC_VER_B, OWNER_B, uid(52)],
      ] as const) {
        await tx.query(
          `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, settings_snapshot, change_summary, published_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, '{"schemaVersion":1}'::jsonb, '[]'::jsonb, $5::uuid)`,
          [relId, tenantId, siteId, specVerId, ownerId],
        )
        await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1::uuid, $2::uuid, $3::uuid, 't3-turnstile')`, [
          qaId,
          tenantId,
          relId,
        ])
        await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid`, [qaId])
        await tx.query(
          `UPDATE site_release SET qa_report_id = $2::uuid, status = 'READY', storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1::uuid`,
          [relId, qaId, `releases/${tenantId}/rel-db-v1/`],
        )
        await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [relId])
      }
      await tx.query(`UPDATE site SET current_release_id = $1 WHERE id = $2`, [RELEASE_A, SITE_A])
      await tx.query(`UPDATE site SET current_release_id = $1 WHERE id = $2`, [RELEASE_B, SITE_B])

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES
           ($1, $2, $3, $4, 'NORMAL'),
           ($5, $2, $3, $4, 'NORMAL'),
           ($6, $2, $3, $4, 'NORMAL'),
           ($7, $8, $9, $10, 'NORMAL')`,
        [HOST_A_CANONICAL, TENANT_A, SITE_A, RELEASE_A, HOST_A_ALIAS, HOST_A_FROZEN, HOST_B, TENANT_B, SITE_B, RELEASE_B],
      )
      await tx.query(`UPDATE edge_route SET site_status = 'NORMAL' WHERE hostname IN ($1, $2, $3)`, [HOST_A_CANONICAL, HOST_A_ALIAS, HOST_B])
      await tx.query(`UPDATE edge_route SET canonical_hostname = $1 WHERE hostname = $2`, [HOST_A_CANONICAL, HOST_A_ALIAS])
      await tx.query(`UPDATE edge_route SET site_status = 'FROZEN' WHERE hostname = $1`, [HOST_A_FROZEN])
    })

    // What the publish step leaves on the storefront's disk: the host pointer and the released page
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(staticRoot, file)), { recursive: true })
      writeFileSync(path.join(staticRoot, file), text)
    }
    for (const [hostname, tenantId, releaseId] of [
      [HOST_A_CANONICAL, TENANT_A, RELEASE_A],
      [HOST_B, TENANT_B, RELEASE_B],
    ] as const) {
      const storagePrefix = `releases/${tenantId}/rel-db-v1/`
      write(`routes/${hostname}.json`, JSON.stringify({ hostname, tenantId, releaseId, storagePrefix }))
      write(`objects/${storagePrefix}index.html`, '<!doctype html><title>store</title>')
      write(`objects/${storagePrefix}index.html.__meta__.json`, JSON.stringify({ tenantId, contentType: 'text/html' }))
    }
    for (const tenant of [TENANT_A, TENANT_B]) {
      const id = randomUUID()
      await asPlatform(`INSERT INTO channel_account (id, tenant_id, channel, label) VALUES ($1, $2, 'WEB_CHAT', 'Website chat')`, [id, tenant])
      await asPlatform(`UPDATE channel_account SET hub_inbox_id = 'builtin:' || id, status = 'ACTIVE' WHERE id = $1`, [id])
    }
    server = await startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      staticRootDir: staticRoot,
      platformSiteRootDomain: ROOT_DOMAIN,
      env: { ...baseEnv(), TURNSTILE_SITE_KEY: 'site-key-stand-in', TURNSTILE_SECRET_KEY: randomUUID() },
      pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') },
    })
  }, 180_000)

  const baseEnv = () => ({ APP_PROFILE: 'local', STOREFRONT_STATIC_ROOT: staticRoot })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await server?.close()
    await fx?.close()
    if (staticRoot) rmSync(staticRoot, { recursive: true, force: true })
  })

  // every request is another visitor address, so the intake's per-address window stays out of these cases
  let visitor = 0
  async function post(host: string, pathname: string, body: object) {
    const res = await sendStorefrontHttp({
      port: server.port,
      hostHeader: host,
      pathname,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: `https://${host}`,
        'x-inquiry-receipt-mode': 'durable-ref',
        'x-real-ip': `203.0.113.${++visitor}`,
      },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: JSON.parse(res.body) as Record<string, unknown> }
  }
  let asked = 0
  const ask = (host: string, sessionId: string) =>
    post(host, '/_api/chat', { sessionId, visitorMessage: 'What is your MOQ and price?', 'cf-turnstile-response': `cf-start-${++asked}` })
  const lead = (host: string, sessionId: string, token: unknown, key: string, turnstile?: string) =>
    post(host, '/_api/inquiry', {
      idempotencyKey: `d5-chat-lead-key-${key}`,
      entryKind: 'AI_CHAT_HANDOFF',
      sessionId,
      leadHandoffToken: token,
      buyerName: 'Lena Buyer',
      buyerEmail: 'lena@buyer-co.example',
      message: 'MOQ for 500 pcs please',
      consent: true,
      ...(turnstile ? { 'cf-turnstile-response': turnstile } : {}),
    })
  const inquiries = (tenant: string) =>
    asPlatform<{ linked: boolean }>('SELECT conversation_id IS NOT NULL AS linked FROM inquiry WHERE tenant_id = $1', [tenant])

  it('answers from the inbox: only that visitor sees it, and only on that tenant', async () => {
    const mine = 'buyer-session-aaaa0001'
    const theirs = 'buyer-session-bbbb0002'
    await ask(HOST_B, mine)
    await ask(HOST_B, theirs)
    const db = createEntryDb(fx.appDriver, 'admin')
    const ownerB = { tenantId: TENANT_B, userId: OWNER_B } as Who
    const ownerA = { tenantId: TENANT_A, userId: OWNER_A } as Who
    const listed = (await loadLiveChat(db, ownerB))?.conversations ?? []
    expect(listed).toHaveLength(2)
    const target = listed.at(-1)?.id as string
    expect(await replyLiveChat(db, ownerA, target, 'wrong tenant')).toBe('not_found')
    expect(await loadLiveChatMessages(db, ownerA, target)).toBe('not_found')
    expect(await replyLiveChat(db, ownerB, target, 'Hello from the team')).toBe('ok')
    const history = async (host: string, sessionId: string) =>
      ((await post(host, '/_api/chat', { sessionId, action: 'history' })).body.messages as { from: string; text: string }[]).map((m) => `${m.from}:${m.text}`)
    expect(await history(HOST_B, mine)).toContain('team:Hello from the team')
    expect((await history(HOST_B, theirs)).join()).not.toContain('Hello from the team')
    expect(await history(HOST_B, theirs)).toHaveLength(2)
    expect(await history(HOST_A_CANONICAL, mine)).toEqual([])
    expect(await history(HOST_B, 'buyer-session-cccc0003')).toEqual([])
  }, 60_000)

  it('stores a new conversation only after the bot check, and asks for it once', async () => {
    const conversations = async () => (await asPlatform<{ n: number }>('SELECT count(*)::int AS n FROM conversation'))[0]?.n
    const before = await conversations()
    const say = (sessionId: string, token?: string) =>
      post(HOST_A_CANONICAL, '/_api/chat', { sessionId, visitorMessage: 'hello', ...(token ? { 'cf-turnstile-response': token } : {}) })
    for (let i = 0; i < 3; i += 1) expect((await say(`made-up-session-00${i}`)).status).toBe(403)
    expect((await say('made-up-session-004', 'not-from-cloudflare')).status).toBe(403)
    expect(await conversations()).toBe(before)
    expect((await say('real-session-000001', 'cf-first-message')).body.stored).toBe(true)
    expect((await say('real-session-000001')).status).toBe(200)
    expect(await conversations()).toBe((before as number) + 1)
  }, 60_000)

  it('takes no chat lead without a stored conversation, even with a good Turnstile token', async () => {
    expect((await lead(HOST_A_CANONICAL, 'never-chatted-000001', undefined, 'no-chat-lead', 'cf-nochat')).status).toBe(403)
    expect(await inquiries(TENANT_A)).toEqual([])
  }, 60_000)

  it.each([
    ['both keys', {}],
    ['the secret key', { TURNSTILE_SITE_KEY: 'site-key-stand-in' }],
    ['the site key', { TURNSTILE_SECRET_KEY: 'secret-stand-in' }],
  ])(
    'stays closed while %s is missing',
    async (_label, keys) => {
      const count = () => asPlatform<{ n: number }>('SELECT count(*)::int AS n FROM message')
      const before = await count()
      const open = server
      server = await startStorefrontServer({
        port: 0,
        host: '127.0.0.1',
        staticRootDir: staticRoot,
        platformSiteRootDomain: ROOT_DOMAIN,
        env: { ...baseEnv(), ...keys },
        pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') },
      })
      try {
        const chat = await ask(HOST_A_CANONICAL, 'buyer-session-keys01')
        expect(chat.status).toBe(503)
        expect(chat.body.leadHandoffToken).toBeUndefined()
        expect((await lead(HOST_A_CANONICAL, 'buyer-session-keys01', 'any.token', 'closed-lead', 'cf-closed')).status).not.toBe(202)
        expect((await lead(HOST_A_CANONICAL, 'buyer-session-keys01', undefined, 'closed-lead-2', 'cf-closed-2')).status).not.toBe(202)
        expect(await count()).toEqual(before)
        expect(await inquiries(TENANT_A)).toEqual([])
      } finally {
        await server.close()
        server = open
      }
    },
    60_000,
  )

  it('needs both tokens, stays within its tenant, caps at 3 per hour and issues nothing when chat is off', async () => {
    const session = 'buyer-session-0001'
    const chat = await ask(HOST_A_CANONICAL, session)
    expect(chat.status).toBe(200)
    const token = chat.body.leadHandoffToken
    expect(typeof token).toBe('string')

    expect((await lead(HOST_A_CANONICAL, session, token, 'only-handoff')).status).toBe(403)
    expect((await lead(HOST_A_CANONICAL, session, token, 'bad-turnstile', 'nope')).status).toBe(403)
    expect((await lead(HOST_A_CANONICAL, session, 'forged.signature', 'bad-handoff', 'cf-unused')).status).toBe(403)
    expect((await lead(HOST_B, session, token, 'other-tenant', 'cf-b')).status).toBe(403)
    expect(await inquiries(TENANT_A)).toEqual([])
    expect(await inquiries(TENANT_B)).toEqual([])

    expect((await lead(HOST_A_CANONICAL, session, token, 'lead-1', 'cf-1')).status).toBe(202)
    expect(await inquiries(TENANT_A)).toEqual([{ linked: true }])
    expect(seen.at(-1)).toBe('cf-1')
    expect((await lead(HOST_A_CANONICAL, session, token, 'reused', 'cf-1')).status).toBe(403)

    expect((await lead(HOST_A_CANONICAL, session, token, 'lead-2', 'cf-2')).status).toBe(202)
    expect((await lead(HOST_A_CANONICAL, session, token, 'lead-3', 'cf-3')).status).toBe(202)
    expect((await lead(HOST_A_CANONICAL, session, token, 'lead-4', 'cf-4')).status).toBe(429)
    expect(await inquiries(TENANT_A)).toHaveLength(3)

    await asPlatform(`UPDATE channel_account SET status = 'DISCONNECTED' WHERE tenant_id = $1`, [TENANT_B])
    const off = await ask(HOST_B, 'buyer-session-0002')
    expect(off.status).toBe(200)
    expect(off.body.leadHandoffToken).toBeUndefined()
    const allowed = await createEntryDb(fx.appDriver, 'edge').asPublic(
      { tenantId: TENANT_B },
      async (tx) => (await tx.query<{ ok: boolean }>(`SELECT d5_chat_lead_allowed(repeat('0', 64)) AS ok`)).rows,
    )
    expect(allowed).toEqual([{ ok: false }])
  }, 60_000)

  it('keeps a colleague-linked and an unassigned chat from SALES when the workspace limits them to their own', async () => {
    const [sales, colleague] = [uid(61), uid(62)]
    for (const user of [sales, colleague]) {
      await asPlatform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2::text)`, [user, `${user}@t3-storefront.test`])
      await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [TENANT_B, user])
    }
    // the case above switched this workspace's chat off
    const db = createEntryDb(fx.appDriver, 'admin')
    await setWebChatEnabled(db, { tenantId: TENANT_B, userId: OWNER_B } as Who, true)
    const as = (userId: string) => ({ tenantId: TENANT_B, userId }) as Who
    const ids: string[] = []
    for (const [n, assignee] of [sales, colleague, null].entries()) {
      const session = `scoped-session-0000${n}`
      const chat = await ask(HOST_B, session)
      if (assignee) {
        expect((await lead(HOST_B, session, chat.body.leadHandoffToken, `scoped-${n}`, `cf-scoped-${n}`)).status).toBe(202)
        await asPlatform(`UPDATE inquiry SET assignee_id = $2 WHERE tenant_id = $1 AND idempotency_key = $3`, [
          TENANT_B,
          assignee,
          `d5-chat-lead-key-scoped-${n}`,
        ])
      }
      const rows = await asPlatform<{ id: string }>(`SELECT id::text AS id FROM conversation WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`, [TENANT_B])
      ids.push(rows[0]?.id as string)
    }
    const [own, others, unassigned] = ids as [string, string, string]
    const listed = async (user: string) => ((await loadLiveChat(db, as(user)))?.conversations ?? []).map((c) => c.id)
    expect(await listed(sales)).toEqual(expect.arrayContaining(ids))
    await asPlatform(`UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1`, [TENANT_B])
    expect(await listed(sales)).toEqual([own])
    expect(await listed(OWNER_B)).toEqual(expect.arrayContaining(ids))
    for (const hidden of [others, unassigned]) {
      expect(await loadLiveChatMessages(db, as(sales), hidden)).toBe('not_found')
      expect(await replyLiveChat(db, as(sales), hidden, 'no')).toBe('not_found')
      expect(await updateLiveChat(db, as(sales), hidden, { handledBy: 'HUMAN' })).toBe('not_found')
    }
    expect(await replyLiveChat(db, as(sales), own, 'mine')).toBe('ok')

    // the lead ties the conversation to the buyer's contact, the export carries the chat, and expiry removes it
    const linked = await asPlatform<{ ok: boolean }>(
      `SELECT c.contact_id IS NOT NULL AND c.contact_id = i.contact_id AS ok FROM conversation c JOIN inquiry i ON i.conversation_id = c.id WHERE c.id = $1`,
      [own],
    )
    expect(linked).toEqual([{ ok: true }])
    const exported = await exportDataset(db, as(OWNER_B), { scope: 'INQUIRIES_LEADS', format: 'JSON', piiRedacted: false })
    expect(exported.content).toContain('USER: mine')
    const masked = await exportDataset(db, as(OWNER_B), { scope: 'INQUIRIES_LEADS', format: 'JSON', piiRedacted: true })
    expect(masked.content).not.toContain('USER: mine')

    const worker = createEntryDb(fx.appDriver, 'worker')
    expect(await purgeExpiredChats(worker)).toBe(0)
    await asPlatform(`UPDATE conversation SET pii_purge_after = current_date - 1, last_message_at = now() - interval '91 days' WHERE id = $1`, [own])
    expect(await purgeExpiredChats(worker)).toBe(1)
    expect(await asPlatform('SELECT 1 FROM message WHERE conversation_id = $1', [own])).toEqual([])
  }, 60_000)
})
