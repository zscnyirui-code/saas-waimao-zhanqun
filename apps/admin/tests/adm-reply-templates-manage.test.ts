// D3-07: a merchant creates, edits, reads and deletes reply templates through the real routes; roles and tenants hold.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { DELETE, PATCH, GET as READ } from '@/app/api/replies/templates/[templateId]/route'
import { GET as LIST, POST } from '@/app/api/replies/templates/route'
import { fillTemplate, unknownVariables } from '@/app/inquiries/templates/variables'

const id = (n: number) => `d3070007-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), sales: id(12), viewer: id(13) }
const B = { tenant: id(2), owner: id(14) }
const ORIGIN = 'https://admin.neutral-host.test'
const draft = { purpose: 'FIRST_REPLY', name: 'First reply', language: 'en', subject: 'Your request', body: 'Hello {{buyer_name}}, thank you.' }

describe('D3-07 reply template management', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${A.tenant}','tp-a','A','甲','CN','ONBOARDING'),('${B.tenant}','tp-b','B','乙','CN','ONBOARDING');
      INSERT INTO user_account (id,email,display_name) VALUES ('${A.owner}','o@a.example','O'),('${A.sales}','s@a.example','S'),('${A.viewer}','v@a.example','V'),('${B.owner}','o@b.example','O');
      INSERT INTO membership (tenant_id,user_id,role,status) VALUES ('${A.tenant}','${A.owner}','OWNER','ACTIVE'),('${A.tenant}','${A.sales}','SALES','ACTIVE'),('${A.tenant}','${A.viewer}','VIEWER','ACTIVE'),('${B.tenant}','${B.owner}','OWNER','ACTIVE');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  const as = (tenantId: string, userId: string) => mocks.session.mockResolvedValue({ tenantId, userId })
  const request = (method: string, path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const at = (templateId: string) => ({ params: Promise.resolve({ templateId }) })
  const read = (templateId: string) => READ(new Request(`${ORIGIN}/api/replies/templates/${templateId}`), at(templateId))
  const rows = () =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ tenant_id: string; name: string; body: string }>('SELECT tenant_id::text AS tenant_id, name, body FROM reply_template')).rows
    })

  it('owner manages, sales only reads, viewer and another tenant get nothing', async () => {
    as(A.tenant, A.sales)
    expect((await POST(request('POST', '/api/replies/templates', draft))).status).toBe(403)
    as(A.tenant, A.owner)
    expect((await POST(request('POST', '/api/replies/templates', { ...draft, body: 'Total {{price}}' }))).status).toBe(400)
    const created = await POST(request('POST', '/api/replies/templates', draft))
    expect(created.status).toBe(201)
    const { id: templateId } = (await created.json()) as { id: string }
    expect((await POST(request('POST', '/api/replies/templates', draft))).status).toBe(409)

    as(A.tenant, A.sales)
    expect(await (await read(templateId)).json()).toMatchObject({ subject: draft.subject, body: draft.body })
    expect((await DELETE(request('DELETE', `/api/replies/templates/${templateId}`, {}), at(templateId))).status).toBe(403)
    as(A.tenant, A.viewer)
    expect((await read(templateId)).status).toBe(403)

    const edit = { name: 'Renamed', expectedName: draft.name, subject: null, expectedSubject: draft.subject, body: 'New text', expectedBody: draft.body }
    as(B.tenant, B.owner)
    expect((await read(templateId)).status).toBe(404)
    expect((await PATCH(request('PATCH', `/api/replies/templates/${templateId}`, edit), at(templateId))).status).toBe(404)
    expect((await DELETE(request('DELETE', `/api/replies/templates/${templateId}`, {}), at(templateId))).status).toBe(404)
    expect(await (await LIST(new Request(`${ORIGIN}/api/replies/templates`))).json()).toEqual({ items: [], nextCursor: null })

    as(A.tenant, A.owner)
    expect((await PATCH(request('PATCH', `/api/replies/templates/${templateId}`, edit), at(templateId))).status).toBe(200)
    expect(await rows()).toEqual([{ tenant_id: A.tenant, name: 'Renamed', body: 'New text' }])
    // a second save from a stale page does not overwrite
    expect((await PATCH(request('PATCH', `/api/replies/templates/${templateId}`, edit), at(templateId))).status).toBe(409)
    expect((await DELETE(request('DELETE', `/api/replies/templates/${templateId}`, {}), at(templateId))).status).toBe(200)
    expect(await rows()).toEqual([])
  })

  it('fills known variables and leaves missing ones visible', () => {
    expect(fillTemplate('{{buyer_name}} / {{ buyer_company }}', { buyer_name: 'Klara', buyer_company: null })).toBe('Klara / {{ buyer_company }}')
    expect(unknownVariables('{{buyer_name}} {{price}}')).toEqual(['price'])
  })
})
