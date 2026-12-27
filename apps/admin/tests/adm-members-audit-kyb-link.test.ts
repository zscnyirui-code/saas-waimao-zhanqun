// Members & audit shows the owner a way to submit business verification. It has to lead to the page whose form posts to the
// one real submission route. Real route handlers, migrations and `admin` database entry; only the session is supplied.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'
import { GET as membersAudit } from '@/app/api/settings/members-audit/route'
import { MembersAuditWorkbench } from '@/app/settings/members-audit/members-audit-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const KEY = Buffer.alloc(32, 7)
const uid = (n: number) => `a4050000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, OUTSIDER] = [uid(1), uid(2), uid(11), uid(12), uid(13)]
// every byte value, so a text round trip anywhere on the way would corrupt it
const content = Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.from(Array.from({ length: 256 }, (_, i) => i))])

describe('business verification from Members & audit', () => {
  let tdb: TestDb
  let root: string
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const send = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await submit(
      new Request(`${ORIGIN}/api/merchant/kyb/submissions`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          legalName: 'Acme Lighting Sdn Bhd',
          countryRegion: 'MY',
          registrationNumber: '202601000001',
          legalRepresentative: 'Lee',
          registeredAddress: 'Street 1',
          licenseFile: { name: 'reg.pdf', type: 'application/pdf', size: content.length, contentBase64: content.toString('base64') },
          ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
          uboDeclaration: true,
          supplementRemark: 'Please review',
        }),
      }),
    )
    return { status: res.status, body: await res.json() }
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', KEY.toString('base64'))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [OUTSIDER, B, 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const linkFor = async (userId: string, tenantId: string) => {
    ctx.session = { tenantId, userId }
    const res = await membersAudit(new Request(`${ORIGIN}/api/settings/members-audit`))
    expect(res.status).toBe(200)
    const html = renderToStaticMarkup(createElement(MembersAuditWorkbench, { locale: 'en', initialSnapshot: await res.json(), autoFetch: false }))
    return (
      /<a [^>]*data-slot="kyb-page-link"[^>]*>/.exec(html)?.[0].match(/href="([^"]*)"/)?.[1] ??
      /<a [^>]*href="([^"]*)"[^>]*data-slot="kyb-page-link"/.exec(html)?.[1]
    )
  }

  it('leads to the submission form, which accepts the owner only, each workspace for itself', async () => {
    expect(await linkFor(OWNER, A)).toBe('/settings/verification')
    const panel = readFileSync(join(__dirname, '../src/app/settings/verification/verification-submission-panel.tsx'), 'utf8')
    expect(panel).toContain('action="/api/merchant/kyb/submissions"')

    for (const [tenant, owner, payment] of [
      [A, OWNER, 'pi_a'],
      [B, OUTSIDER, 'pi_b'],
    ]) {
      await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [tenant, owner])
      await platform(
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
         VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', $2)`,
        [tenant, payment],
      )
      await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [tenant])
    }
    const cases = () => platform('SELECT tenant_id, status, submitted_by FROM kyb_case ORDER BY tenant_id')

    expect((await send(ADMIN)).status).toBe(403)
    // another workspace's owner cannot file for this one
    expect((await send(OUTSIDER, A)).status).toBe(403)
    expect(await cases()).toEqual([])
    expect((await send(OWNER)).status).toBe(201)
    expect(await cases()).toEqual([{ tenant_id: A, status: 'IN_REVIEW', submitted_by: OWNER }])
    expect((await send(OUTSIDER, B)).status).toBe(201)
    expect(await cases()).toEqual([
      { tenant_id: A, status: 'IN_REVIEW', submitted_by: OWNER },
      { tenant_id: B, status: 'IN_REVIEW', submitted_by: OUTSIDER },
    ])
  }, 120_000)
})
