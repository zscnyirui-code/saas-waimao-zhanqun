// D4-07 名片识别：真实 OCR（tesseract.js，本地语言数据）、真实迁移、真实的 `admin` 数据库入口与路由。
// 测试名片图由 Chromium 渲染生成（tests/fixtures/card-*.jpg）。
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { POST as scan } from '@/app/api/customers/card-scan/route'
import { POST as save } from '@/app/api/customers/card-scan/save/route'
import { normalizeContactsPagePayload } from '@/app/customers/directory/contacts-directory-model'

const ORIGIN = 'https://admin.neutral-host.test'

describe('D4-07 business card to contact', () => {
  let tdb: TestDb
  const workspaces: { tenantId: string; userId: string }[] = []

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const upload = (bytes: Uint8Array) => {
    const form = new FormData()
    form.set('image', new File([new Uint8Array(bytes)], 'card.jpg', { type: 'image/jpeg' }))
    return scan(new Request(`${ORIGIN}/api/customers/card-scan`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  }
  const readCard = (name: string) => upload(readFileSync(new URL(`./fixtures/card-${name}.jpg`, import.meta.url))).then((r) => r.json())
  const saveContact = (body: unknown) =>
    save(
      new Request(`${ORIGIN}/api/customers/card-scan/save`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const list = async () => normalizeContactsPagePayload(await (await listContacts(new Request(`${ORIGIN}/api/crm/contacts?page=1`))).json())

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const slug of ['card-a', 'card-b']) {
      const [t] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'Card Co Ltd', '名片有限公司', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${slug}@t.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      workspaces.push({ tenantId: String(t?.id), userId: String(u?.id) })
    }
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    mocks.session.mockResolvedValue(workspaces[0])
  }, 90_000)
  afterAll(() => tdb.close())

  it('reads three differently laid out cards, including a tilted noisy one', async () => {
    expect((await readCard('classic')).fields).toEqual({
      name: 'Anna Schneider',
      company: 'Nordlicht Trading GmbH',
      jobTitle: 'Purchasing Manager',
      email: 'anna.schneider@nordlicht-trading.de',
      phone: '+491712345678',
      website: 'www.nordlicht-trading.de',
      country: 'DE',
    })
    expect((await readCard('centered')).fields).toMatchObject({
      name: "JAMES O'CONNOR",
      company: 'Harbour Lighting Pty Ltd',
      jobTitle: 'Sales Director',
      email: 'james@harbourlighting.com.au',
      phone: '+61412345678',
      country: 'AU',
    })
    expect((await readCard('photo')).fields).toMatchObject({
      name: 'Priya Sharma',
      company: 'Sunrise Exports Pvt. Ltd.',
      jobTitle: 'Founder',
      email: 'priya@sunriseexports.in',
      phone: '+919820012345',
      country: 'IN',
    })
  }, 90_000)

  it('saves the reviewed card once, lists it, and keeps it inside the workspace', async () => {
    const { fields } = await readCard('classic')
    const first = await saveContact({ ...fields, fromPhoto: true })
    expect(first.status).toBe(201)
    expect(await (await saveContact({ ...fields, name: 'Someone Else', fromPhoto: true })).json()).toMatchObject({ status: 'exists' })

    const rows = await sql(
      `SELECT c.tenant_id, c.name, c.job_title, c.phone, c.source, c.data_source, co.name AS company, co.email_domain, co.website
       FROM contact c JOIN company co ON co.id=c.company_id`,
    )
    expect(rows).toEqual([
      {
        tenant_id: workspaces[0]?.tenantId,
        name: 'Anna Schneider',
        job_title: 'Purchasing Manager',
        phone: '+491712345678',
        source: 'IMPORT',
        data_source: 'Business card photo',
        company: 'Nordlicht Trading GmbH',
        email_domain: 'nordlicht-trading.de',
        website: 'https://www.nordlicht-trading.de',
      },
    ])
    expect((await list())?.items).toMatchObject([{ contactName: 'Anna Schneider', company: 'Nordlicht Trading GmbH', source: 'Business card photo' }])

    mocks.session.mockResolvedValue(workspaces[1])
    expect((await list())?.items).toEqual([])
    mocks.session.mockResolvedValue(workspaces[0])
  }, 90_000)

  it('gives an empty form for an unreadable photo and saves typed details as manual', async () => {
    // JPEG 文件头对但内容是坏的
    expect(await (await upload(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]))).json()).toMatchObject({ read: false, fields: { name: '' } })
    expect((await upload(new TextEncoder().encode('not an image'))).status).toBe(415)

    expect(await (await saveContact({ name: 'Typed Person', phone: '0171 234' })).json()).toMatchObject({ field: 'phone' })
    expect((await saveContact({ name: 'Typed Person', email: 'typed@gmail.com', company: 'Small Shop', fromPhoto: false })).status).toBe(201)
    expect(
      await sql("SELECT c.source, c.data_source, co.email_domain FROM contact c JOIN company co ON co.id=c.company_id WHERE c.email='typed@gmail.com'"),
    ).toEqual([{ source: 'MANUAL', data_source: null, email_domain: null }])
  }, 90_000)
})
