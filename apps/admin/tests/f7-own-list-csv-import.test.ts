// F7-01 / F7-02: the merchant's own list is stored as the file says. The recipient's country decides whether a mail may go out, so it
// has to come from the country column; a two-letter name such as "Li" is not Liechtenstein.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { POST } from '@/app/api/r3r4/d6-f7/route'

const id = (n: number) => `f7010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), viewer: id(12) }
const B = { tenant: id(2), owner: id(13) }
const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb

const rows = (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, string | null>>(text, params)).rows
  })
const stored = (tenantId: string) =>
  rows(
    `SELECT buyer_email_norm AS email, buyer_name AS name, buyer_company AS company, btrim(buyer_country) AS country
       FROM outreach_declared_contact WHERE tenant_id = $1 ORDER BY buyer_email_norm`,
    [tenantId],
  )

/** Submits the import form of /marketing/outreach; `file` is what the merchant's spreadsheet saved. */
async function importList(who: { tenant: string; user: string }, list: { file?: string; text?: string; optIn?: boolean }) {
  mocks.session.mockResolvedValue({ tenantId: who.tenant, userId: who.user })
  const form = new FormData()
  form.set('action', 'import_declared_contacts')
  form.set('declaredSource', 'OWN_PAST_CUSTOMERS')
  form.set('sourceStatement', 'Invoiced customers from our own order book')
  form.set('explicitOptIn', String(list.optIn ?? false))
  form.set('contactsText', list.text ?? '')
  if (list.file !== undefined) form.set('contactsFile', new File([list.file], 'customers.csv', { type: 'text/csv' }))
  const res = await POST(new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const ownerA = { tenant: A.tenant, user: A.owner }

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${A.tenant}','f7-csv-a','A','甲','CN','ONBOARDING'),('${B.tenant}','f7-csv-b','B','乙','CN','ONBOARDING');
    INSERT INTO user_account (id,email,display_name) VALUES ('${A.owner}','o@a.example','O'),('${A.viewer}','v@a.example','V'),('${B.owner}','o@b.example','O');
    INSERT INTO membership (tenant_id,user_id,role,status) VALUES ('${A.tenant}','${A.owner}','OWNER','ACTIVE'),('${A.tenant}','${A.viewer}','VIEWER','ACTIVE'),('${B.tenant}','${B.owner}','OWNER','ACTIVE');
    COMMIT`)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})
beforeEach(async () => {
  await rows('DELETE FROM outreach_declared_contact')
})

it('takes the country from the country column, not from a two-letter name', async () => {
  const file = 'name,company,email,country\r\nLi,Harbor Tools,li@harbor.example,US\r\nJo,Rhein Pumpen,jo@rhein.example,DE\r\n'
  const res = await importList(ownerA, { file })
  expect(res.status).toBe(200)
  expect(await stored(A.tenant)).toEqual([
    { email: 'jo@rhein.example', name: 'Jo', company: 'Rhein Pumpen', country: 'DE' },
    { email: 'li@harbor.example', name: 'Li', company: 'Harbor Tools', country: 'US' },
  ])
  // Without opt-in the US contact may be written to and the German one may not (F7-02).
  expect(res.body).toMatchObject({ importedCount: 2, invalidLines: 0, sendableByCountryCount: 1, blockedByCountryRuleCount: 1 })
})

it('reads pasted lines in the order the form asks for: email, name, company, country', async () => {
  const res = await importList(ownerA, { text: 'li@harbor.example, Li, Harbor Tools, US' })
  expect(await stored(A.tenant)).toEqual([{ email: 'li@harbor.example', name: 'Li', company: 'Harbor Tools', country: 'US' }])
  expect(res.body).toMatchObject({ sendableByCountryCount: 1, blockedByCountryRuleCount: 0 })
})

it('keeps a company name that contains a comma or quotes, as spreadsheets save it', async () => {
  const file = 'email,name,company,country\n' + 'ann@acme.example,Ann Lee,"Acme Tools, Inc.",US\n' + 'bo@best.example,"Berg, Bo","Berg ""Best"" Lamps",US\n'
  expect((await importList(ownerA, { file })).status).toBe(200)
  expect(await stored(A.tenant)).toEqual([
    { email: 'ann@acme.example', name: 'Ann Lee', company: 'Acme Tools, Inc.', country: 'US' },
    { email: 'bo@best.example', name: 'Berg, Bo', company: 'Berg "Best" Lamps', country: 'US' },
  ])
})

it('imports a list once however often it is sent, for its own workspace only, and not for a viewer', async () => {
  const text = 'claire@lyon.example, Claire Dubois, Lyon Fluid SAS, FR'
  expect((await importList({ tenant: A.tenant, user: A.viewer }, { text })).status).toBe(403)
  expect(await stored(A.tenant)).toEqual([])
  for (let i = 0; i < 2; i++) expect((await importList(ownerA, { text })).status).toBe(200)
  expect(await stored(A.tenant)).toEqual([{ email: 'claire@lyon.example', name: 'Claire Dubois', company: 'Lyon Fluid SAS', country: 'FR' }])
  expect(await stored(B.tenant)).toEqual([])
})

it('counts a line without an email or a country code as invalid, also when the name has two letters', async () => {
  const res = await importList(ownerA, { file: 'email,name,company,country\nno-address,Li,Harbor Tools,US\nx@harbor.example,Li,Harbor Tools,\n' })
  expect(res).toMatchObject({ status: 400, body: { code: 'no_valid_declared_contacts', invalidLines: 2 } })
  expect(await stored(A.tenant)).toEqual([])
})

it.each([
  'Contact Email,Contact Name,Company,Country',
  'Buyer Email,Buyer Name,Company,Country',
  'Contact Name,Contact Email,Company,Country',
  '客户邮箱,客户姓名,公司,国家',
  '联系人姓名,联系人邮箱,公司,国家',
])('stores the name, not the address, under the headers %s', async (header) => {
  const nameFirst = /^(Contact Name|联系人姓名)/.test(header)
  const line = (email: string, name: string, rest: string) => (nameFirst ? `${name},${email},${rest}` : `${email},${name},${rest}`)
  const file = [header, line('ann@acme.example', 'Ann Lee', 'Acme Tools,US'), line('jo@rhein.example', 'Jo', 'Rhein Pumpen,DE')].join('\r\n')
  const res = await importList(ownerA, { file })
  expect(res).toMatchObject({ status: 200, body: { importedCount: 2 } })
  expect(await stored(A.tenant)).toEqual([
    { email: 'ann@acme.example', name: 'Ann Lee', company: 'Acme Tools', country: 'US' },
    { email: 'jo@rhein.example', name: 'Jo', company: 'Rhein Pumpen', country: 'DE' },
  ])
  expect(await stored(B.tenant)).toEqual([])
})

/** How many people a new sequence to past customers could reach now: the number the merchant sees before approving a first mail. */
async function reachable(who: { tenant: string; user: string }) {
  mocks.session.mockResolvedValue({ tenantId: who.tenant, userId: who.user })
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'create_sequence', sequenceName: 'Past customers', audienceSource: 'EXISTING_BUYERS' })) form.set(k, v)
  const res = await POST(new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
  expect(res.status).toBe(200)
  return ((await res.json()) as { eligibleContactsCount: number }).eligibleContactsCount
}
const verifiedCountry = (email: string) =>
  rows('SELECT btrim(buyer_country) AS country FROM outreach_declared_contact WHERE tenant_id = $1 AND buyer_email_norm = $2 AND country_verified', [
    A.tenant,
    email,
  ])

it.each([
  ['li@harbor.example, Li', 'li@harbor.example'], // not Liechtenstein
  ['ann@harbor.example, Ann, GE', 'ann@harbor.example'], // General Electric, not Georgia
  ['US, bo@harbor.example', 'bo@harbor.example'],
])('never guesses a country from a line with fewer than four columns, also with the opt-in box ticked: %s', async (line, email) => {
  const alone = await importList(ownerA, { text: line, optIn: true })
  // Either the line is refused and counted, or the person is kept as someone who cannot be written to.
  if (alone.status === 200) expect(alone.body).toMatchObject({ importedCount: 1, sendableByCountryCount: 0 })
  else expect(alone).toMatchObject({ status: 400, body: { code: 'no_valid_declared_contacts', invalidLines: 1 } })
  expect(await verifiedCountry(email)).toEqual([])
  expect(await reachable(ownerA)).toBe(0)

  // Next to a complete line, that one alone can be written to.
  const mixed = await importList(ownerA, { text: `${line}\nzoe@lyon.example, Zoe, Lyon Fluid, FR`, optIn: true })
  expect(mixed).toMatchObject({ status: 200, body: { sendableByCountryCount: 1 } })
  expect(Number(mixed.body.importedCount) + Number(mixed.body.invalidLines)).toBe(2)
  expect(await verifiedCountry(email)).toEqual([])
  expect(await verifiedCountry('zoe@lyon.example')).toEqual([{ country: 'FR' }])
  expect(await reachable(ownerA)).toBe(1)
})

it('still takes four columns without a header, also when the company is left empty', async () => {
  const res = await importList(ownerA, { text: 'li@harbor.example, Li, GE, US\nann@harbor.example, Ann, , DE', optIn: true })
  expect(res).toMatchObject({ status: 200, body: { importedCount: 2, invalidLines: 0, sendableByCountryCount: 2 } })
  expect(await stored(A.tenant)).toEqual([
    { email: 'ann@harbor.example', name: 'Ann', company: null, country: 'DE' },
    { email: 'li@harbor.example', name: 'Li', company: 'GE', country: 'US' },
  ])
  expect(await reachable(ownerA)).toBe(2)
})

it('does not guess a country when a line without a header has two candidates: a German contact does not become an American one', async () => {
  const line = 'hans@x.example, Hans, Rhein GmbH, DE, US'
  for (let i = 0; i < 2; i++) {
    expect(await importList(ownerA, { text: line })).toMatchObject({ status: 400, body: { code: 'no_valid_declared_contacts', invalidLines: 1 } })
  }
  expect(await stored(A.tenant)).toEqual([])
  expect(await reachable(ownerA)).toBe(0)

  // Next to a complete line it is counted as invalid, and only the complete line is stored.
  const mixed = await importList(ownerA, { text: `${line}\nli@harbor.example, Li, Harbor Tools, US` })
  expect(mixed).toMatchObject({ status: 200, body: { importedCount: 1, invalidLines: 1, sendableByCountryCount: 1, blockedByCountryRuleCount: 0 } })
  expect(await stored(A.tenant)).toEqual([{ email: 'li@harbor.example', name: 'Li', company: 'Harbor Tools', country: 'US' }])
  expect(await stored(B.tenant)).toEqual([])
  expect(await reachable(ownerA)).toBe(1)
})

it.each([
  ['the four cells of the form', 'hans@x.example, Hans, Rhein GmbH, DE'],
  ['a longer line whose last cell is the only two-letter one', 'hans@x.example, Hans, Rhein GmbH, Pumps and valves, DE'],
])('takes the last cell as the country without a header: %s', async (_case, line) => {
  const res = await importList(ownerA, { text: line })
  expect(res).toMatchObject({ status: 200, body: { importedCount: 1, invalidLines: 0, sendableByCountryCount: 0, blockedByCountryRuleCount: 1 } })
  expect(await stored(A.tenant)).toEqual([{ email: 'hans@x.example', name: 'Hans', company: 'Rhein GmbH', country: 'DE' }])
  expect(await reachable(ownerA)).toBe(0)
})

it.each([
  ['Email,Name,Company,Advisor,Country', 'hans@x.example,Hans,Rhein GmbH,US,DE'], // the initials of Ulrich Schmidt, not the United States
  ['Email,Name,Company,ISO Certified,Country', 'hans@x.example,Hans,Rhein GmbH,NA,DE'], // "not applicable", not Namibia
  ['Email,Name,Company,ISO 9001,Country', 'hans@x.example,Hans,Rhein GmbH,US,DE'],
  ['Email,Name,Company,Country Manager,Country', 'hans@x.example,Hans,Rhein GmbH,US,DE'],
  ['Email,Name,Company,Certified ISO,Country', 'hans@x.example,Hans,Rhein GmbH,US,DE'],
  ['Name,Company,Mailing Country,Email', 'Hans,Rhein GmbH,DE,hans@x.example'],
  ['Email,Name,Company,ISO code', 'hans@x.example,Hans,Rhein GmbH,DE'],
  ['Email,Name,Company,Country/Region', 'hans@x.example,Hans,Rhein GmbH,DE'],
  ['Email,Name,Company,Country Code', 'hans@x.example,Hans,Rhein GmbH,DE'],
  ['Email,Name,Company,Country (ISO)', 'hans@x.example,Hans,Rhein GmbH,DE'],
  ['邮箱,姓名,公司,国家', 'hans@x.example,Hans,Rhein GmbH,DE'],
  ['邮箱,姓名,公司,国家/地区', 'hans@x.example,Hans,Rhein GmbH,DE'],
])('takes the country from its own column, so a German contact stays blocked, under the headers %s', async (header, line) => {
  const res = await importList(ownerA, { file: `${header}\r\n${line}\r\n` })
  expect(res).toMatchObject({ status: 200, body: { importedCount: 1, invalidLines: 0, sendableByCountryCount: 0, blockedByCountryRuleCount: 1 } })
  expect(await stored(A.tenant)).toEqual([{ email: 'hans@x.example', name: 'Hans', company: 'Rhein GmbH', country: 'DE' }])
  expect(await reachable(ownerA)).toBe(0)
})

it.each([
  ['Email,Name,Company,Country,Mailing Country', 'US,DE'],
  ['Email,Name,Company,Country,Mailing Country', 'DE,US'],
])('stores nobody when two columns could be the country: %s with %s', async (header, countries) => {
  const file = `${header}\r\nhans@x.example,Hans,Rhein GmbH,${countries}\r\nli@harbor.example,Li,Harbor Tools,US,US\r\n`
  const res = await importList(ownerA, { file })
  expect(res).toMatchObject({ status: 400, body: { code: 'no_valid_declared_contacts', invalidLines: 2 } })
  expect(await stored(A.tenant)).toEqual([])
  expect(await reachable(ownerA)).toBe(0)
})
