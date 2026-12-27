// G1-01：产品文件随版本发布，下载页链接带文件编号；买家下载时记一条带文件编号的事件，只记在本工作区。
import { request } from 'node:http'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readBuyerActions } from '@/server/analytics-measurements'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease } from '@/server/merchant-site-compile'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

const id = (kind: string, n: number) => `d403000${kind}-0000-4000-8000-00000000000${n}`
const session = { tenantId: id('1', 1), userId: id('2', 1), role: 'OWNER' }
const KEY = 'tenants/dl-1/files/lamp-spec.pdf'
// 产品资料背后是内部文件；证书的展示件背后是没改成公开的原件。
const INTERNAL_KEY = 'tenants/dl-1/files/internal-manual.pdf'
const CERT_KEY = 'tenants/dl-1/files/cert-original.pdf'
const BYTES = new TextEncoder().encode('%PDF-1.4 lamp datasheet')
const STOREFRONT_SERVER = path.resolve(__dirname, '../../storefront-worker/src/server-runtime.ts')
let fx: TestDb
const mocks = vi.hoisted(() => ({ db: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.db }))
let server: { port: number; close(): Promise<void> }
const hosts: string[] = []
let releaseFiles: string[] = []

const OPTED_IN = `sp_buyer_consent=${encodeURIComponent(JSON.stringify({ v: 1, n: 1, a: 1 }))}`
const get = (n: number, urlPath: string, cookie = OPTED_IN) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const headers = { host: hosts[n - 1], cookie, 'user-agent': 'Mozilla/5.0 Chrome/141.0 Safari/537.36' }
    const req = request({ host: '127.0.0.1', port: server.port, path: urlPath, headers }, (res) => {
      let text = ''
      res.on('data', (chunk) => {
        text += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    req.on('error', reject)
    req.end()
  })
const downloads = async (n: number) => {
  await new Promise((r) => setTimeout(r, 800))
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ asset_id: string; page_path: string }>(
        "SELECT asset_id, page_path FROM analytics_event WHERE tenant_id = $1 AND event_type = 'FILE_DOWNLOAD'",
        [id('1', n)],
      )
    ).rows
  })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ files: loadMigrations() })
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'dl@example.test', 'Owner')", [session.userId])
    for (const n of [1, 2]) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id('1', n), `dl-${n}`],
      )
    }
    await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [id('1', 1), session.userId])
    for (const [n, tenant, role] of [
      [2, 2, 'OWNER'],
      [3, 1, 'SALES'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'M')", [id('2', n), `dl${n}@example.test`])
      await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [id('1', tenant), id('2', n), role])
    }
    await tx.query("INSERT INTO site(id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'DRAFT')", [id('3', 1), id('1', 1)])
    await tx.query("INSERT INTO product(id, tenant_id, name_zh, slug, status) VALUES ($1, $2, '灯', 'lamp', 'ACTIVE')", [id('4', 1), id('1', 1)])
    const files = [
      [1, KEY, 'PUBLIC', 'a'],
      [2, INTERNAL_KEY, 'INTERNAL', 'b'],
      [3, CERT_KEY, 'INTERNAL', 'c'],
    ] as const
    for (const [n, key, level, hex] of files) {
      const approved = level === 'PUBLIC'
      await tx.query(
        `INSERT INTO source_file(id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, data_level,
                                 data_level_confirmed_by, data_level_confirmed_at, scan_status, category, uploaded_by)
         VALUES ($1, $2, 'PDF', $3, 'application/pdf', $4, repeat($5, 64), $6, $7, $8::uuid,
                 CASE WHEN $8::uuid IS NOT NULL THEN now() END, 'CLEAN', $9, $10)`,
        [
          id('7', n),
          id('1', 1),
          path.basename(key),
          BYTES.byteLength,
          hex,
          key,
          level,
          approved ? session.userId : null,
          approved ? 'SPEC_SHEET' : null,
          session.userId,
        ],
      )
      await tx.query(
        `INSERT INTO asset(id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, is_factual_depiction, source_file_id)
         VALUES ($1, $2, 'DOCUMENT', 'UPLOADED', $3, 'application/pdf', $4, repeat($5, 64), false, $6)`,
        [id('5', n), id('1', 1), key, BYTES.byteLength, hex, id('7', n)],
      )
    }
    for (const [n, role] of [
      [1, 'DATASHEET'],
      [2, 'MANUAL'],
    ] as const) {
      await tx.query(
        `INSERT INTO product_asset(tenant_id, product_id, asset_id, role, sort_order, match_method, confirmed_by, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, 'MANUAL', $6, now())`,
        [id('1', 1), id('4', 1), id('5', n), role, n, session.userId],
      )
    }
    await tx.query(
      `INSERT INTO certificate(tenant_id, scheme_code, cert_number, holder_name, holder_is_self, source_file_id, display_asset_id, created_by)
       VALUES ($1, 'CE', 'CE-1', 'M', true, $2, $3, $4)`,
      [id('1', 1), id('7', 3), id('5', 3), session.userId],
    )
  })
  const runtime = createPlatformBackendRuntime()
  for (const key of [KEY, INTERNAL_KEY, CERT_KEY]) {
    await runtime.adapters.storage.putObject({ tenantId: id('1', 1), path: key, body: BYTES, contentType: 'application/pdf' })
  }
  const target = { siteEngine: runtime.siteEngine, storage: runtime.adapters.storage, edgeKv: runtime.adapters.edgeKv }
  const db = createEntryDb(fx.appDriver, 'admin')
  mocks.db.mockResolvedValue(db)
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session: session as never,
    siteId: id('3', 1),
    activeLocale: 'en',
    storefrontTarget: target as never,
  })
  releaseFiles = Object.keys(assembled.binaryFiles ?? {}).filter((p) => p.startsWith('assets/downloads/'))
  const live = await compileAndCutoverStorefrontRelease({
    target: target as never,
    repos: {} as never,
    session: session as never,
    releaseId: id('6', 1),
    assembled,
    confirmedFacts: new Map(),
  })
  hosts.push(live.hostname, runtime.siteEngine.allocatePlatformSubdomain(id('1', 2), 'dl-2'))
  await runtime.siteEngine.publishStaticRelease({
    tenantId: id('1', 2),
    releaseId: id('6', 2),
    trustLevel: 'T2',
    files: { 'index.html': { content: '<!doctype html><p>ok</p>', contentType: 'text/html; charset=utf-8' } },
  })
  const { startStorefrontServer } = await import(STOREFRONT_SERVER)
  server = await startStorefrontServer({ port: 0, runtime, pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') } })
}, 180_000)
afterAll(async () => {
  await server?.close()
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('buyer file downloads', () => {
  it('copies only files the merchant made public into the release', () => {
    expect(releaseFiles).toEqual([`assets/downloads/${id('5', 1)}/lamp-spec.pdf`])
  })

  it('serves the published file from the download page link and counts it for that workspace only', async () => {
    const page = await get(1, '/downloads')
    const href = /href="(\/assets\/downloads\/[^"]+)"/.exec(page.body)?.[1] ?? ''
    expect(href).toBe(`/assets/downloads/${id('5', 1)}/lamp-spec.pdf`)
    expect(page.body).not.toContain('internal-manual')
    // 发布时页面就带上了点击事件脚本，买家站原样送出。
    expect(page.body).toContain('<script src="/_api/events.js" defer></script>')
    expect(await downloads(1)).toEqual([])

    // 没选过统计：文件照常下载，不记。
    expect((await get(1, href, '')).status).toBe(200)
    expect(await downloads(1)).toEqual([])

    const file = await get(1, href)
    expect(file).toEqual({ status: 200, body: '%PDF-1.4 lamp datasheet' })
    expect(await downloads(1)).toEqual([{ asset_id: id('5', 1), page_path: href }])

    // 另一个工作区的站点上没有这个文件，也不会记到任何人名下。
    expect((await get(2, href)).status).toBe(404)
    expect(await downloads(2)).toEqual([])
    expect(await downloads(1)).toHaveLength(1)

    const mine = await readBuyerActions(session as never)
    expect(mine?.totals.FILE_DOWNLOAD).toBe(1)
    expect(mine?.files).toEqual([{ fileId: id('5', 1), name: 'lamp-spec.pdf', downloads: 1 }])
    // 别的工作区的店主、以及不是店主的人都看不到。
    const theirs = await readBuyerActions({ tenantId: id('1', 2), userId: id('2', 2), role: 'OWNER' } as never)
    expect([theirs?.totals.FILE_DOWNLOAD, theirs?.files]).toEqual([0, []])
    expect(await readBuyerActions({ tenantId: id('1', 1), userId: id('2', 3), role: 'SALES' } as never)).toBeNull()
    await expect(readBuyerActions({ tenantId: id('1', 2), userId: session.userId, role: 'OWNER' } as never)).rejects.toThrow()
  })
})
