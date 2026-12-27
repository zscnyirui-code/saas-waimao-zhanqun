// OPS:/kyb/[caseId] 通过判定：人工筛查逐主体记录，两人确认后才通过；缺项、缺美国名单、同一人、高风险、疑似命中、错角色一律拒绝且案件不变。
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { submitKybDossier } from '../../admin/src/server/kyb-submission'
import { POST as finalize } from '../src/app/api/ops/kyb/actions/[staffActionId]/finalize/route'
import { POST as access } from '../src/app/api/ops/kyb/cases/[caseId]/access/route'
import { POST as decide } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as openDocument } from '../src/app/api/ops/kyb/cases/[caseId]/documents/[documentId]/route'
import { POST as screen } from '../src/app/api/ops/kyb/cases/[caseId]/screening/route'
import OpsKybPage from '../src/app/kyb/[caseId]/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-kyb-manual-screening-test-secret-01'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f470000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [FIRST, SECOND, SUPPORT, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4), uid(5)]
const [TENANT_A, TENANT_B] = [uid(11), uid(12)]
let CASE_A = ''
let CASE_B = ''
const US = ['OFAC_SDN', 'OFAC_CONSOLIDATED']

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

// binary content: a text round trip anywhere would corrupt it
const upload = (slug: string) => Buffer.concat([Buffer.from(`%PDF-1.4 ${slug} `), Buffer.from(Array.from({ length: 256 }, (_, i) => i))])

let tdb: TestDb
let ownerA = ''
let root = ''

const rows = async <T>(sql: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows as T[]
  })
// 受益人对平台角色有读取闸门，用所有者本人的身份读
const ownerOf = async (tenantId: string, userId: string) =>
  (
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ id: string }>('SELECT id::text AS id FROM beneficial_owner'),
    )
  ).rows[0]?.id as string
const caseState = async (id: string) =>
  (
    await rows<{ status: string; risk_level: string | null; trust_level: string }>(
      `SELECT k.status, k.risk_level, t.trust_level FROM kyb_case k JOIN tenant t ON t.id = k.tenant_id WHERE k.id = '${id}'`,
    )
  )[0]
const version = async (id: string) => Number((await rows<{ version: number }>(`SELECT version FROM kyb_case WHERE id = '${id}'`))[0]?.version)

async function signIn(staffId: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email: `${staffId}@kyb.test`, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const json = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) })
const record = async (caseId: string, subject: string, extra: Record<string, unknown> = {}) =>
  (
    await screen(json('/s', { subject, lists: US, checkedOn: '2026-12-20', note: 'compared name and country', result: 'CLEAR', ...extra }), {
      params: Promise.resolve({ caseId }),
    })
  ).status
const view = async (caseId: string, op: 'request' | 'approve') =>
  (await access(json('/a', { op, reason: 'screening this submission' }), { params: Promise.resolve({ caseId }) })).status
let seq = 0
const propose = async (caseId: string, extra: Record<string, unknown> = {}) => {
  seq += 1
  const res = await decide(
    json('/d', {
      expectedVersion: await version(caseId),
      decision: 'APPROVED',
      reason: 'documents and names checked',
      idempotencyKey: `kyb-manual-test-${seq}-000000`,
      riskLevel: 'LOW',
      reviewMode: 'SECOND_PERSON',
      ...extra,
    }),
    { params: Promise.resolve({ caseId }) },
  )
  return { status: res.status, staffActionId: ((await res.json()) as { staffActionId?: string }).staffActionId ?? '' }
}
const confirm = async (staffActionId: string, caseId: string) =>
  (
    await finalize(json('/f', { expectedVersion: await version(caseId), reviewNote: 'checked every record' }), {
      params: Promise.resolve({ staffActionId }),
    })
  ).status

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  root = mkdtempSync(join(tmpdir(), 'kyb-ops-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [id, name] of [
      [FIRST, 'First'],
      [SECOND, 'Second'],
      [SUPPORT, 'Support'],
      [OWNER_A, 'Owner A'],
      [OWNER_B, 'Owner B'],
    ]) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@kyb.test`, name])
    }
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'PLATFORM_ADMIN'), ($3, 'SUPPORT')`, [FIRST, SECOND, SUPPORT])
    for (const [tenant, owner, slug] of [
      [TENANT_A, OWNER_A, 'synthetic-a'],
      [TENANT_B, OWNER_B, 'synthetic-b'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenant, owner])
      await tx.query(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)`, [tenant, owner])
      await tx.query(
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
         VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', $2)`,
        [tenant, `pi_${slug}`],
      )
      await tx.query("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [tenant])
    }
  })
  // 案件由商户端的真实提交函数建立：IN_REVIEW，风险等级为空
  const merchant = createEntryDb(tdb.appDriver, 'admin')
  for (const [tenantId, userId, slug] of [
    [TENANT_A, OWNER_A, 'synthetic-a'],
    [TENANT_B, OWNER_B, 'synthetic-b'],
  ] as const) {
    const done = await submitKybDossier(merchant, { tenantId, userId } as Parameters<typeof submitKybDossier>[1], {
      legalName: `Synthetic ${slug}`,
      countryRegion: 'MY',
      registrationNumber: '201801012345',
      legalRepresentative: 'Synthetic Rep',
      registeredAddress: '1 Test Road',
      file: { name: 'reg.pdf', type: 'application/pdf', bytes: upload(slug) },
      ubos: [{ fullName: `Synthetic Person ${slug}`, nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 8000, isController: true }],
      supplementRemark: '',
    })
    if (slug === 'synthetic-a') CASE_A = done.submissionId
    else CASE_B = done.submissionId
  }
  ownerA = await ownerOf(TENANT_A, OWNER_A)
}, 180_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('OPS KYB approval with screening by hand', () => {
  it('refuses a wrong role, a record without both US lists, and approval while a subject is unchecked', async () => {
    await signIn(SUPPORT, 'SUPPORT')
    expect(await record(CASE_A, 'COMPANY')).toBe(403)
    await signIn(FIRST, 'OPERATIONS')
    // 没有经第二人批准的查看申请，记不了也读不到受益人
    expect(await record(CASE_A, 'COMPANY')).toBe(412)
    expect(await view(CASE_A, 'request')).toBe(200)
    expect(await view(CASE_A, 'approve')).toBe(403)
    expect(await record(CASE_A, 'COMPANY')).toBe(412)
    await signIn(SECOND, 'PLATFORM_ADMIN')
    expect(await view(CASE_A, 'approve')).toBe(200)
    await signIn(FIRST, 'OPERATIONS')
    expect(await record(CASE_A, 'COMPANY', { lists: ['OFAC_SDN', 'UN_CONSOLIDATED'] })).toBe(400)
    expect(await record(CASE_A, 'COMPANY', { result: undefined })).toBe(400)
    expect(await record(CASE_A, 'COMPANY')).toBe(200)
    expect(await record(CASE_A, 'COMPANY')).toBe(409)
    expect((await propose(CASE_A)).status).toBe(412)
    expect((await caseState(CASE_A))?.status).toBe('IN_REVIEW')
  })

  it('refuses HIGH risk and single-person approval, then approves with a second staff member only', async () => {
    await signIn(FIRST, 'OPERATIONS')
    expect(await caseState(CASE_A)).toEqual({ status: 'IN_REVIEW', risk_level: null, trust_level: 'T0' })
    expect(await record(CASE_A, ownerA)).toBe(200)
    const fresh = renderToStaticMarkup(await OpsKybPage({ params: Promise.resolve({ caseId: CASE_A }), searchParams: Promise.resolve({}) }))
    expect(fresh).toContain('not assessed yet')
    expect((await propose(CASE_A, { riskLevel: 'HIGH' })).status).toBe(412)
    expect((await propose(CASE_A, { riskLevel: null })).status).toBe(412)
    expect((await propose(CASE_A, { reviewMode: 'NONE' })).status).toBe(412)
    const proposed = await propose(CASE_A)
    expect(proposed.status).toBe(200)
    expect(await confirm(proposed.staffActionId, CASE_A)).toBe(403)
    expect(await caseState(CASE_A)).toEqual({ status: 'IN_REVIEW', risk_level: null, trust_level: 'T0' })

    await signIn(SECOND, 'PLATFORM_ADMIN')
    const html = renderToStaticMarkup(await OpsKybPage({ params: Promise.resolve({ caseId: CASE_A }), searchParams: Promise.resolve({}) }))
    expect(html.match(/data-screening-record="CLEAR"/g)).toHaveLength(2)
    expect(html).toContain('checked by hand by STF-')
    expect(await confirm(proposed.staffActionId, CASE_A)).toBe(200)
    expect(await caseState(CASE_A)).toEqual({ status: 'APPROVED', risk_level: 'LOW', trust_level: 'T1' })
    expect(await caseState(CASE_B)).toEqual({ status: 'IN_REVIEW', risk_level: null, trust_level: 'T0' })
  })

  it('lets an approving role download the original certificate, refuses other roles and a changed file', async () => {
    await signIn(FIRST, 'OPERATIONS')
    const page = renderToStaticMarkup(await OpsKybPage({ params: Promise.resolve({ caseId: CASE_A }), searchParams: Promise.resolve({ byHand: '1' }) }))
    const link = /href="(\/api\/ops\/kyb\/cases\/[^"]+\/documents\/([^"]+))"/.exec(page)
    const documentId = link?.[2] as string
    expect(documentId).toBeTruthy()
    const open = () => openDocument(new Request(`${ORIGIN}${link?.[1]}`), { params: Promise.resolve({ caseId: CASE_A, documentId }) })
    const opened = () => rows(`SELECT 1 FROM audit_log WHERE action = 'kyb.document.open'`).then((r) => r.length)

    const res = await open()
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(upload('synthetic-a'))).toBe(true)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="kyb-document.pdf"')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await opened()).toBe(1)

    // the other workspace's document cannot be opened through this case
    const [foreign] = await rows<{ id: string }>(`SELECT id::text AS id FROM kyb_case WHERE id = '${CASE_B}'`)
    const crossed = await openDocument(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ caseId: foreign?.id ?? '', documentId }) })
    expect(crossed.status).toBe(412)
    expect(await opened()).toBe(1)

    await signIn(SUPPORT, 'SUPPORT')
    expect((await open()).status).toBe(403)
    expect(await opened()).toBe(1)

    // an Ops server without the shared storage directory says the file cannot be read
    await signIn(FIRST, 'OPERATIONS')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', join(root, 'not-mounted'))
    const unmounted = await open()
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    expect(unmounted.status).toBe(503)
    expect(await unmounted.json()).toMatchObject({ error: 'external_unavailable' })
    expect(await opened()).toBe(1)

    await signIn(FIRST, 'OPERATIONS')
    const [stored] = readdirSync(join(root, 'objects', 'kyb', TENANT_A)).filter((f) => f.endsWith('.enc'))
    const file = join(root, 'objects', 'kyb', TENANT_A, stored as string)
    const bytes = readFileSync(file)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 1
    writeFileSync(file, bytes)
    expect((await open()).status).toBe(412)
    expect(await opened()).toBe(1)
  })

  it('keeps a possible match blocked, and no merchant can read the records', async () => {
    await signIn(FIRST, 'OPERATIONS')
    expect(await view(CASE_B, 'request')).toBe(200)
    await signIn(SECOND, 'PLATFORM_ADMIN')
    expect(await view(CASE_B, 'approve')).toBe(200)
    await signIn(FIRST, 'OPERATIONS')
    const ownerB = await ownerOf(TENANT_B, OWNER_B)
    expect(await record(CASE_B, 'COMPANY')).toBe(200)
    expect(await record(CASE_B, ownerB, { result: 'POTENTIAL_MATCH' })).toBe(200)
    expect((await propose(CASE_B)).status).toBe(412)
    expect((await caseState(CASE_B))?.status).toBe('IN_REVIEW')

    const merchant = createEntryDb(tdb.appDriver, 'admin')
    const ctx = { tenantId: TENANT_A, userId: OWNER_A, role: 'OWNER' as const, actor: 'MEMBER' as const }
    await expect(merchant.asTenant(ctx, (tx) => tx.query('SELECT 1 FROM sanction_screening'))).rejects.toThrow()
    const seen = await merchant.asTenant(ctx, (tx) => tx.query(`SELECT 1 FROM audit_log WHERE action LIKE 'kyb.screening%'`))
    expect(seen.rows).toHaveLength(0)
  })
})
