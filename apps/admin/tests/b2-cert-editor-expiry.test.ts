// Dot5 · B2-03/05/10/12: a change to the certificate alone must reach the editor before any expiry sweep.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishAction, saveDraftAction } from '../src/app/editor/actions.ts'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages.ts'

const { getDb, requireSession } = vi.hoisted(() => ({ getDb: vi.fn(), requireSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function candidate() {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const certificateId = randomUUID()
  const session = { tenantId, userId }
  const member = { ...session, actor: 'MEMBER' as const }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Vendor','Vendor','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'b2-proof-' + tenantId.slice(0, 8)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Owner')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
  })

  // The same synthetic number is valid independently in each tenant.
  const future = await db.asTenant(member, async (tx) => {
    const { rows } = await tx.query<{ day: string }>(
      `INSERT INTO certificate(id,tenant_id,scheme_code,cert_number,holder_name,holder_is_self,valid_until,created_by)
       VALUES($1,$2,'CE','SAMPLE-01','Vendor',true,(now() AT TIME ZONE 'UTC')::date+30,$3)
       RETURNING to_char(valid_until,'YYYY-MM-DD') AS day`,
      [certificateId, tenantId, userId],
    )
    if (!rows[0]) throw new Error('missing certificate')
    return rows[0].day
  })
  const repo = createPgDatabaseRepositories(db)
  const draft = await repo.createDraftFactInDb({
    ...session,
    subjectType: 'CERTIFICATE',
    subjectId: certificateId,
    attributeKey: 'certificate',
    origin: 'OWNER_INPUT',
    value: { t: 'text', text: 'CE SAMPLE-01' },
  })
  const factId = draft.id
  const reader = repo.factReaderForTenant(tenantId, userId)
  await db.asTenant(member, (tx) =>
    tx.query("INSERT INTO fact_evidence(tenant_id,fact_id,kind,certificate_id,created_by) VALUES($1,$2,'CERTIFICATE',$3,$4)", [
      tenantId,
      factId,
      certificateId,
      userId,
    ]),
  )
  const confirm = () => repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId })
  const usable = () => reader.confirmedFor('CERTIFICATE', certificateId)
  return { session, member, siteId, certificateId, factId, future, reader, confirm, usable }
}

it('keeps a high-risk candidate out of the usable set while the certificate check is pending', async () => {
  const c = await candidate()
  await expect(c.confirm()).rejects.toMatchObject({ code: '23514' })
  expect((await c.reader.getMany([c.factId])).get(c.factId)).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  expect(await c.usable()).toEqual([])
})

async function confirmedHome() {
  const c = await candidate()
  // Fixture for the consistency check only. Confirmation still goes through the member repository.
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `UPDATE fact_evidence SET check_status='PASSED', checked_at=now(), check_result='{"cert_no":"match","holder":"match","validity":"match","models":"match"}'
       WHERE tenant_id=$1 AND fact_id=$2 AND certificate_id=$3`,
      [c.session.tenantId, c.factId, c.certificateId],
    )
  })
  const { confirmed } = await c.confirm()
  expect(confirmed).toMatchObject({ status: 'CONFIRMED', confirmedBy: c.session.userId, validUntil: c.future })
  expect(confirmed.confirmedAtIso).toBeTruthy()
  const page: PageData = {
    root: { props: { title: 'Sample' } },
    content: [{ type: 'FactoryStats', props: { id: 'stat-1', title: 'Credentials', items: [{ label: 'Certificate', value: { $fact: c.factId } }] } }],
  }
  const { pageId } = await createHomeDraft(db, c.session, c.siteId, 'en', page)
  const load = () => loadHomeDraft(db, c.session, 'en')
  // publishAction is the local preflight, not a release or a call to a provider.
  async function checkValid() {
    requireSession.mockResolvedValue(c.session)
    expect((await c.usable()).map((row) => row.id)).toEqual([c.factId])
    expect(await load()).toMatchObject({ status: 'ok', pageId, draftVersion: 1, factValues: { [c.factId]: 'CE SAMPLE-01' } })
    expect(await publishAction(page, 'en')).toEqual({ ok: true })
  }
  await checkValid()
  return { ...c, confirmed, pageId, page, load, checkValid }
}

it('shortening one certificate to UTC today closes its bound editor checks but keeps history and the other tenant intact', async () => {
  const a = await confirmedHome()
  const b = await confirmedHome()
  const today = await db.asTenant(a.member, async (tx) => {
    const { rows } = await tx.query<{ day: string }>(
      `UPDATE certificate SET valid_until=(now() AT TIME ZONE 'UTC')::date WHERE tenant_id=$1 AND id=$2
       RETURNING to_char(valid_until,'YYYY-MM-DD') AS day`,
      [a.session.tenantId, a.certificateId],
    )
    if (!rows[0]) throw new Error('certificate date not changed')
    return rows[0].day
  })
  const history = await a.reader.getMany([a.factId, b.factId])
  expect(history.has(b.factId)).toBe(false)
  expect(history.get(a.factId)).toMatchObject({ ...a.confirmed, validUntil: today })
  expect(await a.usable()).toEqual([])
  const expired = await a.load()
  if (expired.status !== 'ok') throw new Error('stored draft missing')
  expect(expired.factValues).toStrictEqual({})
  expect(expired.factBindings.map((binding) => binding.factId)).toEqual([a.factId])
  requireSession.mockResolvedValue(a.session)
  const refused = { ok: false, issues: [MESSAGES.en.editor.factNotConfirmed.replace('{id}', a.factId)] }
  expect(await saveDraftAction(a.pageId, 'en', 1, a.page)).toEqual(refused)
  expect(await publishAction(a.page, 'en')).toEqual(refused)
  expect(await a.load()).toStrictEqual(expired)
  await b.checkValid()
  expect((await b.reader.getMany([b.factId])).get(b.factId)).toMatchObject(b.confirmed)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    expect((await tx.query('SELECT id FROM site_release')).rows).toEqual([])
  })
})
