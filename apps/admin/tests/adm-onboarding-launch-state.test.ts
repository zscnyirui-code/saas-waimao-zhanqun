// The wizard shows what is stored now: facts read from an upload are counted at once, and a published site
// marks the last step done. Real handlers, migrations and `admin` database entry.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { POST } from '@/app/api/onboarding/sources/route'
import { readWizardState } from '@/server/onboarding-wizard'

const ORIGIN = 'https://admin.neutral-host.test'
const CSV = Buffer.from('model,name,power\nHB-150,High Bay,150W\n')

describe('onboarding wizard launch state', () => {
  let tdb: TestDb
  const root = mkdtempSync(join(tmpdir(), 'onb-launch-'))
  const who: { tenantId: string; userId: string }[] = []
  const platform = <T>(sql: string, args: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, args)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['acme', 'other']) {
      const [t] = await platform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ONBOARDING') RETURNING id`,
        [slug],
      )
      const [u] = await platform<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      await platform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [t?.id])
      who.push({ tenantId: String(t?.id), userId: String(u?.id) })
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('answers an upload with the fact totals of this workspace', async () => {
    env.session = who[0] ?? null
    const res = await POST(
      new Request(`${ORIGIN}/api/onboarding/sources`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          fileName: 'products.csv',
          fileSizeBytes: CSV.length,
          mimeType: 'text/csv',
          contentBase64: CSV.toString('base64'),
        }),
      }),
    )
    expect(res.status).toBe(201)
    expect(((await res.json()) as { facts: unknown }).facts).toEqual({ confirmed: 0, pending: 1 })
  })

  it('reports a live site as published, per workspace', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const [owner, other] = who
    if (!owner || !other) throw new Error('seed')
    expect((await readWizardState(db, owner)).published).toBe(false)
    const [site] = await platform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [owner.tenantId])
    const [release] = await platform<{ id: string }>(
      `INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES ($1, $2, '{"schemaVersion":1}', '[]', $3) RETURNING id`,
      [owner.tenantId, site?.id, owner.userId],
    )
    // the publish pipeline is not under test here: only the stored "this release is live" state
    await tdb.admin.transaction(async (tx) => {
      for (const table of ['site_release', 'site']) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      const qa = await tx.query<{ id: string }>("INSERT INTO qa_report (tenant_id, release_id, checker_version) VALUES ($1, $2, 'test') RETURNING id", [
        owner.tenantId,
        release?.id,
      ])
      await tx.query(
        "UPDATE site_release SET status = 'LIVE', published_at = now(), qa_report_id = $2, storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1",
        [release?.id, qa.rows[0]?.id, `releases/${owner.tenantId}/${release?.id}/`],
      )
      await tx.query('UPDATE site SET current_release_id = $2 WHERE id = $1', [site?.id, release?.id])
      await tx.query('RESET ROLE')
      for (const table of ['site_release', 'site']) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })
    expect((await readWizardState(db, owner)).published).toBe(true)
    expect((await readWizardState(db, other)).published).toBe(false)
  })
})
