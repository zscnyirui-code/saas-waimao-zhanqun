// B2-09: a certificate that ends after the site was published leaves the public page by itself, without publishing again,
// and the owner is told.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import { decideCertificateCheckInDb, listCertificateChecksInDb } from '../../ops/src/server/ops-certificate-checks.ts'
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
    // the merchant's own words, which only the merchant can change
    await env.sql(
      `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, author_type, edited_by)
       SELECT tenant_id, id, 'en', 'Bay lamp', 'Our bay lamp is CE certified.', 'USER', $2 FROM product WHERE tenant_id = $1`,
      [tenantId, userId],
    )
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    if (!out.ok) throw new Error(JSON.stringify(out))
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(html|xml)$/.test(f)))
      files[file.split(path.sep).slice(4).join('/')] = readFileSync(path.join(root, file), 'utf8')
    files = Object.fromEntries(Object.entries(files).filter(([file]) => file))
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  /** The published site as a buyer gets it that many days from now. */
  async function site(days: number, edge = true) {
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
      files: Object.fromEntries(
        Object.entries(files).map(([file, content]) => [
          file,
          { content, contentType: file.endsWith('.xml') ? 'application/xml; charset=utf-8' : 'text/html; charset=utf-8' },
        ]),
      ),
    })
    await runtime.adapters.edgeKv.putRoute({ hostname: HOST, tenantId, releaseId, storagePrefix })
    const worker = createStorefrontWorker({
      runtime,
      nowMs: () => now().getTime(),
      ...(edge ? { pgEdge: { edgeDb: createEntryDb(env.tdb.appDriver, 'edge') } } : {}),
    })
    return (address: string, method = 'GET') => worker.fetch(new Request(`https://${HOST}${address}`, { method }))
  }

  /** Every page of the published site. */
  async function served(days: number, edge = true): Promise<string> {
    const get = await site(days, edge)
    let all = ''
    for (const file of Object.keys(files).filter((f) => f.endsWith('index.html'))) all += await (await get(`/${file.replace(/index\.html$/, '')}`)).text()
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

  const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0
  const check = (scheme: string, status: 'PASSED' | 'PENDING' | 'FAILED') =>
    env.sql(
      `UPDATE fact_evidence SET check_status = $2, check_result = CASE WHEN $2 = 'PENDING' THEN NULL ELSE '{}'::jsonb END,
              checked_at = CASE WHEN $2 = 'PENDING' THEN NULL ELSE now() END WHERE certificate_id = $1`,
      [certificates[scheme], status],
    )
  const endsIn = (scheme: string, days: number) => env.sql('UPDATE certificate SET valid_until = $2 WHERE id = $1', [certificates[scheme], day(days)])

  it('goes by the date in the page when the database cannot be read', async () => {
    const html = await served(20, false)
    expect(html).not.toContain('CE-NO-1')
    expect(html).not.toMatch(/data-cert-filter="ce"/)
    expect(html).not.toMatch(/data-certs="[^"]*\bce\b/)
    expect(html).not.toMatch(/data-search-text="[^"]*\bce\b/)
    expect(html).toContain('FCC-NO-1')
  })

  it('leaves no empty certificate block and no title that promises certificates', async () => {
    const html = await served(500, false)
    expect(html).not.toContain('NO-1')
    // one table of the privacy page is empty with or without certificates
    expect(count(html, /<tbody>\s*<\/tbody>/g)).toBe(count(await served(0, false), /<tbody>\s*<\/tbody>/g))
    expect(html).not.toContain('Factory, company information and certificates')
    expect(html).not.toContain('Valid Certifications Matrix')
    expect(html).not.toContain('Verified Certifications')
  })

  it('shows one that is checked and in force whatever date the page carries', async () => {
    await endsIn('CE', 400)
    await check('CE', 'PASSED')
    expect(await served(30)).toContain('CE-NO-1')
  })

  it('keeps what was published while a check is waiting, up to the date in the page', async () => {
    await check('FCC', 'PENDING')
    expect(await served(0)).toContain('FCC-NO-1')
    expect(await served(401)).not.toContain('FCC-NO-1')
  })

  it('hides one that is refused, has ended or is no longer the company own', async () => {
    await check('FCC', 'FAILED')
    expect(await served(0)).not.toContain('FCC-NO-1')
    await check('FCC', 'PASSED')
    await endsIn('FCC', 0)
    expect(await served(0)).not.toContain('FCC-NO-1')
    await endsIn('FCC', 400)
    await env.sql(`UPDATE certificate SET claim_scope = 'MADE_BY_HOLDER', holder_is_self = false WHERE id = $1`, [certificates.FCC])
    await check('FCC', 'PASSED')
    expect(await served(0)).not.toContain('FCC-NO-1')
    await env.sql(`UPDATE certificate SET claim_scope = 'AS_HOLDER', holder_is_self = true WHERE id = $1`, [certificates.FCC])
    await check('FCC', 'PASSED')
    expect(await served(0)).toContain('FCC-NO-1')
  })

  it('tells the owner once, and says where the site still names it', async () => {
    const notices = (kind: string) =>
      env.sql<{ user_id: string; payload: { name: string; pages: string[]; checked: boolean } }>(
        `SELECT user_id, payload FROM notification WHERE tenant_id = $1 AND payload ->> 'kind' = 'certificate_expired'
            AND payload ->> 'name' = $2 AND user_id = $3`,
        [ws.OWNER.tenantId, kind, ws.OWNER.userId],
      )
    const sweep = () => sweepNotifications(createEntryDb(env.tdb.appDriver, 'all'))
    await endsIn('CE', 0)
    await check('CE', 'PASSED')
    await sweep()
    await sweep()
    const ce = await notices('CE CE-NO-1')
    expect(ce).toHaveLength(1)
    expect(ce[0]?.payload.checked).toBe(true)
    expect(ce[0]?.payload.pages.length).toBeGreaterThan(0)
    // nothing but the certificate lists named FCC
    await endsIn('FCC', 0)
    await check('FCC', 'PASSED')
    await sweep()
    expect((await notices('FCC FCC-NO-1'))[0]?.payload).toMatchObject({ pages: [], checked: true })
  })

  it('refuses to pass a certificate that has already ended', async () => {
    const staffId = (await env.sql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ('ops@x.test', 'ops') RETURNING id`))[0]?.id as string
    await env.sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staffId])
    await check('CE', 'PENDING')
    const db = createEntryDb(env.tdb.appDriver, 'ops')
    const waiting = (await listCertificateChecksInDb(db, { staffId })).find((c) => c.number === 'CE-NO-1')
    const decide = () => decideCertificateCheckInDb(db, { staffId, ref: waiting?.ref, version: waiting?.version, decision: 'PASS', reason: '' })
    await expect(decide()).rejects.toThrow(/already ended/)
  })

  it("answers for this workspace's certificates only", async () => {
    const other = await env.workspace('lapse-other')
    const edge = createEntryDb(env.tdb.appDriver, 'edge')
    const listed = async (tenantId: string) =>
      (await edge.asPublic({ tenantId }, (tx) => tx.query<{ id: string }>('SELECT id FROM b2_public_certificate_states()'))).rows.map((r) => r.id)
    await endsIn('CE', 30)
    expect((await listed(ws.OWNER.tenantId)).sort()).toEqual([certificates.CE])
    expect(await listed(other.OWNER.tenantId)).toEqual([])
  })

  it('keeps a refused certificate hidden through an edit, until it is passed again', async () => {
    const staff = (await env.sql<{ id: string }>(`SELECT user_id AS id FROM staff_account LIMIT 1`))[0]?.id as string
    const db = createEntryDb(env.tdb.appDriver, 'ops')
    const decide = async (decision: 'PASS' | 'REFUSE') => {
      const waiting = (await listCertificateChecksInDb(db, { staffId: staff })).find((c) => c.number === 'FCC-NO-1')
      await decideCertificateCheckInDb(db, { staffId: staff, ref: waiting?.ref, version: waiting?.version, decision, reason: 'wrong number' })
    }
    await endsIn('FCC', 400)
    await decide('REFUSE')
    expect(await served(0)).not.toContain('FCC-NO-1')
    await env.sql(`UPDATE certificate SET issuer = 'Edited' WHERE id = $1`, [certificates.FCC])
    await check('FCC', 'PENDING')
    expect(await served(0)).not.toContain('FCC-NO-1')
    await decide('PASS')
    expect(await served(0)).toContain('FCC-NO-1')
  })

  it('reads generated pages too, names five and counts the rest, and keeps addresses out of the subject', async () => {
    const release = (await env.sql<{ id: string }>('SELECT current_release_id AS id FROM site WHERE tenant_id = $1', [ws.OWNER.tenantId]))[0]?.id as string
    const folder = path.join(root, 'objects', 'releases', ws.OWNER.tenantId, release)
    for (let i = 0; i < 8; i++) {
      mkdirSync(path.join(folder, `made-${i}`), { recursive: true })
      writeFileSync(path.join(folder, `made-${i}`, 'index.html'), '<main><p>Number SS-NO-9</p></main>')
    }
    const id = (
      await env.sql<{ id: string }>(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
         VALUES ($1, 'KC', 'SS-NO-9', 'Lapse Co', true, 'AS_HOLDER', $2, $3, $4) RETURNING id`,
        [ws.OWNER.tenantId, day(0), await env.file(ws, 'ss.pdf'), ws.OWNER.userId],
      )
    )[0]?.id as string
    const fact = (await env.sql<{ id: string }>(`SELECT fact_id AS id FROM fact_evidence WHERE certificate_id = $1`, [certificates.CE]))[0]?.id
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', '{}', now(), $4)`,
      [ws.OWNER.tenantId, fact, id, ws.OWNER.userId],
    )
    await sweepNotifications(createEntryDb(env.tdb.appDriver, 'all'))
    const payload = (
      await env.sql<{ payload: { pages: string[]; more: number } }>(
        `SELECT payload FROM notification WHERE payload ->> 'certificate_id' = $1 AND payload ->> 'kind' = 'certificate_expired' LIMIT 1`,
        [id],
      )
    )[0]?.payload
    expect(payload?.pages).toEqual(['/made-0', '/made-1', '/made-2', '/made-3', '/made-4'])
    expect(payload?.more).toBe(3)
  })

  it('takes a factory page that only listed certificates down with them: menu, footer and address', async () => {
    const menu = /<(?:nav|footer)\b(?:(?!<\/(?:nav|footer)>)[\s\S])*?href="[^"]*\/factory\/?"/
    const inDate = await site(0)
    expect((await inDate('/factory')).status).toBe(200)
    expect(await (await inDate('/')).text()).toMatch(menu)
    const ended = await site(500, false)
    for (const method of ['GET', 'HEAD']) expect((await ended('/factory', method)).status).toBe(404)
    for (const address of ['/', '/products/', '/factory']) expect(await (await ended(address)).text()).not.toMatch(menu)
    expect((await ended('/')).status).toBe(200)
  })
})
