// The compiled sites that the preview keeps while links are followed: no more than two of them and not more than fits, none
// longer than a minute, none for a member who may no longer see the pages, and nobody's pushed out by the color changes of
// somebody else. What is kept is seen from outside: whether the site is compiled again, and whether its files can still be
// reached by anything (the garbage collector knows). Real migrations on PGlite, real compiler and server actions.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  /** each compiled site, in order: whose it was, and a file of it that is held weakly */
  compiled: [] as { tenantId: string; file: WeakRef<Uint8Array> }[],
  /** the size of that file */
  bytes: 1000,
}))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/server/merchant-site-compile', async (original) => {
  const real = await original<typeof import('@/server/merchant-site-compile')>()
  return {
    ...real,
    compileAndCutoverStorefrontRelease: (input: Parameters<typeof real.compileAndCutoverStorefrontRelease>[0]) => {
      const { siteEngine } = input.target
      return real.compileAndCutoverStorefrontRelease({
        ...input,
        target: {
          ...input.target,
          siteEngine: {
            ...siteEngine,
            publishStaticRelease: (release: Parameters<typeof siteEngine.publishStaticRelease>[0]) => {
              const photo = new Uint8Array(env.bytes)
              env.compiled.push({ tenantId: input.session.tenantId, file: new WeakRef(photo) })
              return siteEngine.publishStaticRelease({
                ...release,
                files: { ...release.files, 'assets/products/big-photo.png': { content: photo, contentType: 'image/png' } },
              } as typeof release)
            },
          },
        },
      })
    },
  }
})

import { previewLinkAction } from '@/app/editor/preview-actions'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { openPreviewShop, type PreviewShop } from './preview-shop-fixture'

const MINUTE = 60_000
let tdb: TestDb
let shops: PreviewShop[]

beforeAll(async () => {
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  shops = []
  for (const slug of ['kept-one', 'kept-two', 'kept-three', 'kept-four']) shops.push(await openPreviewShop(tdb, db, slug))
}, 180_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})
beforeEach(() => {
  // the clock runs on by itself, and further when a test says so: each test starts long after what the last one left
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  started += 60 * MINUTE
  vi.setSystemTime(started)
  env.bytes = 1000
  env.compiled = []
})
afterEach(() => vi.useRealTimers())
let started = Date.now()

const shop = (n: number) => shops[n] as PreviewShop
/** A member of the shop follows a link in the preview */
async function follow(of: PreviewShop, address = '/products', overrides: Record<string, unknown> = {}, session = of.session) {
  env.session = session
  const { pageId, version } = of.opened
  return previewLinkAction({ pageId, version, locale: 'en', overrides, address })
}
const opens = async (...asked: Parameters<typeof follow>) => {
  const page = await follow(...asked)
  if (!page.ok) throw new Error(page.reason)
  return page.html
}
/** How many compilations the call needs */
const compilesFor = async (run: () => Promise<unknown>) => {
  const before = env.compiled.length
  await run()
  return env.compiled.length - before
}
setFlagsFromString('--expose_gc')
const collect = runInNewContext('gc') as () => void
/** The compiled sites that something still holds */
async function held() {
  for (let n = 0; n < 5; n++) {
    await new Promise((done) => setImmediate(done))
    collect()
  }
  return env.compiled.flatMap(({ file }, n) => (file.deref() ? [n] : []))
}

describe('what is kept', () => {
  it('the pages behind several links come from one compilation, for a minute', async () => {
    expect(await compilesFor(() => opens(shop(0), '/products'))).toBe(1)
    expect(await compilesFor(() => opens(shop(0), '/downloads'))).toBe(0)
    expect(await held()).toEqual([0])
    await vi.advanceTimersByTimeAsync(MINUTE + 1000)
    expect(await compilesFor(() => opens(shop(0), '/products'))).toBe(1)
  }, 60_000)

  it('at most two sites', async () => {
    for (const n of [0, 1, 2, 3]) await opens(shop(n))
    expect(env.compiled).toHaveLength(4)
    const kept = await held()
    expect(kept.length).toBeLessThanOrEqual(2)
    // the one that is being looked at is among them
    expect(kept).toContain(3)
    expect(await compilesFor(() => opens(shop(3), '/downloads'))).toBe(0)
  }, 60_000)

  it('a site that is older than a minute is let go, also when nobody asks for it again', async () => {
    await opens(shop(0))
    await vi.advanceTimersByTimeAsync(MINUTE + 1000)
    await opens(shop(1))
    expect(await held()).toEqual([1])
  }, 60_000)

  it('two sites with 300 MB of photos each are not kept together, and both can be looked at', async () => {
    env.bytes = 300 * 1024 * 1024
    expect(await opens(shop(0))).toContain('Alpha lamp')
    expect(await opens(shop(1))).toContain('Alpha lamp')
    expect((await held()).length).toBeLessThanOrEqual(1)
  }, 60_000)
})

describe('members and shops', () => {
  it('trying many colors keeps one site of that member, and the other shop does not wait for a new one', async () => {
    await opens(shop(0))
    for (const primary of ['#123456', '#234567', '#345678', '#456789', '#56789a']) await opens(shop(1), '/products', { color: { primary } })
    expect(env.compiled).toHaveLength(6)
    expect(await held()).toEqual([0, 5])
    expect(await compilesFor(() => opens(shop(0), '/downloads'))).toBe(0)
  }, 90_000)

  const role = (of: PreviewShop, name: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE membership SET role = $3 WHERE tenant_id = $1 AND user_id = $2', [of.session.tenantId, of.session.userId, name])
    })

  it('a member who may no longer see pages gets none, also not from what is kept', async () => {
    const own = shop(2)
    try {
      await role(own, 'EDITOR')
      expect(await opens(own, '/products')).toContain('Alpha lamp')
      await role(own, 'SALES')
      for (const address of ['/products', '/downloads', '/']) {
        const page = await follow(own, address)
        expect(page.ok, `${address} as SALES`).toBe(false)
        expect(page).not.toHaveProperty('html')
      }
      expect(env.compiled).toHaveLength(1)
      // who may read pages may look at them
      await role(own, 'VIEWER')
      expect(await opens(own, '/products')).toContain('Alpha lamp')
    } finally {
      await role(own, 'OWNER')
    }
  }, 60_000)

  it('a member of another shop gets nothing of this one, also while it is kept', async () => {
    await opens(shop(0))
    const page = await follow(shop(0), '/products', {}, shop(1).session)
    expect(page.ok).toBe(false)
    expect(page).not.toHaveProperty('html')
    expect(env.compiled).toHaveLength(1)
  }, 60_000)
})
