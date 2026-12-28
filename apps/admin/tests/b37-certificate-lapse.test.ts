// B2-09: a certificate that ends after the site was published leaves the public page by itself, without publishing again,
// and the owner is told.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { sweepNotifications } from '@/server/notification-sweep'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const HOST = 'lapse.sites.platform.local'
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

describe('a certificate ends after the publish', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let ws: Workspace
  let root = ''
  let files: Record<string, string> = {}
  const certificates: Record<string, string> = {}

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b37-lapse-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    ws = await env.workspace('lapse')
    const { tenantId, userId } = ws.OWNER
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
    await env.sql(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'bay', 'Bay lamp', 'ACTIVE')`, [tenantId])
    for (const [scheme, key, days] of [
      ['CE', 'cert_ce', 20],
      ['FCC', 'cert_fcc', 400],
    ] as const) {
      const file = await env.file(ws, `${scheme}.pdf`)
      const id = (
        await env.sql<{ id: string }>(
          `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
           VALUES ($1, $2, $3, 'Lapse Co', true, 'AS_HOLDER', $4, $5, $6) RETURNING id`,
          [tenantId, scheme, `${scheme}-NO-1`, day(days), file, userId],
        )
      )[0]?.id as string
      certificates[scheme] = id
      const fact = await env.confirmed(ws, key, scheme)
      await env.sql(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at, created_by)
         VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', '{}', now(), $4)`,
        [tenantId, fact, id, userId],
      )
    }
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    if (!out.ok) throw new Error(JSON.stringify(out))
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html')))
      files[file.split(path.sep).slice(2).join('/')] = readFileSync(path.join(root, file), 'utf8')
    files = Object.fromEntries(Object.entries(files).filter(([file]) => file))
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  /** Every page of the published site as a buyer gets it that many days from now. */
  async function served(days: number, edge = true): Promise<string> {
    const now = () => new Date(Date.now() + days * 86_400_000)
    const runtime = createPlatformBackendRuntime({ now })
    const { tenantId } = ws.OWNER
    const releaseId = '37000000-0000-4000-8000-000000000001'
    runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'lapse')
    const { storagePrefix } = await runtime.siteEngine.publishStaticRelease({
      tenantId,
      releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      redirectMap: {},
      files: Object.fromEntries(Object.entries(files).map(([file, content]) => [file, { content, contentType: 'text/html; charset=utf-8' }])),
    })
    await runtime.adapters.edgeKv.putRoute({ hostname: HOST, tenantId, releaseId, storagePrefix })
    const worker = createStorefrontWorker({
      runtime,
      nowMs: () => now().getTime(),
      ...(edge ? { pgEdge: { edgeDb: createEntryDb(env.tdb.appDriver, 'edge') } } : {}),
    })
    let all = ''
    for (const file of Object.keys(files).filter((f) => f.endsWith('index.html'))) {
      const res = await worker.fetch(new Request(`https://${HOST}/${file.replace(/index\.html$/, '')}`))
      all += await res.text()
    }
    return all
  }

  it('writes the certificate into pages only, so that nothing else has to be filtered', () => {
    const other = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(json|xml|txt|js)$/.test(f))
    expect(other.filter((f) => readFileSync(path.join(root, f), 'utf8').includes('CE-NO-1'))).toEqual([])
  })

  it('shows both while they are valid', async () => {
    const html = await served(0)
    for (const number of ['CE-NO-1', 'FCC-NO-1']) expect(html).toContain(number)
  })

  it('stops showing the one that has reached its expiry date, with or without the database', async () => {
    for (const edge of [true, false]) {
      const html = await served(20, edge)
      expect(html).not.toContain('CE-NO-1')
      expect(html).not.toMatch(/data-cert-filter="ce"/)
      expect(html).toContain('FCC-NO-1')
    }
  })

  it('stops showing one whose check no longer holds', async () => {
    await env.sql(`UPDATE fact_evidence SET check_status = 'PENDING', check_result = NULL, checked_at = NULL WHERE certificate_id = $1`, [certificates.FCC])
    const html = await served(0)
    expect(html).not.toContain('FCC-NO-1')
    expect(html).toContain('CE-NO-1')
  })

  it('tells the owner once, when the expiry date is reached', async () => {
    await env.sql('UPDATE certificate SET valid_until = (now() AT TIME ZONE $2)::date WHERE id = $1', [certificates.CE, 'UTC'])
    await env.sql(`UPDATE fact_evidence SET check_status = 'PASSED', check_result = '{}', checked_at = now() WHERE certificate_id = $1`, [certificates.CE])
    const notices = () =>
      env.sql<{ user_id: string; payload: { name: string } }>(
        `SELECT user_id, payload FROM notification WHERE tenant_id = $1 AND payload ->> 'kind' = 'certificate_expired'`,
        [ws.OWNER.tenantId],
      )
    await sweepNotifications(createEntryDb(env.tdb.appDriver, 'all'))
    await sweepNotifications(createEntryDb(env.tdb.appDriver, 'all'))
    const sent = await notices()
    expect(sent.filter((n) => n.user_id === ws.OWNER.userId)).toEqual([expect.objectContaining({ payload: expect.objectContaining({ name: 'CE CE-NO-1' }) })])
  })

  it("answers for this workspace's certificates only", async () => {
    const other = await env.workspace('lapse-other')
    const edge = createEntryDb(env.tdb.appDriver, 'edge')
    const inForce = async (tenantId: string) =>
      (await edge.asPublic({ tenantId }, (tx) => tx.query<{ id: string }>('SELECT b2_public_certificates_in_force() AS id'))).rows.map((r) => r.id)
    // CE ends today and FCC waits for a check again
    expect(await inForce(ws.OWNER.tenantId)).toEqual([])
    await env.sql('UPDATE certificate SET valid_until = valid_until + 30 WHERE id = $1', [certificates.CE])
    await env.sql("UPDATE fact_evidence SET check_status = 'PASSED', check_result = '{}', checked_at = now() WHERE certificate_id = $1", [certificates.CE])
    expect(await inForce(ws.OWNER.tenantId)).toEqual([certificates.CE])
    expect(await inForce(other.OWNER.tenantId)).toEqual([])
  })
})
