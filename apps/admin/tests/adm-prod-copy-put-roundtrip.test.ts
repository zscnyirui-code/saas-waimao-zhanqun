// B4-07：首建能保存的最大文案，带完整已读快照仍应能纠正。只用合成商户、隔离全迁移库和进程内请求。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { MerchantProductCopy as Copy } from '@platform/db-repositories/merchant-product-copy'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET, PUT } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const tenantId = randomUUID(),
  userId = randomUUID()
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  currentSession.mockResolvedValue({ tenantId, userId })
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'boundary-fixture','Sample','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sample-editor@example.test','Sample')", [userId])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'EDITOR')", [tenantId, userId])
  })
}, 120000)
afterAll(async () => {
  await fixture?.close()
})

const small: Copy = { locale: 'en', title: 'x', description: '', sellingPoints: [], applications: [] }
const body = (expected: Copy | null, next: Copy) => JSON.stringify({ expected, next })
const utf8 = new TextEncoder()
const size = (s: string) => utf8.encode(s).byteLength
function full(title: string): Copy {
  const copy = { ...small, title }
  const bytes = 65536 - size(body(null, copy))
  return { ...copy, description: '灯'.repeat(Math.floor(bytes / 3)) + 'x'.repeat(bytes % 3) }
}
const invalid = { error: 'invalid_input' }
const saved = { changed: true }
async function draft() {
  const productId = randomUUID(),
    origin = 'https://merchant.example.test'
  const url = origin + '/api/merchant/products/' + productId + '/copy/en'
  const params = Promise.resolve({ productId, locale: 'en' })
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug,status) VALUES($1,$2,'样品',$3,'DRAFT')", [
      tenantId,
      productId,
      'item-' + productId.slice(0, 12),
    ])
  })
  async function read(want: Copy): Promise<Copy> {
    const res = await GET(new Request(url), { params })
    expect(res.status).toBe(200)
    const result = await res.json()
    expect(result).toStrictEqual({ copy: want })
    return result.copy
  }
  async function write(raw: string, status: number, want: unknown) {
    // 在首个多字节字符内部切块；若超出总上限，最后多出的一字节单独送达。
    const bytes = utf8.encode(raw)
    const split = Math.max(1, bytes.findIndex((value) => value >= 128) + 1)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split))
        controller.enqueue(bytes.subarray(split, 131072))
        if (bytes.length > 131072) controller.enqueue(bytes.subarray(131072))
        controller.close()
      },
    })
    const init: RequestInit & { duplex: 'half' } = { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, duplex: 'half', body: stream }
    const res = await PUT(new Request(url, init), { params })
    expect(res.status).toBe(status)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toStrictEqual(want)
  }
  return { read, write }
}

it('首建恰好 65536 字节后可带原值改短；原基线过期仍报 conflict', async () => {
  const { read, write } = await draft(),
    old = full('A')
  expect(size(body(null, old))).toBe(65536)
  await write(body(null, old), 200, saved)
  const expected = await read(old)
  expect(size(body(expected, small))).toBeGreaterThan(65536)
  await write(body(expected, small), 200, saved)
  await read(small)
  await write(body(expected, full('C')), 409, { error: 'conflict' })
  await read(small)
})
it('完整双快照按实际 UTF-8 流计数，131073 字节拒绝且不写，131072 字节可保存并回读', async () => {
  const { read, write } = await draft(),
    old = full('A'),
    next = full('B')
  await write(body(null, old), 200, saved)
  const raw = body(await read(old), next)
  const exact = raw + ' '.repeat(131072 - size(raw))
  expect(size(exact)).toBe(131072)
  expect(size(body(null, next))).toBe(65536)
  await write(exact + ' ', 413, invalid)
  await read(old)
  await write(exact, 200, saved)
  await read(next)
  await write(exact, 200, { changed: false })
  await read(next)
})
it('首次请求本身与每次新快照的独立首建体都限 65536 字节，不能借基线额度扩大新文案', async () => {
  const { read, write } = await draft()
  const first = body(null, small)
  await write(first + ' '.repeat(65537 - size(first)), 413, invalid)
  await write(first, 200, saved)
  const next = { ...full('B'), title: 'BB' }
  expect(size(body(null, next))).toBe(65537)
  const update = body(await read(small), next)
  expect(size(update)).toBeLessThan(131072)
  await write(update, 413, invalid)
  await read(small)
})
