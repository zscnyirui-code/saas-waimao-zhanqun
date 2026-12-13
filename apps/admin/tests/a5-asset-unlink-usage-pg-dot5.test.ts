// @vitest-environment node
// A5-15 / B5-09 / B4-06: logical bytes, not physical usage or billing.
// The only writes are fixture setup, unlinking and cleanup in a throwaway DB.
// Exercise the product readers and the usage page's own refresh control, not a delete API.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as readUsage } from '../src/app/api/merchant/assets/storage-usage/route'
import { GET as readLinks } from '../src/app/api/merchant/products/[productId]/assets/route'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))
vi.mock('next-intl/server', () => ({ getRequestConfig: (callback: unknown) => callback, getLocale: async () => 'zh-CN' }))

const origin = 'https://merchant.example.test'
const endpoint = '/api/merchant/assets/storage-usage'

it('keeps the shared photo after the last unlink and preserves its separately saved edit after catalog cleanup', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected the built-in DOM fixture')
  const tenantId = randomUUID()
  const userId = randomUUID()
  const first = randomUUID()
  const second = randomUUID()
  const original = randomUUID()
  const edit = randomUUID()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'photo-library','Fixture','示例','SG','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'library@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO product(id,tenant_id,name_zh,slug) VALUES ($1,$3,'吊灯','pendant'),($2,$3,'壁灯','wall')", [first, second, tenantId])
      await tx.query(
        `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,derived_from_asset_id) VALUES
          ($2,$1,'IMAGE','UPLOADED','fixture/original.jpg','image/jpeg',3201,repeat('ab',32),NULL),
          ($3,$1,'IMAGE','UPLOADED','fixture/crop.jpg','image/jpeg',1807,repeat('cd',32),$2)`,
        [tenantId, original, edit],
      )
      await tx.query(
        `INSERT INTO asset_rendition(tenant_id,asset_id,purpose,format,width,height,storage_key,mime_type,size_bytes) VALUES
          ($1,$2,'RESPONSIVE','WEBP',640,480,'fixture/one.webp','image/webp',411),
          ($1,$2,'RESPONSIVE','AVIF',640,480,'fixture/one.avif','image/avif',237),
          ($1,$3,'RESPONSIVE','WEBP',320,320,'fixture/crop.webp','image/webp',123)`,
        [tenantId, original, edit],
      )
      await tx.query(
        `INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order,confirmed_by,confirmed_at) VALUES
          ($1,$2,$4,'MAIN',0,$5,now()),($1,$3,$4,'GALLERY',2,$5,now())`,
        [tenantId, first, second, original, userId],
      )
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))
    const db = createEntryDb(fixture.appDriver, 'admin')
    const sessions = vi.spyOn(db, 'asTenant')
    getDb.mockResolvedValue(db)
    async function links(productId: string, linked: boolean) {
      const result = await readLinks(new Request(origin + '/api/merchant/products/' + productId + '/assets'), { params: Promise.resolve({ productId }) })
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toBe('private, no-store')
      const item = {
        assetId: original,
        role: productId === first ? 'MAIN' : 'GALLERY',
        sortOrder: productId === first ? 0 : 2,
        confirmed: true,
        variantId: null,
      }
      expect(await result.json()).toStrictEqual({ items: linked ? [item] : [], nextCursor: null })
    }
    async function unlinkFixture(productId: string) {
      await fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const removed = await tx.query('DELETE FROM product_asset WHERE tenant_id=$1 AND product_id=$2 AND asset_id=$3', [tenantId, productId, original])
        expect(removed.rowCount).toBe(1)
      })
    }

    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const receipts: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        if (request.method !== 'GET' || request.url !== origin + endpoint || request.cache !== 'no-store') throw Error('Unexpected page request')
        const response = await readUsage(request)
        if (response.status !== 200 || response.headers.get('cache-control') !== 'private, no-store')
          throw Error('Unexpected usage response: ' + response.status)
        receipts.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', transport)
      const { createRoot } = await import('react-dom/client')
      const { default: UsagePage } = await import('@/app/assets/usage/page')
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)

      async function verify(
        n: number,
        firstLinked: boolean,
        secondLinked: boolean,
        expected: { assetBytes: string; renditionBytes: string; totalBytes: string },
      ) {
        await links(first, firstLinked)
        await links(second, secondLinked)
        if (n === 1) {
          const page = await UsagePage()
          expect(page.props.current).toBe('/assets/usage')
          await act(async () => root.render(page.props.children))
        } else {
          const refresh = host.querySelector('button')
          if (!refresh) throw Error('Missing refresh control')
          expect(refresh.textContent).toBe('刷新')
          await act(async () => refresh.click())
        }
        await act(async () => {
          await vi.waitFor(() => expect(receipts).toHaveLength(n), { timeout: 5000, interval: 10 })
        })
        expect(receipts[n - 1]).toStrictEqual(expected)
        expect(host.querySelector('[role=alert]')).toBeNull()
        expect(
          Array.from(host.querySelectorAll('[data-slot=data-row]'), (row) => Array.from(row.querySelectorAll('span'), (span) => span.textContent)),
        ).toStrictEqual([
          ['素材', expected.assetBytes],
          ['派生文件', expected.renditionBytes],
          ['合计', expected.totalBytes],
        ])
      }

      try {
        const both = { assetBytes: '5008', renditionBytes: '771', totalBytes: '5779' }
        await verify(1, true, true, both)
        await unlinkFixture(first)
        await verify(2, false, true, both)
        await unlinkFixture(second)
        await verify(3, false, false, both)
        // Only delete the original metadata. Migration 0320 handles the two distinct FK actions.
        await fixture.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          const removed = await tx.query('DELETE FROM asset WHERE tenant_id=$1 AND id=$2', [tenantId, original])
          expect(removed.rowCount).toBe(1)
          const left = await tx.query(
            `SELECT a.id,a.derived_from_asset_id AS parent,r.size_bytes::text AS bytes FROM asset a
            LEFT JOIN asset_rendition r ON r.tenant_id=a.tenant_id AND r.asset_id=a.id WHERE a.tenant_id=$1`,
            [tenantId],
          )
          expect(left.rows).toStrictEqual([{ id: edit, parent: null, bytes: '123' }])
        })
        await verify(4, false, false, { assetBytes: '1807', renditionBytes: '123', totalBytes: '1930' })
        expect(transport).toHaveBeenCalledTimes(4)
        expect(sessions).toHaveBeenCalledTimes(12)
        for (const [ctx] of sessions.mock.calls) expect(ctx).toMatchObject({ actor: 'MEMBER', userId, tenantId, readOnly: true })
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    vi.restoreAllMocks()
    await fixture.close()
  }
}, 120_000)
