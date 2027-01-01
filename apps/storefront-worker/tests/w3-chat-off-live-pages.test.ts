// A shop that switches its website chat off while its pages are online: they were published with the built-in chat in them,
// and the next publish may be weeks away. The storefront serves them with the chat hidden and takes no message. Real server
// over HTTP, real migrations (PGlite with row level security), pages from the real compiler, the real switch.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { hideBuiltinChat } from '../src/chat-switch.ts'
import { addChatwootWidget, CHATWOOT_BOOTSTRAP_PATH } from '../src/chatwoot-widget.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'
import { files, published } from './w3-chat-pages.ts'

// Loaded at run time: a static import would make this app's type check compile admin's '@/...' paths
const { setWebChatEnabled } = (await import(/* @vite-ignore */ fileURLToPath(new URL('../../admin/src/server/web-chat-pg.ts', import.meta.url)))) as {
  setWebChatEnabled: (db: unknown, who: { tenantId: string; userId: string }, enabled: boolean) => Promise<void>
}

// This app is checked without the types of a browser: what the check below uses of one
interface Part {
  readonly className: string
  readonly parentElement: Part | null
  setAttribute(name: string, value: string): void
}
interface Box {
  readonly document: { write(html: string): void; querySelectorAll(parts: string): Iterable<Part> }
  getComputedStyle(element: Part): { readonly display: string }
  happyDOM: { abort(): Promise<void> }
}
const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: { url: string; settings: Record<string, unknown> }) => Box
}

const ROOT_DOMAIN = 'sites.neutral-host.test'
const CHATWOOT = 'https://inbox.neutral-host.test'
/** As long as the storefront may remember what it was told about a shop */
const REMEMBERED_MS = 30_000
type Edge = ReturnType<typeof createEntryDb>
type Kind = 'built-in' | 'inbox' | 'none'
interface Shop {
  tenantId: string
  owner: string
  host: string
  prefix: string
  token: string | null
}
interface Bench {
  tdb: TestDb
  root: string
  /** with and without the address of the Chatwoot server */
  servers: Record<'with Chatwoot' | 'without Chatwoot' | 'with the bot check', RunningStorefrontServer>
  /** which questions to the database fail just now */
  failing: (sql: string | null) => boolean
}

// ---------------------------------------------------------------- the pages, published while chat was on

const PAGES: [string, string][] = [
  ['/', 'index.html'],
  ['/contact', 'contact/index.html'],
  ['/talk', 'talk/index.html'],
  ['/zh-CN/', 'zh-CN/index.html'],
  ['/zh-CN/contact', 'zh-CN/contact/index.html'],
  ['/zh-CN/talk', 'zh-CN/talk/index.html'],
]

// ---------------------------------------------------------------- shops and servers

const as =
  (bench: Bench) =>
  async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    bench.tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

async function startBench(upTo?: string): Promise<Bench> {
  const migrations = loadMigrations().filter((f) => !upTo || f.name < upTo)
  const tdb = await createTestDb({ engine: 'pglite', files: migrations, cache: false })
  const root = mkdtempSync(path.join(tmpdir(), 'w3-chat-off-'))
  const bench = { tdb, root, failing: () => false } as unknown as Bench
  const real = createEntryDb(tdb.appDriver, 'edge')
  const fail = (sql: string | null) => {
    if (bench.failing(sql)) throw new Error('the database is away')
  }
  const edgeDb = {
    ...real,
    asPublic: async (ctx: Parameters<Edge['asPublic']>[0], work: (tx: never) => Promise<unknown>) => {
      fail(null)
      return real.asPublic(ctx, (tx) =>
        work({
          ...tx,
          query: async (sql: string, params?: unknown[]) => {
            fail(sql)
            return tx.query(sql, params)
          },
        } as never),
      )
    },
  } as Edge
  const start = (env: Record<string, string>) =>
    startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      staticRootDir: root,
      platformSiteRootDomain: ROOT_DOMAIN,
      env: { APP_PROFILE: 'local', STOREFRONT_STATIC_ROOT: root, ...env },
      pgEdge: { edgeDb },
    })
  const keys = { TURNSTILE_SITE_KEY: 'site-key-stand-in', TURNSTILE_SECRET_KEY: randomUUID() }
  bench.servers = {
    'with Chatwoot': await start({ CHATWOOT_BASE_URL: CHATWOOT }),
    'without Chatwoot': await start({}),
    'with the bot check': await start(keys),
  }
  return bench
}
async function stopBench(bench: Bench | undefined): Promise<void> {
  for (const server of Object.values(bench?.servers ?? {})) await server.close()
  await bench?.tdb.close()
  if (bench) rmSync(bench.root, { recursive: true, force: true })
}

let opened = 0
/** A shop whose pages are online, with its chat on */
async function openShop(bench: Bench, kind: Kind): Promise<Shop> {
  const platform = as(bench)
  const n = ++opened
  const [tenantId, owner, siteId, specId, releaseId, reportId] = Array.from({ length: 6 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ]
  const shop: Shop = { tenantId, owner, host: `chat-off-${n}.${ROOT_DOMAIN}`, prefix: `releases/${tenantId}/${releaseId}/`, token: null }
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [owner, `owner-${n}@chat-off.test`])
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Chat Off', 'Chat Off', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, `chat-off-${n}`],
  )
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, owner])
  await platform("INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'], 'LIVE')", [siteId, tenantId])
  await platform(
    `INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
     VALUES ($1, $2, $3, 1, '1.0', '{"pages":[]}', 'OWNER', $4, 'APPROVED')`,
    [specId, tenantId, siteId, owner],
  )
  await platform(
    `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, settings_snapshot, change_summary, published_by)
     VALUES ($1, $2, $3, $4, '{"schemaVersion":1}', '[]', $5)`,
    [releaseId, tenantId, siteId, specId, owner],
  )
  await platform("INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1, $2, $3, 'chat-off')", [reportId, tenantId, releaseId])
  await platform("UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1", [reportId])
  await platform("UPDATE site_release SET qa_report_id = $2, status = 'READY', storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1", [
    releaseId,
    reportId,
    shop.prefix,
  ])
  await platform("UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1", [releaseId])
  await platform('UPDATE site SET current_release_id = $1 WHERE id = $2', [releaseId, siteId])
  await platform("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, $4, 'NORMAL')", [
    shop.host,
    tenantId,
    siteId,
    releaseId,
  ])
  const write = (file: string, body: string | Uint8Array) => {
    const target = path.join(bench.root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, body)
  }
  write(`routes/${shop.host}.json`, JSON.stringify({ hostname: shop.host, tenantId, releaseId, storagePrefix: shop.prefix }))
  for (const [name, { content, contentType }] of Object.entries(files)) {
    write(`objects/${shop.prefix}${name}`, content)
    write(`objects/${shop.prefix}${name}.__meta__.json`, JSON.stringify({ tenantId, contentType }))
  }
  if (kind === 'built-in') await turn(bench, shop, true)
  if (kind === 'inbox') {
    const id = randomUUID()
    shop.token = id.replaceAll('-', '').slice(0, 24)
    await platform("INSERT INTO channel_account (id, tenant_id, channel, label) VALUES ($1, $2, 'WEB_CHAT', 'Website chat')", [id, tenantId])
    await platform("UPDATE channel_account SET hub_inbox_id = $2, chatwoot_website_token = $3, status = 'ACTIVE' WHERE id = $1", [id, `inbox-${n}`, shop.token])
  }
  return shop
}
const turn = (bench: Bench, shop: Shop, on: boolean) =>
  setWebChatEnabled(createEntryDb(bench.tdb.appDriver, 'admin'), { tenantId: shop.tenantId, userId: shop.owner }, on)
/** The time after which the storefront has to ask again */
const wait = () => vi.setSystemTime(Date.now() + REMEMBERED_MS + 1)

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
  bytes: number
}
function send(server: RunningStorefrontServer, shop: Shop, pathname: string, method = 'GET', body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers =
      body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), origin: `https://${shop.host}` }
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: server.port,
        path: pathname,
        method,
        headers: { host: shop.host, 'x-real-ip': `203.0.113.${(++asked % 250) + 1}`, ...headers },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const all = Buffer.concat(chunks)
          const { date: _date, ...rest } = res.headers
          resolve({ status: res.statusCode ?? 0, headers: rest, body: all.toString('utf8'), bytes: all.length })
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}
let asked = 0

// ---------------------------------------------------------------- what a visitor sees

const CHAT_PARTS = '.buyer-chat-fab, #buyer-chat-dialog, [data-chat-open], .block-chat-launcher'
/**
 * The parts of the built-in chat that a visitor can see or reach with the keyboard: those that neither they nor anything
 * around them is taken out of the page. The window counts as opened, which hides it from nobody.
 */
function visible(html: string, parts = CHAT_PARTS): string[] {
  const styled = html.replace(/<link rel="stylesheet" href="\/([^"]+)">/g, (_tag, file: string) => `<style>${published(file)}</style>`)
  const window = new PageWindow({
    url: `https://any.${ROOT_DOMAIN}/`,
    settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  })
  try {
    window.document.write(styled)
    for (const dialog of window.document.querySelectorAll('dialog')) dialog.setAttribute('open', '')
    const gone = (element: Part | null): boolean => element !== null && (window.getComputedStyle(element).display === 'none' || gone(element.parentElement))
    return [...window.document.querySelectorAll(parts)].filter((part) => !gone(part)).map((part) => part.className)
  } finally {
    void window.happyDOM.abort()
  }
}
const isTalk = (file: string) => file.endsWith('talk/index.html')
const EVERYWHERE = ['buyer-chat-fab', 'buyer-chat-dialog']

/** A page as it is when chat is on: as published, or with Chatwoot in place of the built-in window */
const asToday = (shop: Shop, file: string, server: string) =>
  shop.token && server === 'with Chatwoot' ? addChatwootWidget(published(file), CHATWOOT, shop.token) : published(file)

function expectNoChat(answer: Answer, file: string, status = 200): void {
  expect.soft(answer.status, file).toBe(status)
  expect.soft(visible(answer.body), file).toEqual([])
  // nor Chatwoot, nor leave to load it
  expect.soft(answer.body, file).not.toContain(CHATWOOT_BOOTSTRAP_PATH)
  expect.soft(String(answer.headers['content-security-policy']), file).not.toContain(CHATWOOT)
  // the policy of the page has to allow the way it is hidden
  expect.soft(String(answer.headers['content-security-policy']), file).toMatch(/style-src [^;]*'unsafe-inline'/)
  // everything else is there: the heading and the inquiry form of the page
  const heading = />([^<]+)<\/h[12]>/.exec(published(file))?.[1] as string
  expect.soft(answer.body, file).toContain(heading)
  const form = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'
  expect.soft(visible(answer.body, form).length, file).toBe(visible(published(file), form).length)
  const length = answer.headers['content-length']
  if (length !== undefined) expect.soft(Number(length), file).toBe(answer.bytes)
}

let bench: Bench
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // stands in for Cloudflare: every token that starts with "cf-" passes
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: URLSearchParams }) =>
    Response.json({ success: (init.body.get('response') ?? '').startsWith('cf-') }),
  )
  bench = await startBench()
}, 180_000)
afterEach(() => {
  bench.failing = () => false
})
afterAll(async () => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  await stopBench(bench)
})

const SERVERS = ['with Chatwoot', 'without Chatwoot'] as const
const CASES = (['built-in', 'inbox'] as const).flatMap((kind) => SERVERS.map((server) => [kind, server] as const))

it('the published pages have the chat in sight: the check below would see it', () => {
  for (const [, file] of PAGES) {
    const seen = visible(published(file))
    expect(seen, file).toEqual(expect.arrayContaining(EVERYWHERE))
    expect(
      seen.filter((name) => name.includes('block-chat-launcher')),
      file,
    ).toHaveLength(isTalk(file) ? 2 : 0)
  }
})

describe.each(CASES)('pages that were online before the switch, in a shop with the %s chat, on a server %s', (kind, server) => {
  it('show no chat once it is off, and are as before once it is on again', async () => {
    const shop = await openShop(bench, kind)
    const at = bench.servers[server]
    const before = new Map<string, Answer>()
    for (const [address, file] of PAGES) {
      const answer = await send(at, shop, address)
      expect(answer.status, file).toBe(200)
      expect(answer.body === asToday(shop, file, server), file).toBe(true)
      before.set(file, answer)
    }

    await turn(bench, shop, false)
    wait()
    for (const [address, file] of PAGES) {
      const answer = await send(at, shop, address)
      expectNoChat(answer, file)
      // a browser or a proxy must not take the page it has for this one
      const etag = before.get(file)?.headers.etag
      if (etag !== undefined) expect.soft(answer.headers.etag, file).not.toBe(etag)
    }

    await turn(bench, shop, true)
    wait()
    for (const [address, file] of PAGES) expect(await send(at, shop, address), file).toEqual(before.get(file))
  }, 90_000)

  it('leaves everything that is not a page as it was: scripts, styles, lists, HEAD, a missing page and the files themselves', async () => {
    const shop = await openShop(bench, kind)
    const at = bench.servers[server]
    const assets = Object.keys(files).filter((name) => /^assets\/.*\.(css|js)$/.test(name))
    expect(assets.some((name) => name.includes('buyer-chat-widget'))).toBe(true)
    const others = async () => {
      const answers: Record<string, Answer> = {}
      for (const name of [...assets, 'robots.txt', 'sitemap.xml']) answers[name] = await send(at, shop, `/${name}`)
      for (const [address] of PAGES) answers[`HEAD ${address}`] = await send(at, shop, address, 'HEAD')
      return answers
    }
    const onDisk = () => {
      const folder = path.join(bench.root, 'objects', shop.prefix)
      return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort()
        .map((file) => `${file} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`)
    }
    const before = await others()
    const stored = onDisk()
    for (const name of assets) expect(before[name]?.status, name).toBe(200)
    expect(before['HEAD /']).toMatchObject({ status: 200, body: '' })

    await turn(bench, shop, false)
    wait()
    await send(at, shop, '/')
    expect(await others()).toEqual(before)
    expect((await send(at, shop, '/no-such-page')).status).toBe(404)
    expect(onDisk()).toEqual(stored)
  }, 90_000)
})

it('hides the chat as well where the storefront adds the bot check to the forms', async () => {
  const shop = await openShop(bench, 'built-in')
  await turn(bench, shop, false)
  for (const [address, file] of PAGES) expectNoChat(await send(bench.servers['with the bot check'], shop, address), file)
}, 60_000)

it.each(SERVERS)(
  'a shop that never had a chat is served its pages byte for byte, on a server %s',
  async (server) => {
    const shop = await openShop(bench, 'none')
    for (const [address, file] of PAGES) expect((await send(bench.servers[server], shop, address)).body === published(file), file).toBe(true)
    wait()
    expect((await send(bench.servers[server], shop, '/')).body === published('index.html')).toBe(true)
  },
  60_000,
)

describe.each(SERVERS)('the page for an address that does not exist, on a server %s', (server) => {
  const missing = (shop: Shop) => send(bench.servers[server], shop, '/no-such-page')

  it.each(['built-in', 'inbox'] as const)(
    'is still a 404 and shows no chat once it is off, in a shop with the %s chat',
    async (kind) => {
      expect(visible(published('404.html'))).toEqual(expect.arrayContaining(EVERYWHERE))
      const shop = await openShop(bench, kind)
      await turn(bench, shop, false)
      expectNoChat(await missing(shop), '404.html', 404)
    },
    60_000,
  )

  it('is a 404 as published in a shop that never had a chat', async () => {
    const answer = await missing(await openShop(bench, 'none'))
    expect(answer.status).toBe(404)
    expect(answer.body === published('404.html')).toBe(true)
  }, 60_000)
})

describe('the page for an address that does not exist, where chat goes through Chatwoot', () => {
  const ask = (shop: Shop, address: string) => send(bench.servers['with Chatwoot'], shop, address)

  it('gets Chatwoot in place of the built-in window, and is still a 404', async () => {
    const shop = await openShop(bench, 'inbox')
    const answer = await ask(shop, '/no-such-page')
    expect(answer.status).toBe(404)
    expect(answer.body).toContain(`src="${CHATWOOT_BOOTSTRAP_PATH}"`)
    expect(answer.body).toContain(`data-chatwoot-token="${shop.token}"`)
    expect(answer.headers['content-security-policy']).toMatch(new RegExp(`script-src [^;]*${CHATWOOT}`))
    expect(visible(answer.body)).toEqual([])
    const length = answer.headers['content-length']
    if (length !== undefined) expect(Number(length)).toBe(answer.bytes)
  }, 60_000)

  it('names no other shop: two shops asked in turn and at once, pages and missing pages', async () => {
    const [a, b] = [await openShop(bench, 'inbox'), await openShop(bench, 'inbox')]
    const visits: [Shop, Shop, string][] = ['/', '/no-such-page', '/talk', '/zh-CN/talk', '/no-such-page', '/'].flatMap((address): [Shop, Shop, string][] => [
      [a, b, address],
      [b, a, address],
    ])
    const check = (answer: Answer, [own, other, address]: [Shop, Shop, string]) => {
      expect.soft(answer.body, address).toContain(`data-chatwoot-token="${own.token}"`)
      expect.soft(answer.body.includes(String(other.token)), address).toBe(false)
    }
    for (const visit of visits) check(await ask(visit[0], visit[2]), visit)
    const together = await Promise.all(visits.map(([own, , address]) => ask(own, address)))
    for (const [i, answer] of together.entries()) check(answer, visits[i] as [Shop, Shop, string])
  }, 60_000)

  it('is left alone in a shop with the built-in chat or none, and carries no Chatwoot once an inbox shop is off', async () => {
    for (const kind of ['built-in', 'none'] as const) {
      const answer = await ask(await openShop(bench, kind), '/no-such-page')
      expect(answer.status).toBe(404)
      expect(answer.body === published('404.html'), kind).toBe(true)
      expect(String(answer.headers['content-security-policy'])).not.toContain(CHATWOOT)
    }
    const off = await openShop(bench, 'inbox')
    await turn(bench, off, false)
    for (const [address, file] of [...PAGES, ['/no-such-page', '404.html']] as [string, string][]) {
      const answer = await ask(off, address)
      expect(answer.body === hideBuiltinChat(published(file)), file).toBe(true)
      expect(String(answer.headers['content-security-policy'])).not.toContain(CHATWOOT)
    }
  }, 60_000)
})

it.each(SERVERS)(
  'the chat stays hidden while a new inbox of a switched-off shop does not work yet, on a server %s',
  async (server) => {
    const shop = await openShop(bench, 'built-in')
    await turn(bench, shop, false)
    const id = randomUUID()
    await as(bench)("INSERT INTO channel_account (id, tenant_id, channel, label, hub_inbox_id) VALUES ($1, $2, 'WEB_CHAT', 'Website chat', $3)", [
      id,
      shop.tenantId,
      `inbox-${id}`,
    ])
    for (const [address, file] of PAGES) expectNoChat(await send(bench.servers[server], shop, address), file)
    // once it works the shop has a chat again
    await as(bench)("UPDATE channel_account SET status = 'ACTIVE' WHERE id = $1", [id])
    wait()
    expect((await send(bench.servers[server], shop, '/')).body === published('index.html')).toBe(true)
  },
  60_000,
)

it.each(SERVERS)(
  'the chat is back once it is switched on again, also while the inbox of the shop does not work, on a server %s',
  async (server) => {
    const shop = await openShop(bench, 'inbox')
    await as(bench)("UPDATE channel_account SET status = 'ERROR', last_error = 'hub_unreachable' WHERE tenant_id = $1", [shop.tenantId])
    await turn(bench, shop, false)
    for (const [address, file] of PAGES) expectNoChat(await send(bench.servers[server], shop, address), file)
    await turn(bench, shop, true)
    wait()
    // the built-in chat stands in, and keeps what a visitor writes: no Chatwoot while the inbox is broken
    const message = JSON.stringify({ sessionId: `visitor-${shop.tenantId}`, visitorMessage: 'Hello', 'cf-turnstile-response': 'cf-back' })
    const answer = await send(bench.servers['with the bot check'], shop, '/_api/chat', 'POST', message)
    expect.soft({ status: answer.status, body: JSON.parse(answer.body) }).toMatchObject({ status: 200, body: { stored: true } })
    for (const [address, file] of PAGES) expect.soft((await send(bench.servers[server], shop, address)).body === published(file), file).toBe(true)
    await as(bench)("UPDATE channel_account SET status = 'ACTIVE', last_error = NULL WHERE tenant_id = $1 AND chatwoot_website_token IS NOT NULL", [
      shop.tenantId,
    ])
    wait()
    for (const [address, file] of PAGES) expect.soft((await send(bench.servers[server], shop, address)).body === asToday(shop, file, server), file).toBe(true)
  },
  60_000,
)

describe.each(CASES)('two shops with the %s chat on one server %s, one of them off', (kind, server) => {
  const look = async (shops: [Shop, boolean][], together = false) => {
    const at = bench.servers[server]
    const check = (answer: Answer, [shop, off]: [Shop, boolean]) => {
      if (off) expectNoChat(answer, 'index.html')
      else expect.soft(answer.body === asToday(shop, 'index.html', server), 'the shop that is on').toBe(true)
    }
    if (together) return (await Promise.all(shops.map(([shop]) => send(at, shop, '/')))).forEach((answer, i) => void check(answer, shops[i] as [Shop, boolean]))
    for (const entry of shops) check(await send(at, entry[0], '/'), entry)
  }
  it.each(['the one that is off', 'the one that is on', 'neither'])(
    'only that one changes when %s is asked for first',
    async (first) => {
      const on = await openShop(bench, kind)
      const off = await openShop(bench, kind)
      await turn(bench, off, false)
      const shops: [Shop, boolean][] = [
        [off, true],
        [on, false],
      ]
      if (first === 'the one that is on') shops.reverse()
      await look(shops, first === 'neither')
      // and again, from what the storefront remembers
      await look(shops)
      // now the other way round
      await turn(bench, off, true)
      await turn(bench, on, false)
      wait()
      await look([
        [off, false],
        [on, true],
      ])
    },
    60_000,
  )
})

describe('a database that cannot tell', () => {
  const AWAY: [string, (sql: string | null) => boolean][] = [
    ['does not answer at all', () => true],
    ['refuses the questions about chat', (sql) => sql !== null && /d5_/.test(sql)],
  ]
  it.each(AWAY.flatMap(([name, failing]) => CASES.map(([kind, server]) => [name, kind, server, failing] as const)))(
    '%s: the page of a shop with the %s chat is served as published, on a server %s, and the chat is hidden once it answers',
    async (_name, kind, server, failing) => {
      const shop = await openShop(bench, kind)
      await turn(bench, shop, false)
      bench.failing = failing
      const answer = await send(bench.servers[server], shop, '/')
      expect(answer.status).toBe(200)
      expect(answer.body === published('index.html')).toBe(true)
      bench.failing = () => false
      wait()
      expectNoChat(await send(bench.servers[server], shop, '/'), 'index.html')
    },
    60_000,
  )

  it('has not had migration 1453 yet: the page is served as published', async () => {
    const old = await startBench('1453')
    try {
      const shop = await openShop(old, 'built-in')
      await turn(old, shop, false)
      for (const server of SERVERS)
        for (const [address, file] of PAGES) {
          const answer = await send(old.servers[server], shop, address)
          expect(answer.status, file).toBe(200)
          expect(answer.body === published(file), file).toBe(true)
        }
    } finally {
      await stopBench(old)
    }
  }, 120_000)
})

describe('a message to a shop whose chat is off', () => {
  const say = async (shop: Shop, sessionId: string, more: object = {}) => {
    const answer = await send(
      bench.servers['with the bot check'],
      shop,
      '/_api/chat',
      'POST',
      JSON.stringify({ sessionId, visitorMessage: 'What is your MOQ and price?', 'cf-turnstile-response': `cf-${++asked}`, ...more }),
    )
    expect(answer.headers['x-robots-tag']).toBe('noindex, nofollow')
    return { status: answer.status, body: JSON.parse(answer.body) as Record<string, unknown> }
  }
  const stored = (shop: Shop) =>
    as(bench)(
      `SELECT (SELECT count(*)::int FROM conversation WHERE tenant_id = $1) AS conversations,
              (SELECT count(*)::int FROM message WHERE tenant_id = $1) AS messages,
              (SELECT count(*)::int FROM inquiry WHERE tenant_id = $1) AS inquiries`,
      [shop.tenantId],
    )
  const CLOSED = { status: 503, body: { code: 'service_unavailable', message: 'Chat is not available on this site' } }

  it.each(['built-in', 'inbox'] as const)(
    'is turned away and not stored, in a shop with the %s chat; what was said before can still be read',
    async (kind) => {
      const shop = await openShop(bench, kind)
      const other = await openShop(bench, kind)
      const known = `visitor-known-${shop.tenantId}`
      expect(await say(shop, known)).toMatchObject({ status: 200, body: { stored: true } })
      const before = await stored(shop)
      const history = await say(shop, known, { action: 'history' })
      expect(history.body.messages).toHaveLength(2)

      await turn(bench, shop, false)
      // the whole answer: no automatic reply and no token for a lead in it
      expect(await say(shop, known)).toEqual(CLOSED)
      expect(await say(shop, `visitor-new-${shop.tenantId}`)).toEqual(CLOSED)
      expect(await stored(shop)).toEqual(before)
      expect(await say(shop, known, { action: 'history' })).toEqual(history)
      // the same visitor is answered by another shop
      expect(await say(other, known)).toMatchObject({ status: 200, body: { stored: true } })

      await turn(bench, shop, true)
      expect(await say(shop, known)).toMatchObject({ status: 200, body: { stored: true } })
    },
    60_000,
  )

  // Nobody switched these off, and still nobody would read the message: no promise that somebody will
  it.each<[string, Kind, string | null]>([
    ['whose only inbox has an error', 'inbox', "status = 'ERROR', last_error = 'hub_unreachable'"],
    ['whose only inbox is not connected yet', 'inbox', "status = 'PENDING'"],
    ['that never had a chat', 'none', null],
  ])(
    'is turned away in a shop %s, and not stored',
    async (_name, kind, change) => {
      const shop = await openShop(bench, kind)
      const other = await openShop(bench, 'inbox')
      if (change?.includes('PENDING')) {
        // as the platform leaves it before the connection is made
        const [row] = await as(bench)<{ hub_inbox_id: string }>('DELETE FROM channel_account WHERE tenant_id = $1 RETURNING hub_inbox_id', [shop.tenantId])
        await as(bench)(
          "INSERT INTO channel_account (tenant_id, channel, label, hub_inbox_id, chatwoot_website_token) VALUES ($1, 'WEB_CHAT', 'Website chat', $2, $3)",
          [shop.tenantId, row?.hub_inbox_id, shop.token],
        )
      } else if (change) await as(bench)(`UPDATE channel_account SET ${change} WHERE tenant_id = $1`, [shop.tenantId])
      const visitor = `visitor-${shop.tenantId}`
      for (const visitorMessage of ['What is your MOQ and price?', 'Hello', '在线咨询报价'])
        for (const locale of ['en', 'zh-CN', 'zh-TW'])
          expect.soft(await say(shop, visitor, { visitorMessage, locale }), `${visitorMessage} ${locale}`).toEqual(CLOSED)
      expect(await stored(shop)).toEqual([{ conversations: 0, messages: 0, inquiries: 0 }])
      expect(await say(other, visitor)).toMatchObject({ status: 200, body: { stored: true } })
    },
    60_000,
  )

  it('is turned away as well when the storefront cannot learn that the chat is off', async () => {
    const shop = await openShop(bench, 'built-in')
    await turn(bench, shop, false)
    bench.failing = (sql) => Boolean(sql?.includes('d5_web_chat_switched_off'))
    expect(await say(shop, `visitor-${shop.tenantId}`)).toEqual(CLOSED)
    expect(await stored(shop)).toEqual([{ conversations: 0, messages: 0, inquiries: 0 }])
  }, 60_000)

  it('is answered as before where it is stored: by the chat, by a person, and with a limit', async () => {
    const shop = await openShop(bench, 'inbox')
    const visitor = `visitor-${shop.tenantId}`
    const first = await say(shop, visitor)
    expect(first).toMatchObject({ status: 200, body: { stored: true, mode: 'LEAD_CAPTURE_PROMPT', leadHandoffToken: expect.any(String) } })
    expect(String(first.body.replyText).length).toBeGreaterThan(0)

    await as(bench)("UPDATE conversation SET handled_by = 'HUMAN' WHERE tenant_id = $1", [shop.tenantId])
    const human = await say(shop, visitor)
    expect(human).toMatchObject({ status: 200, body: { stored: true, mode: 'HANDOFF_TO_COLLEAGUE', replyText: '' } })
    expect(human.body).not.toHaveProperty('leadHandoffToken')

    for (let i = 2; i < 20; i++) expect((await say(shop, visitor)).status).toBe(200)
    const before = await stored(shop)
    expect(await say(shop, visitor)).toEqual({ status: 429, body: { code: 'rate_limited', message: 'Too many chat messages, try again later' } })
    expect(await stored(shop)).toEqual(before)
  }, 60_000)
})
