// A7-03: one button, four checks against stored rows: live DNS for the workspace's own domains, a marked test inquiry
// through the public site service (kept out of contacts and lists), social accounts and collection accounts.
// Real route handler, storefront worker over real HTTP and migrations; only the DNS answers and the session are controlled.
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const browser = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))
vi.mock('node:dns/promises', () => ({
  Resolver: class {
    async resolve4(host: string) {
      if (host.endsWith('.sites.self-check.test')) return ['203.0.113.7']
      throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' })
    }
    async resolveCname(host: string) {
      if (host === 'www.acme-self.example') return ['somewhere-else.example.net.']
      throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' })
    }
    async resolveTxt(): Promise<string[][]> {
      throw Object.assign(new Error('slow'), { code: 'ETIMEOUT' })
    }
  },
}))

import { GET, POST } from '@/app/api/help/self-check/route'
import type { SelfCheckReport } from '@/server/self-check'

const ORIGIN = 'https://admin.neutral-host.test'

describe('A7-03 self-diagnosis', () => {
  let tdb: TestDb
  let site: Server
  const hosts = new Map<string, { tenantId: string; releaseId: string }>()

  const rows = async (sql: string, params: unknown[] = []) => {
    let out: Record<string, unknown>[] = []
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      out = (await tx.query<Record<string, unknown>>(sql, params)).rows
    })
    return out
  }
  const workspace = async (slug: string, role: 'OWNER' | 'EDITOR' = 'OWNER', tenantId: string = randomUUID()) => {
    const userId = randomUUID()
    await rows(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Co', '公司', 'VN', 'lighting', '1.0') ON CONFLICT (id) DO NOTHING`,
      [tenantId, slug],
    )
    await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'm')`, [userId, `${userId}@example.com`])
    await rows(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  const run = () =>
    POST(new Request(`${ORIGIN}/api/help/self-check`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' }))
  const report = async (res: Response) => ((await res.json()) as { report: SelfCheckReport }).report

  beforeAll(async () => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.self-check.test')
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('TURNSTILE_SECRET_KEY', '')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const worker = createStorefrontWorker({
      runtime: { adapters: { edgeKv: { resolveHost: async (host: string) => hosts.get(host) ?? null } } } as never,
      pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') },
    })
    site = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', async () => {
        const answer = await worker.fetch(
          new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body: Buffer.concat(chunks),
          }),
        )
        res.writeHead(answer.status).end(await answer.text())
      })
    })
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('STOREFRONT_INTERNAL_ORIGIN', `http://127.0.0.1:${(site.address() as AddressInfo).port}`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    site?.close()
    await tdb?.close()
  })

  it('reports nothing as fine that is not configured, and keeps the last report', async () => {
    browser.session = await workspace('bare-co')
    const first = await report(await run())
    expect(first.domains.map((d) => [d.hostname, d.records[0]?.result])).toEqual([['bare-co.sites.self-check.test', 'OK']])
    expect(first.form).toMatchObject({ result: 'NO_LIVE_SITE', mailConfigured: false })
    expect(first.social).toEqual([])
    expect(first.payment).toEqual({ providers: [], bankAccounts: { active: 0, pending: 0 }, paymentLinks: 0, sandbox: false })
    expect(((await (await GET()).json()) as { report: SelfCheckReport }).report).toEqual(first)
  })

  it('checks stored domains live and delivers a marked test inquiry that leaves nothing behind', async () => {
    const owner = await workspace('acme-self')
    const siteId = randomUUID()
    const releaseId = randomUUID()
    await rows(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteId, owner.tenantId])
    await rows(
      `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES ($1, $2, $3, '{"schemaVersion":1}', '[]', $4)`,
      [releaseId, owner.tenantId, siteId, owner.userId],
    )
    await tdb.admin.transaction(async (tx) => {
      // the publish pipeline's checks are not under test: only the stored "this release is live" state
      for (const table of ['site_release', 'site', 'site_domain']) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      const qaId = randomUUID()
      await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1, $2, $3, 'test')`, [qaId, owner.tenantId, releaseId])
      await tx.query(
        `UPDATE site_release SET status = 'LIVE', published_at = now(), qa_report_id = $2, storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1`,
        [releaseId, qaId, `releases/${owner.tenantId}/${releaseId}/`],
      )
      await tx.query(`UPDATE site SET current_release_id = $2 WHERE id = $1`, [siteId, releaseId])
      await tx.query(`INSERT INTO site_domain (tenant_id, site_id, hostname) VALUES ($1, $2, 'www.acme-self.example')`, [owner.tenantId, siteId])
      await tx.query('RESET ROLE')
      for (const table of ['site_release', 'site', 'site_domain']) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })
    hosts.set('acme-self.sites.self-check.test', { tenantId: owner.tenantId, releaseId })
    browser.session = owner

    const result = await report(await run())
    const custom = result.domains.find((d) => d.kind === 'custom')
    expect(custom?.records.map((r) => [r.type, r.result, r.found])).toEqual([
      ['CNAME', 'MISMATCH', ['somewhere-else.example.net']],
      ['TXT', 'LOOKUP_FAILED', []],
    ])
    expect(result.form).toEqual({
      result: 'OK',
      hostname: 'acme-self.sites.self-check.test',
      httpStatus: 202,
      botCheck: false,
      mailConfigured: false,
    })
    for (const table of ['inquiry', 'contact', 'notification']) {
      expect(await rows(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [owner.tenantId])).toEqual([])
    }
    // stored for this workspace only
    const stored = await rows(`SELECT tenant_id FROM audit_log WHERE action = 'help.self_check_run' AND metadata -> 'form' ->> 'result' = 'OK'`)
    expect(stored).toEqual([{ tenant_id: owner.tenantId }])
    browser.session = await workspace('other-co')
    expect(((await (await GET()).json()) as { report: unknown }).report).toBeNull()
    // other roles are refused
    browser.session = await workspace('acme-self', 'EDITOR', owner.tenantId)
    expect((await run()).status).toBe(403)
    expect((await GET()).status).toBe(403)
  })

  it('refuses an unsigned test inquiry', async () => {
    const port = (site.address() as AddressInfo).port
    const res = await fetch(`http://127.0.0.1:${port}/_api/form-selftest`, {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey: `selftest-${randomUUID()}`, expiresAt: Date.now() + 1000 }),
    })
    expect(res.status).toBe(403)
  })
})
