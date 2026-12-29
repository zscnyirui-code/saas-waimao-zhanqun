// Batch 41: every verification decision is announced once, the mails say what happens next, the minute job raises them,
// and a requested document can be sent without retyping the company. Real migrations, routes and sweep.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'
import { GET as notifications } from '@/app/api/notifications/route'
import { readKybFiled } from '@/server/kyb-filed'
import { MINUTE_EVENTS, sendDueNotificationMails, sweepNotifications } from '@/server/notification-sweep'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b4100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, OTHER] = [uid(1), uid(2), uid(11), uid(12)]
const pdf = (text: string) => ({ name: `${text}.pdf`, type: 'application/pdf', contentBase64: Buffer.from(`%PDF-1.4 ${text}`).toString('base64') })

describe('batch 41 verification', () => {
  let tdb: TestDb
  let root: string
  const sent: { subject: string; text: string }[] = []
  const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const worker = () => createEntryDb(tdb.appDriver, 'worker')
  const post = async (body: unknown, userId = OWNER, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await submit(
      new Request(`${ORIGIN}/api/merchant/kyb/submissions`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    return { status: res.status, body: await res.json() }
  }
  // the reviewers' decision, as the operations side records it
  const decide = async (status: 'APPROVED' | 'NEEDS_INFO' | 'REJECTED', note: string | null = null) => {
    if (status === 'APPROVED') {
      await platform(
        `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name, provider, scope_version, idempotency_key, status, completed_at)
         SELECT k.tenant_id, k.id, k.review_round, 'COMPANY', NULL, 'x', 'manual', '1', 'c-' || gen_random_uuid(), 'CLEAR', now() FROM kyb_case k WHERE k.tenant_id = $1
         UNION ALL SELECT b.tenant_id, b.case_id, k.review_round, 'PERSON', b.id, 'x', 'manual', '1', 'p-' || gen_random_uuid(), 'CLEAR', now()
           FROM beneficial_owner b JOIN kyb_case k ON k.tenant_id = b.tenant_id AND k.id = b.case_id WHERE k.tenant_id = $1`,
        [A],
      )
    }
    await platform(`UPDATE kyb_case SET status = $2, decision_reason = 'INTERNAL basis', merchant_request = $3::jsonb WHERE tenant_id = $1`, [
      A,
      status,
      status === 'APPROVED' ? null : JSON.stringify({ items: ['ADDRESS_UTILITY_STATEMENT'], note }),
    ])
  }
  const announced = async () =>
    (
      await platform<{ result: string }>("SELECT payload ->> 'result' AS result FROM notification WHERE event_type = 'kyb.decided' ORDER BY created_at, id")
    ).map((r) => r.result)
  const mail = async () => {
    sent.length = 0
    await platform("UPDATE notification_delivery SET not_before = now() WHERE status = 'QUEUED'")
    await sendDueNotificationMails(worker(), MINUTE_EVENTS)
    return sent
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb41-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${Math.random()}` })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    for (const [tenant, slug, user] of [
      [A, 'acme', OWNER],
      [B, 'other', OTHER],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await platform('INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, $3)', [user, `${slug}@t.test`, 'en'])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, user])
    }
    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_41')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
    expect(
      (
        await post({
          legalName: 'Acme Lighting Sdn Bhd',
          countryRegion: 'MY',
          registrationNumber: '202601000001',
          legalRepresentative: 'Lee',
          registeredAddress: 'Street 1',
          licenseFile: pdf('reg'),
          ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
          uboDeclaration: true,
          supplementRemark: '',
        })
      ).status,
    ).toBe(201)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('raises the first decision from the minute job and mails it', async () => {
    await decide('NEEDS_INFO', 'Send a utility bill.')
    const mails = await mail()
    expect(await announced()).toEqual(['NEEDS_INFO'])
    expect(mails).toHaveLength(1)
    expect(mails[0]?.text).toContain('Send a utility bill.')
    expect(mails[0]?.text).toContain(`${ORIGIN}/settings/verification`)
  })

  it('gives the owner what was filed, and another workspace nothing', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await readKybFiled(db, { tenantId: A, userId: OWNER })).toMatchObject({
      legalName: 'Acme Lighting Sdn Bhd',
      registeredAddress: 'Street 1',
      ubos: [{ fullName: 'Lee', sharePct: '100', isController: true }],
      documents: [{ fileName: 'reg.pdf', docType: 'REGISTRATION_CERT', uploadedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }],
    })
    expect(await readKybFiled(db, { tenantId: B, userId: OTHER })).toBeNull()
  })

  it('takes the requested document alone and announces a second request and a second refusal', async () => {
    const only = (...names: string[]) => ({
      documentOnly: true,
      documents: names.map((name) => ({ docType: 'ADDRESS_PROOF', ...pdf(name) })),
      supplementRemark: '',
    })
    expect((await post(only('bill'), OTHER, A)).status).toBe(403)
    expect((await post(only('reg'))).status).toBe(409)
    // one of several already there: nothing is stored and the case keeps waiting
    expect((await post(only('letter', 'reg'))).status).toBe(409)
    expect(await platform('SELECT status FROM kyb_case')).toEqual([{ status: 'NEEDS_INFO' }])
    expect((await post(only('bill', 'bill back'))).status).toBe(201)
    const filed = await readKybFiled(createEntryDb(tdb.appDriver, 'admin'), { tenantId: A, userId: OWNER })
    expect(filed?.documents.map((d) => d.fileName).sort()).toEqual(['bill back.pdf', 'bill.pdf', 'reg.pdf'])
    expect(await platform('SELECT status, legal_name FROM kyb_case')).toEqual([{ status: 'IN_REVIEW', legal_name: 'Acme Lighting Sdn Bhd' }])
    await decide('NEEDS_INFO', 'The bill is too old.')
    await sweepNotifications(worker())
    await sweepNotifications(worker())
    expect(await announced()).toEqual(['NEEDS_INFO', 'NEEDS_INFO'])
    expect((await post(only('newer bill'))).status).toBe(201)
    await decide('REJECTED', 'Not a match.')
    const refused = await mail()
    expect(await announced()).toEqual(['NEEDS_INFO', 'NEEDS_INFO', 'REJECTED'])
    expect(refused[0]?.text).toContain('Not a match.')
    expect(refused[0]?.text).toMatch(/appeal/i)
    expect(refused[0]?.text).not.toContain('INTERNAL')
    // an appeal, refused again in the same round
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query("UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1", [A]),
    )
    await decide('REJECTED')
    await mail()
    expect(await announced()).toEqual(['NEEDS_INFO', 'NEEDS_INFO', 'REJECTED', 'REJECTED'])
  })

  it('does not announce again what was announced under the old key', async () => {
    await platform('DELETE FROM notification_delivery')
    await platform(
      `UPDATE notification n SET dedupe_key = 'kyb.decided:' || k.id || ':' || k.review_round || ':' || k.status FROM kyb_case k
        WHERE n.tenant_id = k.tenant_id AND n.id = (SELECT id FROM notification WHERE event_type = 'kyb.decided' ORDER BY created_at DESC LIMIT 1)`,
    )
    await sweepNotifications(worker())
    expect(await announced()).toHaveLength(4)
  })

  it('tells an approved merchant to publish the site again, in the mail and in the notice', async () => {
    // a new round, past the guard that only lets an appeal or a re-check reopen a case
    await tdb.admin.exec('ALTER TABLE kyb_case DISABLE TRIGGER USER')
    await platform("UPDATE kyb_case SET status = 'IN_REVIEW'")
    await tdb.admin.exec('ALTER TABLE kyb_case ENABLE TRIGGER USER')
    await decide('APPROVED')
    const mails = await mail()
    expect(mails[0]?.subject).toBe('Business verification approved')
    expect(mails[0]?.text).toMatch(/publish.*again/i)
    ctx.session = { tenantId: A, userId: OWNER }
    const items = ((await (await notifications()).json()) as { items: { notice?: { body: Record<string, string> } }[] }).items
    expect(JSON.stringify(items.map((item) => item.notice?.body))).toMatch(/publish.*again/i)
  })
})
