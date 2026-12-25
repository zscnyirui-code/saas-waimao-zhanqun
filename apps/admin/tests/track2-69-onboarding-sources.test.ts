// Page item #69 /onboarding/resume-import: files and links a merchant adds are stored for that workspace only and are
// still listed after a reload. Real handlers, migrations, `admin` database entry and disk-mirrored object storage.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { GET, POST } from '@/app/api/onboarding/sources/route'
import { parseImportSourcesListResponse } from '@/app/onboarding/resume-import/resume-import-model'

const ORIGIN = 'https://admin.neutral-host.test'
const PDF = Buffer.from('%PDF-1.4 catalogue')

describe('#69 onboarding import sources', () => {
  let tdb: TestDb
  const root = mkdtempSync(join(tmpdir(), 'intake-'))
  const who: Record<string, { tenantId: string; userId: string }> = {}

  const post = (body: unknown, origin = ORIGIN) =>
    POST(
      new Request(`${ORIGIN}/api/onboarding/sources`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    )
  const file = { kind: 'file', fileName: 'catalogue.pdf', fileSizeBytes: PDF.length, mimeType: 'application/pdf', contentBase64: PDF.toString('base64') }
  const list = async () => parseImportSourcesListResponse(await (await GET()).json()) ?? []
  const rows = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ONBOARDING') RETURNING id`,
          [slug],
        )
        for (const role of slug === 'acme' ? ['OWNER', 'SALES'] : ['OWNER']) {
          const email = `${role.toLowerCase()}@${slug}.test`
          const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id, role])
          who[`${slug}:${role}`] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
        }
        await tx.query(
          "INSERT INTO onboarding_session (tenant_id, started_by, current_step, completed_steps) VALUES ($1, $2, 'MATERIALS', '{INDUSTRY,MARKETS}')",
          [t.rows[0]?.id, who[`${slug}:OWNER`]?.userId],
        )
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('stores a file, a website and a store link once each and lists them after a reload', async () => {
    env.session = who['acme:OWNER'] ?? null
    expect((await post(file, 'https://evil.example')).status).toBe(403)
    expect((await post({ ...file, fileSizeBytes: 3 })).status).toBe(400)
    for (const body of [
      file,
      file,
      { kind: 'website_url', url: 'https://old.example.com/products' },
      { kind: 'website_url', url: 'https://old.example.com/products' },
      { kind: 'marketplace_link', url: 'https://acme.en.alibaba.com', platform: 'alibaba' },
      { ...file, kind: 'social_export', fileName: 'posts.zip', mimeType: 'application/zip', fileSizeBytes: 4, contentBase64: 'UEsDBA==' },
    ]) {
      expect((await post(body)).status).toBe(201)
    }
    const items = await list()
    expect(items.map((i) => [i.kind, i.status])).toEqual([
      // the stub bytes are not a real PDF, so reading it fails and says so
      ['file', 'failed'],
      ['website_url', 'queued'],
      ['marketplace_link', 'queued'],
      ['social_export', 'queued'],
    ])
    const [stored] = await rows<{ storage_key: string }>("SELECT storage_key FROM source_file WHERE file_name = 'catalogue.pdf'")
    expect(existsSync(join(root, 'objects', String(stored?.storage_key)))).toBe(true)
    expect(await rows("SELECT current_step, completed_steps FROM onboarding_session WHERE current_step = 'LAYOUT_PARSE'")).toHaveLength(1)
    expect(await rows('SELECT 1 FROM fact')).toHaveLength(0)
  })

  it('keeps the other workspace empty and refuses a member without material access', async () => {
    env.session = who['other:OWNER'] ?? null
    expect(await list()).toEqual([])
    env.session = who['acme:SALES'] ?? null
    expect((await GET()).status).toBe(403)
    expect((await post(file)).status).toBe(403)
    env.session = null
    expect((await GET()).status).toBe(401)
  })
})
